"""
Event rankings for the world, every continent and every country, saved in pages.

    python scripts/build-world-rankings.py

Reads (from PARQUET_DIR, default build/parquet): persons, ranks_single, ranks_average; and
countries.tsv (for continents) from WCA_EXPORT_DIR, default /tmp/wca-export.
Writes <PAGES_DIR, default build/world>/rank/:

    index.json.gz                      {"generatedAt", "pageSize", "events": [id, ...],
                                        "regions": {region: {eventId: [singles, averages]}},
                                        "continents": {countryCode: continent}}
    records.json.gz                    {region: {eventId: [best single, best average]}}
    <region>/<event>-<type>/<n>.json.gz   {"total": n, "rows": [[rank, wcaId, name, countryIso2,
                                                            value, WR, CR, NR], ...]}

region is "world", a continent ("oceania", "north-america", ...) or a country code ("au").
Pages are numbered from 1. Ranking rules match docs/js/rankings-core.js: equal results share
a rank, and tied people are listed in WCA ID order.

Only pages that changed are written: PREVIOUS_MANIFEST (a JSON file of path -> hash from the
last upload, may be missing) is compared, and <PAGES_DIR>/rank-manifest.json is the new one.
Also writes <PAGES_DIR>/people-bests.ndjson for build-world-totals.js.
If the Australia page files are there (build/pages/au/top.json.gz), the two are compared.
"""
import csv
import gzip
import hashlib
import json
import os
import subprocess
import sys
from datetime import datetime, timezone

import duckdb

PARQUET_DIR = os.environ.get("PARQUET_DIR", "build/parquet").rstrip("/")
PAGES_DIR = os.environ.get("PAGES_DIR", "build/world")
EXPORT_DIR = os.environ.get("WCA_EXPORT_DIR", "/tmp/wca-export")
PREVIOUS = os.environ.get("PREVIOUS_MANIFEST", "build/rank-manifest.previous.json")
CHECK_FILE = os.environ.get("CHECK_FILE", "build/pages/au/top.json.gz")
PAGE_SIZE = 1000
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def event_ids():
    out = subprocess.run(
        ["node", "-e", "console.log(JSON.stringify(require('./scripts/lib/events').EVENTS.map(e => e.id)))"],
        check=True, capture_output=True, text=True, cwd=REPO,
    ).stdout.strip().splitlines()[-1]
    return json.loads(out)


def src(name):
    return f"read_parquet('{PARQUET_DIR}/{name}.parquet')"


def continents():
    """{iso2: continent slug} from countries.tsv."""
    for name in ("WCA_export_countries.tsv", "countries.tsv"):
        path = os.path.join(EXPORT_DIR, name)
        if os.path.exists(path):
            break
    else:
        sys.exit(f"countries.tsv not found in {EXPORT_DIR}")
    with open(path, encoding="utf-8", newline="") as f:
        rows = csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE)
        columns = {c.lower().replace("_", "").replace(" ", ""): c for c in rows.fieldnames}
        iso, continent = columns.get("iso2"), columns.get("continentid")
        if not iso or not continent:
            sys.exit(f"countries.tsv: no iso2 or continent column. Real header: {rows.fieldnames}")
        out = {}
        for row in rows:
            code = (row[iso] or "").strip().upper()
            slug = (row[continent] or "").strip().strip("_").lower().replace(" ", "-")
            if len(code) == 2 and code.isalpha() and slug and slug != "multiple-continents":
                out[code] = slug
    return out


def pack(data):
    return gzip.compress(json.dumps(data, separators=(",", ":")).encode(), 9, mtime=0)


