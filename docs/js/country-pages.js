// Country pages prepared by the build (scripts/build-country-pages.js), so the browser
// does not have to rank a whole country itself. Two gzipped files per country on R2:
//
//   pages/<cc>/top.json.gz     the first 250 rows of every table (what the page opens on)
//   pages/<cc>/people.json.gz  everyone's bests, fetched only when something needs them
//                              (Show more, name search, pickers, records, date views)
//
// The build imports this file and rankings-core.js too, so both sides use one format.
// No imports here: the build loads the file on its own.

export const TOP_ROWS = 250;

const BASES = [
  'https://wca-parquet.fawcastats.workers.dev',
  'https://pub-968764766d9f40a8b51a059fe21a1a34.r2.dev',
];

// ---------- the compact people file ----------

const FIELDS = ['world', 'continent', 'country'];

export function packPeople(people, events) {
  const ids = events.map((e) => e.id);
  const ranks = (r) => FIELDS.map((f) => r?.[f] ?? null);
  return {
    events: ids,
    people: people.map((p) => [
      p.wcaId,
      p.name,
      Object.fromEntries(
        Object.entries(p.events).map(([id, e]) => [
          ids.indexOf(id),
          [e.single, e.average, ...ranks(e.singleRanks), ...ranks(e.averageRanks)],
        ])
      ),
    ]),
  };
}

export function unpackPeople(packed, countryIso2) {
  const ranks = (v) => (v.every((x) => x === null) ? null : { world: v[0], continent: v[1], country: v[2] });
  return packed.people.map(([wcaId, name, results]) => ({
    wcaId,
    name,
    countryIso2,
    events: Object.fromEntries(
      Object.entries(results).map(([i, v]) => [
        packed.events[i],
        { single: v[0], average: v[1], singleRanks: ranks(v.slice(2, 5)), averageRanks: ranks(v.slice(5, 8)) },
      ])
    ),
  }));
}

// ---------- the top file ----------

// Cuts full rankings down to the first `rows` of each table. Ranks, totals and scores
// were worked out over everyone, so they stay right. `totals` says how long each list was.
export function trimRankings(full, rows = TOP_ROWS) {
  const top = (list) => list.slice(0, rows);
  const events = full.events.map((e) => ({ ...e, single: top(e.single), average: top(e.average) }));
  const sumOfRanks = { single: top(full.sumOfRanks.single), average: top(full.sumOfRanks.average) };
  const kinch = { overall: top(full.kinch.overall) };

  const shown = new Set();
  for (const e of events) for (const r of [...e.single, ...e.average]) shown.add(r.wcaId);
  for (const r of [...sumOfRanks.single, ...sumOfRanks.average, ...kinch.overall]) shown.add(r.wcaId);

  return {
    ...full,
    people: full.people.filter((p) => shown.has(p.wcaId)),
    events,
    sumOfRanks,
    kinch,
    totals: {
      events: Object.fromEntries(full.events.map((e) => [e.id, [e.single.length, e.average.length]])),
      sumOfRanks: [full.sumOfRanks.single.length, full.sumOfRanks.average.length],
      kinch: full.kinch.overall.length,
    },
  };
}

// Marks each cut table with its real length, so it can offer "Show more" (see ui.js).
export function markPartial(rankings) {
  const { totals } = rankings;
  if (!totals) return rankings;
  const mark = (list, length) => {
    if (length > list.length) {
      list.fullLength = length;
      rankings.partial = true;
    }
  };
  for (const e of rankings.events) {
    const [single, average] = totals.events[e.id] || [0, 0];
    mark(e.single, single);
    mark(e.average, average);
  }
  mark(rankings.sumOfRanks.single, totals.sumOfRanks[0]);
  mark(rankings.sumOfRanks.average, totals.sumOfRanks[1]);
  mark(rankings.kinch.overall, totals.kinch);
  return rankings;
}

// ---------- fetching ----------

// Throws when the file is not there (a country the build does not prepare).
export async function fetchPage(countryIso2, file) {
  let lastError;
  for (const base of BASES) {
    try {
      const res = await fetch(`${base}/pages/${countryIso2.toLowerCase()}/${file}.json.gz`);
      if (res.status === 404) throw Object.assign(new Error('not built'), { missing: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).json();
    } catch (e) {
      lastError = e;
      if (e.missing) break; // both addresses are the same bucket
    }
  }
  throw lastError;
}
