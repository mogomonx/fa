"""Best-ever world, continent and national rank of every person, for each event and type.

    WCA_EXPORT_DIR=/tmp/wca-export PARQUET_OUTPUT_DIR=build/parquet python scripts/build-best-ranks.py

Reads results_by_country.parquet (and countries.tsv for continents), writes best_ranks.parquet
sorted by wca_id, so the browser reads only one person's rows. Results are replayed by
competition start date; people are placed under their current country.
"""
import csv
import glob
import os
from bisect import bisect_left, insort
from itertools import groupby

import duckdb


class SortedBag:
    """A sorted multiset in blocks, quick for "how many are below v"."""

    def __init__(self):
        self.blocks, self.maxes, self.sizes = [[]], [float("inf")], [0]

    def add(self, v):
        i = bisect_left(self.maxes, v)
        block = self.blocks[i]
        insort(block, v)
        self.sizes[i] += 1
        if len(block) > 1200:
            self.blocks[i : i + 1] = [block[:600], block[600:]]
            self.maxes[i : i + 1] = [block[599], self.maxes[i]]
            self.sizes[i : i + 1] = [600, len(block) - 600]

    def remove(self, v):
        i = bisect_left(self.maxes, v)
        del self.blocks[i][bisect_left(self.blocks[i], v)]
        self.sizes[i] -= 1

    def below(self, v):
        i = bisect_left(self.maxes, v)
        return sum(self.sizes[:i]) + bisect_left(self.blocks[i], v)


def best_ever(rows, continent_of):
    """rows: (date, wca_id, country, value) sorted by date.
    Returns {wca_id: [world, date, continent, date, country, date]} (None where unknown)."""
    bags, current, out = {}, {}, {}
    for date, day in groupby(rows, key=lambda r: r[0]):
        improved = {}
        for _, who, country, value in day:
            old = current.get(who)
            if old is not None and old <= value:
                continue
            scopes = ("world", continent_of.get(country), country)
            for scope in scopes:
                if scope:
                    bag = bags.get(scope) or bags.setdefault(scope, SortedBag())
                    if old is not None:
                        bag.remove(old)
                    bag.add(value)
            current[who] = value
            improved[who] = scopes
        # Everyone's results of the day are in before anyone is placed.
        for who, scopes in improved.items():
            row = out.get(who) or out.setdefault(who, [None] * 6)
            for i, scope in enumerate(scopes):
                if scope:
                    place = bags[scope].below(current[who]) + 1
                    if row[i * 2] is None or place < row[i * 2]:
                        row[i * 2], row[i * 2 + 1] = place, date
    return out


def continents(export_dir):
    files = glob.glob(os.path.join(export_dir, "*countries.tsv"))
    if not files:
        print("  WARNING: no countries.tsv; continent ranks left empty", flush=True)
        return {}
    with open(files[0], encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE))
    return {r["iso2"]: r["continent_id"] for r in rows if r.get("iso2") and r.get("continent_id")}


def main():
    export_dir = os.getenv("WCA_EXPORT_DIR", "/tmp/wca-export")
    folder = os.getenv("PARQUET_OUTPUT_DIR", "build/parquet")
    source = os.path.join(folder, "results_by_country.parquet")
    work = os.path.join(folder, "best_ranks.csv")
    continent_of = continents(export_dir)
    con = duckdb.connect()
    events = [r[0] for r in con.execute(f"SELECT DISTINCT event_id FROM read_parquet('{source}')").fetchall()]
    with open(work, "w", newline="") as f:
        out = csv.writer(f)
        out.writerow("wca_id event_id type world world_date continent continent_date country country_date".split())
        for event in events:
            for kind, column in (("single", "best"), ("average", "average")):
                rows = con.execute(
                    f"""SELECT printf('%04d-%02d-%02d', year, month, day) AS d, wca_id, country_iso2, min({column})
                        FROM read_parquet('{source}')
                        WHERE event_id = ? AND {column} > 0 AND year IS NOT NULL
                        GROUP BY ALL ORDER BY d""",
                    [event],
                ).fetchall()
                for who, row in best_ever(rows, continent_of).items():
                    out.writerow([who, event, kind, *row])
                print(f"  best ranks: {event} {kind} ({len(rows):,} rows)", flush=True)
    target = os.path.join(folder, "best_ranks.parquet")
    con.execute(
        f"""COPY (SELECT * FROM read_csv('{work}', header=true, columns={{
              'wca_id':'VARCHAR','event_id':'VARCHAR','type':'VARCHAR',
              'world':'INTEGER','world_date':'VARCHAR','continent':'INTEGER','continent_date':'VARCHAR',
              'country':'INTEGER','country_date':'VARCHAR'}}) ORDER BY wca_id, event_id, type)
            TO '{target}' (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 20000)"""
    )
    os.remove(work)


if __name__ == "__main__":
    main()