def main():
    events = event_ids()
    by_country = continents()
    con = duckdb.connect()
    con.execute("CREATE TABLE continent (iso2 VARCHAR, slug VARCHAR)")
    con.executemany("INSERT INTO continent VALUES (?, ?)", list(by_country.items()))
    con.execute("CREATE TABLE ev AS SELECT unnest(?) AS event_id", [events])
    con.execute(f"""
        CREATE TABLE ranked AS
        SELECT r.kind, r.event_id, r.wca_id, r.best, r.world_rank, r.continent_rank, r.country_rank,
               trim(regexp_replace(p.name, '[<>"\\x00-\\x1f\\x7f]', '', 'g')) AS name,
               p.country_iso2 AS iso2, c.slug AS continent
        FROM (SELECT 'single' AS kind, * FROM {src('ranks_single')}
              UNION ALL BY NAME SELECT 'average' AS kind, * FROM {src('ranks_average')}) r
        JOIN ev ON ev.event_id = r.event_id
        JOIN (SELECT DISTINCT ON (wca_id) wca_id, name, country_iso2 FROM {src('persons')}) p
          ON p.wca_id = r.wca_id
        LEFT JOIN continent c ON c.iso2 = p.country_iso2
        WHERE r.best > 0
    """)

    try:
        with open(PREVIOUS, encoding="utf-8") as f:
            previous = json.load(f)
    except (OSError, ValueError):
        previous = {}
    manifest = {}
    regions = {}
    records = {}
    written = 0
    rank_dir = os.path.join(PAGES_DIR, "rank")

    def save(path, data):
        nonlocal written
        body = pack(data)
        digest = hashlib.md5(body).hexdigest()
        manifest[path] = digest
        if previous.get(path) == digest:
            return
        full = os.path.join(rank_dir, path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "wb") as f:
            f.write(body)
        written += 1

    def flush(key, rows):
        region, event, kind = key
        counts = regions.setdefault(region, {}).setdefault(event, [0, 0])
        counts[0 if kind == "single" else 1] = len(rows)
        # Rows are sorted best first, so the first one is the region record.
        records.setdefault(region, {}).setdefault(event, [None, None])[0 if kind == "single" else 1] = rows[0][4]
        for page, start in enumerate(range(0, len(rows), PAGE_SIZE), 1):
            save(f"{region}/{event}-{kind}/{page}.json.gz", {"total": len(rows), "rows": rows[start:start + PAGE_SIZE]})

    for level, column in (("world", "'world'"), ("continent", "continent"), ("country", "lower(iso2)")):
        cursor = con.execute(f"""
            SELECT {column} AS region, event_id, kind,
                   rank() OVER (PARTITION BY {column}, event_id, kind ORDER BY best) AS place,
                   wca_id, name, iso2, best, world_rank, continent_rank, country_rank
            FROM ranked
            WHERE {column} IS NOT NULL
            ORDER BY region, event_id, kind, best, wca_id
        """)
        key, rows = None, []
        while True:
            batch = cursor.fetchmany(20000)
            if not batch:
                break
            for region, event, kind, *row in batch:
                if (region, event, kind) != key:
                    if key:
                        flush(key, rows)
                    key, rows = (region, event, kind), []
                rows.append(row)
        if key:
            flush(key, rows)

    if "world" not in regions:
        sys.exit("No rankings produced; do not upload these files.")
    index = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "pageSize": PAGE_SIZE,
        "events": events,
        "regions": regions,
        "continents": {code.lower(): slug for code, slug in by_country.items()},
    }
    os.makedirs(rank_dir, exist_ok=True)
    with open(os.path.join(rank_dir, "index.json.gz"), "wb") as f:
        f.write(pack(index))
    with open(os.path.join(rank_dir, "records.json.gz"), "wb") as f:
        f.write(pack(records))
    with open(os.path.join(PAGES_DIR, "rank-manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, separators=(",", ":"))
    print(f"RANKINGS: {len(regions)} regions, {len(manifest):,} pages, {written:,} changed")

    export_people(con)
    check(con)


def export_people(con):
    """Everyone's bests, one person per line, for build-world-totals.js."""
    path = os.path.join(PAGES_DIR, "people-bests.ndjson")
    con.execute(f"""
        COPY (
            SELECT wca_id, any_value(name) AS name, any_value(iso2) AS iso2,
                   any_value(continent) AS continent,
                   list({{'e': event_id, 's': single, 'a': average}}) AS bests
            FROM (SELECT wca_id, event_id, any_value(name) AS name, any_value(iso2) AS iso2,
                         any_value(continent) AS continent,
                         min(best) FILTER (WHERE kind = 'single') AS single,
                         min(best) FILTER (WHERE kind = 'average') AS average
                  FROM ranked GROUP BY wca_id, event_id)
            GROUP BY wca_id
            ORDER BY wca_id
        ) TO '{path}' (FORMAT JSON)
    """)


def check(con):
    """Compares the Australian ranking with the top of the current Australia page."""
    if not os.path.exists(CHECK_FILE):
        print("CHECK: no Australia page files to compare with")
        return
    with gzip.open(CHECK_FILE, "rt", encoding="utf-8") as f:
        page = json.load(f)
    mine = {}
    for event, kind, place, wid, best in con.execute("""
            SELECT event_id, kind, rank() OVER (PARTITION BY event_id, kind ORDER BY best), wca_id, best
            FROM ranked WHERE iso2 = 'AU' ORDER BY event_id, kind, best, wca_id""").fetchall():
        mine.setdefault((event, kind), []).append((place, wid, best))
    compared = different = 0
    for event in page["events"]:
        for kind in ("single", "average"):
            theirs = [(r["rank"], r["wcaId"], r["value"]) for r in event.get(kind) or []]
            ours = mine.get((event["id"], kind), [])[:len(theirs)]
            compared += len(theirs)
            different += sum(a != b for a, b in zip(ours, theirs)) + len(theirs) - len(ours)
    print(f"CHECK au: {compared:,} rows compared with the current Australia page, {different} differences")


if __name__ == "__main__":
    main()
