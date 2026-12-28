"""
The name search index for world.html, split into small files.

    python scripts/build-world-search.py

Reads (from PARQUET_DIR, default build/parquet): persons, ranks_single.
Writes <PAGES_DIR, default build/world>/search/<bucket>.json.gz, BUCKETS files:

    {key: [[wcaId, name, countryIso2], ...]}

A key is the first two characters of a word of a name, after folding (lower case, accents
removed). It lives in file bucket_of(key). Within a key, people are listed by their best
world rank, so well-known names come up first. Every file is written, even an empty one.
fold(), words() and bucket_of() MUST match docs/js/search-core.js.
"""
import gzip
import json
import os
import re
import sys
import unicodedata

import duckdb

PARQUET_DIR = os.environ.get("PARQUET_DIR", "build/parquet").rstrip("/")
OUT_DIR = os.path.join(os.environ.get("PAGES_DIR", "build/world"), "search")
BUCKETS = 512
# Letters that have no separate accent to remove.
PLAIN = str.maketrans({"ł": "l", "ø": "o", "đ": "d", "ð": "d", "ħ": "h", "ı": "i", "ß": "ss", "æ": "ae", "œ": "oe", "þ": "th"})


def fold(text):
    text = unicodedata.normalize("NFD", text.lower())
    text = "".join(c for c in text if unicodedata.category(c) != "Mn")
    return unicodedata.normalize("NFC", text).translate(PLAIN)


def words(text):
    return re.findall(r"[^\W_]+", fold(text))


def bucket_of(key):
    h = 2166136261
    for ch in key:
        h = ((h ^ ord(ch)) * 16777619) & 0xFFFFFFFF
    return h % BUCKETS


def main():
    src = lambda name: f"read_parquet('{PARQUET_DIR}/{name}.parquet')"
    rows = duckdb.connect().execute(f"""
        SELECT p.wca_id, p.name, p.country_iso2, r.top
        FROM (SELECT DISTINCT ON (wca_id) wca_id, name, country_iso2 FROM {src('persons')}) p
        JOIN (SELECT wca_id, min(world_rank) AS top FROM {src('ranks_single')} WHERE best > 0 GROUP BY wca_id) r
          ON r.wca_id = p.wca_id
        ORDER BY r.top NULLS LAST, p.wca_id
    """).fetchall()
    if not rows:
        sys.exit("No people found; nothing written.")

    buckets = [{} for _ in range(BUCKETS)]
    for wid, name, iso, _ in rows:
        name = re.sub(r'[<>"\x00-\x1f\x7f]', "", name or wid).strip()
        for key in {w[:2] for w in words(name) if len(w) >= 2}:
            buckets[bucket_of(key)].setdefault(key, []).append([wid, name, iso])

    os.makedirs(OUT_DIR, exist_ok=True)
    sizes = []
    for i, bucket in enumerate(buckets):
        body = json.dumps(bucket, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()
        packed = gzip.compress(body, 9, mtime=0)
        sizes.append(len(packed))
        with open(os.path.join(OUT_DIR, f"{i}.json.gz"), "wb") as f:
            f.write(packed)
    print(f"SEARCH: {len(rows):,} people, {BUCKETS} files, average {sum(sizes) / BUCKETS / 1024:.0f} KB, "
          f"largest {max(sizes) / 1024:.0f} KB")


if __name__ == "__main__":
    main()
