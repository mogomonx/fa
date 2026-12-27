"""
Splits every person's full results into small shared files, so a profile can download one
small file instead of a whole list's full-results.json.

    python scripts/build-person-shards.py AU [NZ ...]

Reads (from PARQUET_DIR, default build/parquet): persons, results, competitions, round_types.
Writes build/pages/<cc>/people/<shard>.json.gz, SHARDS files per country:

    {"generatedAt": "...",
     "competitions": {id: [name, "YYYY-MM-DD" or null]},
     "rounds":       {code: [official name or null, order or null]},
     "people":       {wcaId: [[eventId, competitionId, round, pos, single, average, attempts], ...]}}

A person is in file shard_of(wcaId). The browser must use the same function (FNV-1a).
Every shard is written, even an empty one, so an old file is never left behind.
"""
import gzip
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone

import duckdb

PARQUET_DIR = os.environ.get("PARQUET_DIR", "build/parquet").rstrip("/")
OUT_DIR = os.environ.get("PAGES_DIR", "build/pages")
SHARDS = 128
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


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


def build(con, code, events, stamp):
    src = lambda name: f"read_parquet('{PARQUET_DIR}/{name}.parquet')"
    cursor = con.execute(
        f"""
        SELECT r.wca_id, r.event_id, r.competition_id, r.round_type_id, r.pos, r.best, r.average,
               r.attempts, c.name, c.year, c.month, c.day,
               coalesce(nullif(rt.cell_name, ''), nullif(rt.name, '')), rt.rank
        FROM {src('results')} r
        JOIN (SELECT DISTINCT wca_id FROM {src('persons')} WHERE country_iso2 = ?) p ON p.wca_id = r.wca_id
        LEFT JOIN {src('competitions')} c ON c.id = r.competition_id
        LEFT JOIN {src('round_types')} rt ON rt.id = r.round_type_id
        WHERE list_contains(?, r.event_id)
        ORDER BY r.result_id
        """,
        [code, events],
    )
    shards = [{"competitions": {}, "rounds": {}, "people": {}} for _ in range(SHARDS)]
    count = 0
    while True:
        rows = cursor.fetchmany(20000)
        if not rows:
            break
        for (wid, event, comp, rnd, pos, best, avg, attempts, name, y, mo, d, rname, rrank) in rows:
            if not re.fullmatch(r"[0-9]{4}[A-Z]{4}[0-9]{2}", wid):
                continue
            shard = shards[shard_of(wid)]
            shard["competitions"][comp] = [name or comp, f"{y}-{mo:02d}-{d:02d}" if y and mo and d else None]
            shard["rounds"][rnd] = [rname or None, rrank]
            shard["people"].setdefault(wid, []).append(
                [event, comp, rnd, pos, best, avg, list(attempts) if attempts is not None else None]
            )
            count += 1

    if not count:
        print(f"{code}: no results, nothing written")
        return
    folder = os.path.join(OUT_DIR, code.lower(), "people")
    os.makedirs(folder, exist_ok=True)
    sizes = []
    for i, shard in enumerate(shards):
        body = json.dumps({"generatedAt": stamp, **shard}, separators=(",", ":")).encode()
        packed = gzip.compress(body, 9)
        sizes.append(len(packed))
        with open(os.path.join(folder, f"{i}.json.gz"), "wb") as f:
            f.write(packed)
    people = sum(len(s["people"]) for s in shards)
    print(f"{code}: {people} people, {count:,} results, {SHARDS} files, "
          f"average {sum(sizes) / SHARDS / 1024:.0f} KB, largest {max(sizes) / 1024:.0f} KB")


def main():
    codes = [c.upper() for c in sys.argv[1:] if re.fullmatch(r"[A-Za-z]{2}", c)]
    if not codes:
        sys.exit("Give at least one two-letter country code, e.g. AU")
    con = duckdb.connect()
    events = event_ids()
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    for code in codes:
        build(con, code, events, stamp)


if __name__ == "__main__":
    main()
