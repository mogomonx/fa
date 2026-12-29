"""
Misc stats for the world, every continent and every country, worked out ahead of time.

    python scripts/build-world-stats.py

Reads persons, results, competitions (PARQUET_DIR) and countries.tsv (WCA_EXPORT_DIR).
Writes <PAGES_DIR>/stats/<region>/<stat>.json.gz. Counting rules follow the list pages
(docs/js/tabs/more-stats.js and misc.js). Tables are {"<event>/<type>": rows} or
{"<event>": rows}, with "all" for every event together.
"""
import gzip
import json
import os
import re
import runpy
import subprocess
from collections import defaultdict

import duckdb

HERE = os.path.dirname(os.path.abspath(__file__))
base = runpy.run_path(os.path.join(HERE, "build-world-rankings.py"))
src, PAGES_DIR = base["src"], base["PAGES_DIR"]
OUT = os.path.join(PAGES_DIR, "stats")
MIN_CONSISTENCY = 20  # valid results needed; a handful says little across a whole region
TOP = 1000


def thresholds():
    """SUBX_THRESHOLDS, read from the site's own file."""
    js = ("const s=require('fs').readFileSync('docs/js/tabs/more-stats.js','utf8');"
          "const m=s.match(/SUBX_THRESHOLDS = (\\{[\\s\\S]*?\\n\\});/);"
          "console.log(JSON.stringify(eval('('+m[1]+')')))")
    return json.loads(subprocess.run(["node", "-e", js], check=True, capture_output=True, text=True,
                                     cwd=os.path.dirname(HERE)).stdout)


def pr_counting(con, collect):
    """Best counting solve: the second fastest of a completed five-attempt round."""
    collect("prcounting", f"""
        WITH c AS (
          SELECT wca_id, event_id, day, comp, round, attempts,
                 list_sort([CASE WHEN x = -1 THEN 2000000000 ELSE x END FOR x IN attempts])[2] AS value
          FROM r
          WHERE event_id NOT IN ('333mbf', '333bf', '444bf', '555bf', '666', '777', '333fm')
            AND len(attempts) = 5 AND len([x FOR x IN attempts IF x = 0 OR x = -2]) = 0),
        b AS (
          SELECT * FROM c WHERE value > 0 AND value < 2000000000
          QUALIFY row_number() OVER (PARTITION BY wca_id, event_id ORDER BY value, day, comp) = 1)
        SELECT region, event_id, wca_id, name, iso2, value, attempts, comp, round
        FROM b JOIN m USING (wca_id) JOIN p USING (wca_id)
        QUALIFY row_number() OVER (PARTITION BY region, event_id ORDER BY value, day, name) <= {TOP}
        ORDER BY region, event_id, value, day, name""")


def pr_streaks(con, collect):
    """
    "all/all": competitions in a row with at least one PR in anything.
    "<event>/<type>": rounds in a row that were each a PR. A tied best counts, as on list pages.
    """
    order = src("round_types")
    # One row per thing that either was or wasn't a PR, numbered in the order it happened.
    con.execute(f"""
        CREATE TABLE step AS
        WITH x AS (
          SELECT wca_id, event_id, kind, value, day, comp, competition_id, coalesce(rt.rank, 0) AS rr, result_id
          FROM (SELECT *, 'single' AS kind, single AS value FROM r
                UNION ALL SELECT *, 'average', average FROM r) a
          LEFT JOIN {order} rt ON rt.id = a.round)
        SELECT *, value > 0 AND value <= coalesce(min(value) FILTER (value > 0) OVER (
                 PARTITION BY wca_id, event_id, kind ORDER BY day, rr, result_id
                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), value) AS pr
        FROM x""")
    con.execute("""
        CREATE TABLE line AS
        SELECT wca_id, event_id || '/' || kind AS key, comp, pr,
               row_number() OVER (PARTITION BY wca_id, event_id, kind ORDER BY day, rr, result_id) AS n
        FROM step WHERE value > 0
        UNION ALL
        SELECT wca_id, 'all/all', comp, pr,
               row_number() OVER (PARTITION BY wca_id ORDER BY day, competition_id)
        FROM (SELECT wca_id, competition_id, any_value(comp) AS comp, any_value(day) AS day, bool_or(pr) AS pr
              FROM step GROUP BY wca_id, competition_id)""")
    con.execute("DROP TABLE step")
    con.execute("""
        CREATE TABLE streak AS
        WITH g AS (
          SELECT *, n - row_number() OVER (PARTITION BY wca_id, key, pr ORDER BY n) AS island,
                 max(n) OVER (PARTITION BY wca_id, key) AS last
          FROM line)
        SELECT wca_id, key, count(*) AS length, arg_min(comp, n) AS first_comp,
               arg_max(comp, n) AS last_comp, max(n) = any_value(last) AS ongoing
        FROM g WHERE pr GROUP BY wca_id, key, island""")
    con.execute("DROP TABLE line")
    for which, source in (
        ("current", "SELECT * FROM streak WHERE ongoing"),
        ("best", "SELECT * FROM streak QUALIFY row_number() OVER (PARTITION BY wca_id, key ORDER BY length DESC, ongoing DESC) = 1"),
    ):
        collect("streaks", f"""
            SELECT region, '{which}/' || key, wca_id, name, iso2, length, first_comp,
                   CASE WHEN ongoing THEN NULL ELSE last_comp END
            FROM ({source}) s JOIN m USING (wca_id) JOIN p USING (wca_id)
            QUALIFY row_number() OVER (PARTITION BY region, key ORDER BY length DESC, name) <= {TOP}
            ORDER BY region, key, length DESC, name""")


