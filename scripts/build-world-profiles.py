"""
One small file per group of people, for EVERYONE: their official bests and ranks and every
result, so a profile anywhere in the world needs a single download.

    python scripts/build-world-profiles.py

Reads (from PARQUET_DIR, default build/parquet): persons, results, competitions,
round_types, ranks_single, ranks_average.
Writes <PAGES_DIR, default build/world>/people/<shard>.json.gz, SHARDS files:

    {"events":       [eventId, ...],
     "people":       {wcaId: [name, countryIso2,
                              {eventIndex: [single, average, WR, CR, NR, WR, CR, NR]},
                              [[eventIndex, competitionId, round, pos, single, average, attempts], ...]]},
     "competitions": {id: [name, "YYYY-MM-DD" or null]},
     "rounds":       {code: [official name or null, order or null]}}

The first three ranks are for the single, the last three for the average.
A person is in file shard_of(wcaId). The browser must use the same function (FNV-1a).
Every shard is written, even an empty one, so an old file is never left behind.
Rows are streamed one shard at a time, so memory stays low however many people there are.
"""
import gzip
import json
import os
import re
import subprocess
import sys
import tempfile

import duckdb

PARQUET_DIR = os.environ.get("PARQUET_DIR", "build/parquet").rstrip("/")
OUT_DIR = os.path.join(os.environ.get("PAGES_DIR", "build/world"), "people")
SHARDS = 4096
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ID_RE = re.compile(r"[0-9]{4}[A-Z]{4}[0-9]{2}")


def shard_of(wca_id):
    h = 2166136261
    for ch in wca_id:
        h = ((h ^ ord(ch)) * 16777619) & 0xFFFFFFFF
    return h % SHARDS


def event_ids():
    out = subprocess.run(
        ["node", "-e", "console.log(JSON.stringify(require('./scripts/lib/events').EVENTS.map(e => e.id)))"],
        check=True, capture_output=True, text=True, cwd=REPO,
    ).stdout.strip().splitlines()[-1]
    return json.loads(out)


def src(name):
    return f"read_parquet('{PARQUET_DIR}/{name}.parquet')"


def rows_of(cursor):
    while True:
        rows = cursor.fetchmany(20000)
        if not rows:
            return
        yield from rows


def main():
    events = event_ids()
    index = {e: i for i, e in enumerate(events)}
    con = duckdb.connect()
    con.execute("SET preserve_insertion_order=false")

    # Who goes in which file (worked out here, then joined in SQL).
    people = {}
    for wid, name, iso in con.execute(f"SELECT wca_id, name, country_iso2 FROM {src('persons')}").fetchall():
        if wid and ID_RE.fullmatch(wid):
            people[wid] = (name or wid, iso)
    if not people:
        sys.exit("No people found; nothing written.")
    with tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False) as f:
        for wid in people:
            f.write(f"{wid},{shard_of(wid)}\n")
        shard_csv = f.name
    con.execute(
        f"CREATE TABLE shard AS SELECT * FROM read_csv('{shard_csv}', header=false, "
        "columns={'wca_id': 'VARCHAR', 'shard': 'INTEGER'})"
    )
    os.remove(shard_csv)

    comps = {
        cid: [name or cid, f"{y}-{mo:02d}-{d:02d}" if y and mo and d else None]
        for cid, name, y, mo, d in con.execute(
            f"SELECT id, name, year, month, day FROM {src('competitions')}").fetchall()
    }
    rounds = {
        rid: [rname or None, rank]
        for rid, rname, rank in con.execute(
            f"SELECT id, coalesce(nullif(cell_name, ''), nullif(name, '')), rank FROM {src('round_types')}").fetchall()
    }

    # Official bests and ranks, per shard.
    bests = [{} for _ in range(SHARDS)]
    for kind, at, rank_at in (("single", 0, 2), ("average", 1, 5)):
        cursor = con.execute(
            f"""SELECT s.shard, r.wca_id, r.event_id, r.best, r.world_rank, r.continent_rank, r.country_rank
                FROM {src('ranks_' + kind)} r JOIN shard s ON s.wca_id = r.wca_id"""
        )
        for n, wid, eid, best, wr, cr, nr in rows_of(cursor):
            if eid not in index:
                continue
            row = bests[n].setdefault(wid, {}).setdefault(index[eid], [None] * 8)
            row[at] = best
            row[rank_at:rank_at + 3] = [wr, cr, nr]

    cursor = con.execute(
        f"""
        SELECT s.shard, r.wca_id, r.event_id, r.competition_id, r.round_type_id, r.pos, r.best,
               r.average, r.attempts
        FROM {src('results')} r JOIN shard s ON s.wca_id = r.wca_id
        ORDER BY s.shard, r.wca_id, r.result_id
        """
    )

    os.makedirs(OUT_DIR, exist_ok=True)
    sizes = []
    count = 0

    def write(n, results):
        used_comps = {row[1] for rows in results.values() for row in rows}
        used_rounds = {row[2] for rows in results.values() for row in rows}
        body = {
            "events": events,
            "people": {
                wid: [people[wid][0], people[wid][1], bests[n].get(wid, {}), results.get(wid, [])]
                for wid in sorted(set(results) | set(bests[n]))
            },
            "competitions": {c: comps.get(c, [c, None]) for c in sorted(used_comps)},
            "rounds": {r: rounds.get(r, [None, None]) for r in sorted(used_rounds)},
        }
        packed = gzip.compress(json.dumps(body, separators=(",", ":")).encode(), 9, mtime=0)
        with open(os.path.join(OUT_DIR, f"{n}.json.gz"), "wb") as f:
            f.write(packed)
        sizes.append(len(packed))
        bests[n] = None  # written, so free it

    current, results = 0, {}
    for n, wid, eid, comp, rnd, pos, best, avg, attempts in rows_of(cursor):
        while n != current:
            write(current, results)
            current, results = current + 1, {}
        if eid not in index:
            continue
        results.setdefault(wid, []).append(
            [index[eid], comp, rnd, pos, best, avg, list(attempts) if attempts is not None else None]
        )
        count += 1
    while current < SHARDS:
        write(current, results)
        current, results = current + 1, {}

    if not count:
        sys.exit("No results matched; do not upload these files.")
    print(f"WORLD: {len(people):,} people, {count:,} results, {SHARDS} files, "
          f"average {sum(sizes) / SHARDS / 1024:.0f} KB, largest {max(sizes) / 1024:.0f} KB, "
          f"total {sum(sizes) / 1e6:.0f} MB")


if __name__ == "__main__":
    main()
