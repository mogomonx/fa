// Sum of Ranks and Kinch for the world, every continent and every country, saved in pages.
// The maths is the site's own (docs/js/rankings-core.js), run one event at a time so the
// whole world fits in memory.
//
//   node --max-old-space-size=8000 scripts/build-world-totals.js
//
// Reads <PAGES_DIR, default build/world>/people-bests.ndjson (written by
// build-world-rankings.py): one person per line, in WCA ID order.
// Writes <PAGES_DIR>/totals/:
//
//   index.json.gz                      {"generatedAt", "pageSize", "events": [id, ...],
//                                       "regions": {region: people}}
//   <region>/<board>/<n>.json.gz       {"total": n, "rows": [...]}, board and row being
//       sor-single, sor-average        [wcaId, name, countryIso2, total, [rank per event]]
//                                      (a rank is negative where they have no result)
//       kinch                          [wcaId, name, countryIso2, score, [score per event], sources]
//                                      (sources: one letter per event, s, a or -)
//
// Rows are in leaderboard order. Only changed pages are written (PREVIOUS_MANIFEST, a JSON
// file of path -> hash, may be missing); <PAGES_DIR>/totals-manifest.json is the new one.
// If the Australia page files are there, the two are compared.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const readline = require('readline');

const ROOT = path.join(__dirname, '..');
const PAGES_DIR = path.resolve(ROOT, process.env.PAGES_DIR || 'build/world');
const PREVIOUS = path.resolve(ROOT, process.env.PREVIOUS_MANIFEST || 'build/totals-manifest.previous.json');
const CHECK_FILE = path.resolve(ROOT, process.env.CHECK_FILE || 'build/pages/au/top.json.gz');
const PAGE_SIZE = 1000;

const loadBrowserModule = (file) =>
  import(`data:text/javascript;base64,${fs.readFileSync(path.join(ROOT, 'docs', 'js', file)).toString('base64')}`);

// Bests are kept in flat arrays (event id -> [single, average] by person number) rather than
// as objects on each person: 300,000 people's worth of objects doesn't leave room to rank.
const bests = new Map();

