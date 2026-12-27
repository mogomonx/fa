// Prepares the country pages from the Parquet files: ranks everyone of a nationality once,
// here, instead of in every visitor's browser. See docs/js/country-pages.js for the format.
//
//   PARQUET_DIR=build/parquet node scripts/build-country-pages.js AU [NZ ...]
//
// Output: build/pages/<cc>/top.json.gz and people.json.gz (needs python with duckdb).

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PARQUET_DIR = path.resolve(ROOT, process.env.PARQUET_DIR || 'build/parquet');
const OUT_DIR = path.join(ROOT, 'build', 'pages');

// The browser modules are loaded as they are, so the maths can't drift from the site's.
const loadBrowserModule = (file) =>
  import(`data:text/javascript;base64,${fs.readFileSync(path.join(ROOT, 'docs', 'js', file)).toString('base64')}`);

const QUERY = `
import duckdb, sys
src, code, out = sys.argv[1:4]
duckdb.execute(
    "COPY (SELECT wca_id, name, event_id, best, world_rank, continent_rank, country_rank "
    "FROM read_parquet('" + src + "') WHERE country_iso2 = '" + code + "') "
    "TO '" + out + "' (FORMAT JSON, ARRAY true)")
`;

function readRanks(kind, code) {
  const out = path.join(OUT_DIR, `rows-${kind}.json`);
  const src = path.join(PARQUET_DIR, `ranks_${kind}_by_country.parquet`);
  execFileSync(process.env.PYTHON || 'python', ['-c', QUERY, src, code, out], { stdio: 'inherit' });
  const rows = JSON.parse(fs.readFileSync(out, 'utf8'));
  fs.rmSync(out);
  return rows;
}

const clean = (s) => String(s ?? '').replace(/[<>"\u0000-\u001f\u007f]/g, '').trim();
const ID_RE = /^[0-9]{4}[A-Z]{4}[0-9]{2}$/;

async function main() {
  const codes = process.argv.slice(2).map((c) => c.toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c));
  if (!codes.length) throw new Error('Give at least one two-letter country code, e.g. AU');
  const core = await loadBrowserModule('rankings-core.js');
  const pages = await loadBrowserModule('country-pages.js');
  fs.mkdirSync(OUT_DIR, { recursive: true });

  for (const code of codes) {
    const events = core.activeEvents();
    const eventIds = new Set(events.map((e) => e.id));
    const single = readRanks('single', code);
    const average = readRanks('average', code);

    const names = new Map();
    for (const r of [...single, ...average]) {
      if (eventIds.has(r.event_id) && ID_RE.test(r.wca_id) && !names.has(r.wca_id)) names.set(r.wca_id, clean(r.name));
    }
    if (!names.size) {
      console.warn(`${code}: no results, skipped`);
      continue;
    }
    const personRows = [...names].map(([wca_id, name]) => ({ wca_id, name }));
    const order = [...names.keys()].sort();
    const people = core.peopleFromRows(personRows, single, average, eventIds, order);
    for (const p of people) p.countryIso2 = code;

    const full = core.computeRankings(people, events);
    full.dataFetchedAt = full.generatedAt;

    const dir = path.join(OUT_DIR, code.toLowerCase());
    fs.mkdirSync(dir, { recursive: true });
    const write = (name, data) => {
      const body = zlib.gzipSync(JSON.stringify(data), { level: 9 });
      fs.writeFileSync(path.join(dir, `${name}.json.gz`), body);
      console.log(`  ${code} ${name}.json.gz: ${(body.length / 1024).toFixed(0)} KB`);
    };
    write('top', pages.trimRankings(full));
    write('people', { generatedAt: full.generatedAt, ...pages.packPeople(people, events) });
    console.log(`${code}: ${people.length} people`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