def main():
    events = base["event_ids"]()
    con = duckdb.connect()
    con.execute("CREATE TABLE continent (iso2 VARCHAR, slug VARCHAR)")
    con.executemany("INSERT INTO continent VALUES (?, ?)", list(base["continents"]().items()))
    con.execute("CREATE TABLE ev AS SELECT unnest(?) AS event_id", [events])
    con.execute(f"""
        CREATE TABLE p AS
        SELECT wca_id, trim(regexp_replace(name, '[<>"\\x00-\\x1f\\x7f]', '', 'g')) AS name,
               country_iso2 AS iso2, slug
        FROM (SELECT DISTINCT ON (wca_id) * FROM {src('persons')})
        LEFT JOIN continent ON iso2 = country_iso2""")
    con.execute(f"""
        CREATE TABLE r AS
        SELECT r.result_id, r.wca_id, r.event_id, r.competition_id, r.round_type_id AS round, r.pos,
               r.best AS single, r.average, r.attempts,
               make_date(c.year, c.month, c.day) AS day, c.name AS comp
        FROM {src('results')} r
        JOIN ev USING (event_id)
        LEFT JOIN {src('competitions')} c ON c.id = r.competition_id""")
    # Each person belongs to up to three regions.
    con.execute("""
        CREATE TABLE m AS
        SELECT wca_id, 'world' AS region FROM p
        UNION ALL SELECT wca_id, slug FROM p WHERE slug IS NOT NULL
        UNION ALL SELECT wca_id, lower(iso2) FROM p WHERE iso2 IS NOT NULL""")
    con.execute("""
        CREATE VIEW v AS
        SELECT wca_id, event_id, 'single' AS kind, single AS value, day, comp FROM r WHERE single > 0
        UNION ALL SELECT wca_id, event_id, 'average', average, day, comp FROM r WHERE average > 0""")

    out = defaultdict(lambda: defaultdict(dict))  # region -> stat -> key -> rows

    def collect(stat, sql, params=()):
        """sql gives (region, key, wcaId, name, iso2, values...), in table order."""
        cursor = con.execute(sql, list(params))
        while batch := cursor.fetchmany(20000):
            for region, key, *row in batch:
                out[region][stat].setdefault(key, []).append(row)

    # Most results among the region's 100 best (ties with 100th count).
    collect("top100", """
        WITH t AS (
          SELECT region, event_id || '/' || kind AS key, wca_id FROM v JOIN m USING (wca_id)
          QUALIFY rank() OVER (PARTITION BY region, event_id, kind ORDER BY value) <= 100),
        c AS (SELECT region, key, wca_id, count(*) AS n FROM t GROUP BY ALL
              UNION ALL SELECT region, 'all/' || split_part(key, '/', 2), wca_id, count(*) FROM t GROUP BY ALL)
        SELECT region, key, wca_id, name, iso2, n FROM c JOIN p USING (wca_id)
        ORDER BY region, key, n DESC, name""")

    # Current records and how long they have stood.
    collect("age", """
        WITH best AS (
          SELECT region, event_id, kind, value, wca_id, day, comp FROM v JOIN m USING (wca_id)
          QUALIFY rank() OVER (PARTITION BY region, event_id, kind ORDER BY value) = 1)
        SELECT region, 'all', wca_id, name, iso2, event_id, kind, value,
               strftime(min(day), '%Y-%m-%d'), arg_min(comp, day)
        FROM best JOIN p USING (wca_id)
        GROUP BY region, wca_id, name, iso2, event_id, kind, value
        ORDER BY region, min(day)""")

    collect("podiums", f"""
        WITH f AS (
          SELECT wca_id, event_id, pos FROM r
          WHERE round IN ('f', 'c') AND pos BETWEEN 1 AND 3 AND CASE
            WHEN event_id IN ('333bf', '444bf', '555bf', '333mbf') THEN single > 0
            WHEN average > 0 THEN true WHEN average < 0 THEN false ELSE single > 0 END),
        c AS (
          SELECT region, coalesce(event_id, 'all') AS key, wca_id,
                 count(*) FILTER (pos = 1) AS g, count(*) FILTER (pos = 2) AS s,
                 count(*) FILTER (pos = 3) AS b, count(*) AS t
          FROM f JOIN m USING (wca_id)
          GROUP BY GROUPING SETS ((region, event_id, wca_id), (region, wca_id)))
        SELECT region, key, wca_id, name, iso2, g, s, b, t FROM c JOIN p USING (wca_id)
        QUALIFY row_number() OVER (PARTITION BY region, key ORDER BY g DESC, t DESC, s DESC, name) <= {TOP}
        ORDER BY region, key, g DESC, t DESC, s DESC, name""")

    collect("attendance", f"""
        WITH c AS (
          SELECT wca_id, count(DISTINCT competition_id) AS comps, count(*) AS rounds,
                 sum(len([x FOR x IN attempts IF x != 0 AND x != -2])) AS solves
          FROM r GROUP BY wca_id)
        SELECT region, 'all', wca_id, name, iso2, comps, rounds, solves
        FROM c JOIN m USING (wca_id) JOIN p USING (wca_id)
        QUALIFY row_number() OVER (PARTITION BY region ORDER BY comps DESC, rounds DESC, name) <= {TOP}
        ORDER BY region, comps DESC, rounds DESC, name""")

    collect("consistency", f"""
        WITH c AS (
          SELECT wca_id, event_id || '/' || kind AS key, count(*) AS n, stddev_pop(value) AS sd
          FROM v GROUP BY wca_id, event_id, kind HAVING count(*) >= {MIN_CONSISTENCY})
        SELECT region, key, wca_id, name, iso2, n, round(sd)::BIGINT
        FROM c JOIN m USING (wca_id) JOIN p USING (wca_id)
        QUALIFY row_number() OVER (PARTITION BY region, key ORDER BY sd, name) <= {TOP}
        ORDER BY region, key, sd, name""")

    pr_counting(con, collect)
    pr_streaks(con, collect)

    # Sub-X clubs: how many people have gone under each mark, and the fastest 40.
    con.execute("CREATE TABLE pb AS SELECT wca_id, event_id, kind, min(value) AS value FROM v GROUP BY ALL")
    for event, types in thresholds().items():
        for kind, marks in types.items():
            for t in marks:
                stored = t if event == "333fm" and kind == "single" else t * 100
                rows = con.execute("""
                    SELECT region, wca_id, name, iso2, value, count(*) OVER (PARTITION BY region)
                    FROM pb JOIN m USING (wca_id) JOIN p USING (wca_id)
                    WHERE event_id = ? AND kind = ? AND value < ?
                    QUALIFY row_number() OVER (PARTITION BY region ORDER BY value, name) <= 40
                    ORDER BY region, value, name""", [event, kind, stored]).fetchall()
                clubs = {}
                for region, wid, name, iso, value, count in rows:
                    clubs.setdefault(region, [t, count, []])[2].append([wid, name, iso, value])
                for region, club in clubs.items():
                    out[region]["subx"].setdefault(f"{event}/{kind}", []).append(club)

    files = 0
    for region, stats in out.items():
        os.makedirs(os.path.join(OUT, region), exist_ok=True)
        for stat, tables in stats.items():
            body = json.dumps(tables, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
            with open(os.path.join(OUT, region, f"{stat}.json.gz"), "wb") as f:
                f.write(gzip.compress(body.encode(), 9, mtime=0))
            files += 1
    print(f"STATS: {len(out)} regions, {files:,} files")


if __name__ == "__main__":
    main()