async function readPeople() {
  const rows = [];
  const lines = readline.createInterface({
    input: fs.createReadStream(path.join(PAGES_DIR, 'people-bests.ndjson')),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (line) rows.push(line);
  }
  const regions = new Map([['world', []]]);
  const add = (region, person) => {
    if (!regions.has(region)) regions.set(region, []);
    regions.get(region).push(person);
  };
  for (let at = 0; at < rows.length; at++) {
    const row = JSON.parse(rows[at]);
    rows[at] = null;
    for (const b of row.bests) {
      if (!bests.has(b.e)) bests.set(b.e, [new Int32Array(rows.length), new Int32Array(rows.length)]);
      bests.get(b.e)[0][at] = b.s || 0; // 0 = no result
      bests.get(b.e)[1][at] = b.a || 0;
    }
    const person = { at, wcaId: row.wca_id, name: row.name, countryIso2: row.iso2 || null, events: {} };
    add('world', person);
    if (row.continent) add(row.continent, person);
    if (row.iso2) add(row.iso2.toLowerCase(), person);
  }
  return regions;
}

// An id like "333" used as an object key makes JavaScript reserve hundreds of empty slots per
// object, which runs out of memory at world size. None of those ids has special rules in
// rankings-core.js (only the blindfolded, FMC and multi-blind ids do), so they get a prefix.
const keyFor = (event) => (/^[0-9]+$/.test(event.id) ? { ...event, id: `e${event.id}` } : event);

// Gives everyone in the group their bests in one event only.
function setEvent(people, eventId, key) {
  const [single, average] = bests.get(eventId) || [];
  for (const p of people) {
    const s = single?.[p.at] || null;
    const a = average?.[p.at] || null;
    p.events = s || a ? { [key]: { single: s, average: a } } : {};
  }
}

// Returns the three leaderboards for one group of people.
function totalsFor(core, people, events) {
  const n = people.length;
  const position = new Map(people.map((p, i) => [p.wcaId, i]));
  const rankTotals = { single: new Float64Array(n), average: new Float64Array(n) };
  const ranks = { single: [], average: [] };
  const kinchSum = new Float64Array(n);
  const kinchScores = [];
  const sources = new Uint8Array(n * events.length); // one letter per person per event

  for (let e = 0; e < events.length; e++) {
    const event = keyFor(events[e]);
    setEvent(people, events[e].id, event.id);
    const one = core.computeRankings(people, [event]);
    for (const type of ['single', 'average']) {
      const rows = one.events[0][type];
      const column = new Int32Array(n).fill(-(rows.length + 1)); // no result: tied last
      for (const r of rows) column[position.get(r.wcaId)] = r.rank;
      for (let i = 0; i < n; i++) rankTotals[type][i] += Math.abs(column[i]);
      ranks[type].push(column);
    }
    const shown = new Float64Array(n);
    for (const row of one.kinch.overall) {
      const i = position.get(row.wcaId);
      shown[i] = row.components[event.id].score;
      const source = row.components[event.id].source;
      sources[i * events.length + e] = (source || '-').charCodeAt(0);
    }
    kinchScores.push(shown);
    const exact = core.kinchEventScores(people, event);
    for (let i = 0; i < n; i++) kinchSum[i] += exact[i];
  }

  const order = (compare) => Array.from({ length: n }, (_, i) => i).sort((a, b) => compare(a, b) || a - b);
  const base = (i) => [people[i].wcaId, people[i].name, people[i].countryIso2];
  const sumBoard = (type) => order((a, b) => rankTotals[type][a] - rankTotals[type][b])
    .map((i) => () => [...base(i), rankTotals[type][i], ranks[type].map((c) => c[i])]);
  const score = Float64Array.from(kinchSum, (sum) => Math.round((sum / events.length) * 100) / 100);
  const kinch = order((a, b) => score[b] - score[a])
    .map((i) => () => [...base(i), score[i], kinchScores.map((c) => c[i]),
      String.fromCharCode(...sources.subarray(i * events.length, (i + 1) * events.length))]);
  // Each row is a function, so it is only built while its page is being written.
  return { 'sor-single': sumBoard('single'), 'sor-average': sumBoard('average'), kinch };
}

// Compares the Australian boards with the top of the current Australia page.
function check(boards) {
  if (!fs.existsSync(CHECK_FILE)) {
    console.log('CHECK totals: no Australia page files to compare with');
    return;
  }
  const page = JSON.parse(zlib.gunzipSync(fs.readFileSync(CHECK_FILE)));
  let compared = 0;
  let different = 0;
  const pairs = [
    ['sor-single', page.sumOfRanks.single, 'total'],
    ['sor-average', page.sumOfRanks.average, 'total'],
    ['kinch', page.kinch.overall, 'score'],
  ];
  for (const [board, theirs, field] of pairs) {
    theirs.forEach((row, i) => {
      const mine = boards?.[board][i]?.();
      compared++;
      if (!mine || mine[0] !== row.wcaId || mine[3] !== row[field]) different++;
    });
  }
  console.log(`CHECK totals au: ${compared.toLocaleString('en-AU')} rows compared with the current Australia page, ${different} differences`);
}

async function main() {
  const core = await loadBrowserModule('rankings-core.js');
  const events = core.activeEvents();
  const regions = await readPeople();
  if (!regions.get('world').length) throw new Error('No people read; do not upload these files.');

  let previous = {};
  try {
    previous = JSON.parse(fs.readFileSync(PREVIOUS, 'utf8'));
  } catch {
    // first run
  }
  const manifest = {};
  const outDir = path.join(PAGES_DIR, 'totals');
  let written = 0;
  const pack = (data) => zlib.gzipSync(JSON.stringify(data), { level: 9 });
  const save = (file, data) => {
    const body = pack(data);
    const hash = crypto.createHash('md5').update(body).digest('hex');
    manifest[file] = hash;
    if (previous[file] === hash) return;
    fs.mkdirSync(path.dirname(path.join(outDir, file)), { recursive: true });
    fs.writeFileSync(path.join(outDir, file), body);
    written++;
  };

  const counts = {};
  let australia = null;
  for (const [region, people] of regions) {
    const boards = totalsFor(core, people, events);
    counts[region] = people.length;
    for (const [board, rows] of Object.entries(boards)) {
      for (let start = 0, page = 1; start < rows.length; start += PAGE_SIZE, page++) {
        save(`${region}/${board}/${page}.json.gz`, {
          total: rows.length,
          rows: rows.slice(start, start + PAGE_SIZE).map((row) => row()),
        });
      }
    }
    if (region === 'au') australia = boards;
  }

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'index.json.gz'), pack({
    generatedAt: new Date().toISOString(),
    pageSize: PAGE_SIZE,
    events: events.map((e) => e.id),
    regions: counts,
  }));
  fs.writeFileSync(path.join(PAGES_DIR, 'totals-manifest.json'), JSON.stringify(manifest));
  console.log(`TOTALS: ${regions.size} regions, ${Object.keys(manifest).length.toLocaleString('en-AU')} pages, ${written.toLocaleString('en-AU')} changed`);
  check(australia);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
