// Live results for state rankings and the Australia / New Zealand pages: every result at that
// country's competitions from the last week, read straight from both live systems.

const WCA = 'https://www.worldcubeassociation.org/api';
const OLD = 'https://live.worldcubeassociation.org/api';
const KEEP_MS = 10 * 60000;
const DAY = 86400000;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// What the last read found, shown on the page so a missing result can be traced.
export let report = '';
// The same results as full history entries (the shape the Misc tables read).
export let entries = [];
let found = [];

// One result: kept as a history entry, and as ranking rows through add().
function keep(comp, eventId, number, last, wcaId, name, best, average, solves, pos) {
  if (!(solves || []).length) return;
  wcaId ||= `new:${name}`; // first-timers have no WCA ID yet
  found.push({
    wcaId, name, eventId, competitionId: comp.id, competitionName: comp.name, date: comp.start_date,
    round: number === last ? 'f' : String(number), roundName: number === last ? 'Final' : `Round ${number}`, roundRank: null,
    pos: pos ?? null, single: best, average, attempts: solves,
  });
}

async function json(url, options) {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(30000) });
      if (res.ok) return await res.json();
      throw new Error(`HTTP ${res.status} from ${new URL(url).pathname}`);
    } catch (e) {
      if (i >= 2 || /HTTP 40[34]/.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
  }
}
const gql = async (query) => {
  const r = await json(OLD, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) });
  if (!r.data) throw new Error('WCA Live query failed');
  return r.data;
};

// Runs the jobs three at a time; one that fails is skipped and counted.
async function pool(jobs, failed) {
  const queue = [...jobs];
  await Promise.all([1, 2, 3].map(async () => {
    while (queue.length) {
      try { await queue.shift()(); } catch (e) { failed.push(e.message); }
    }
  }));
}

function add(rows, wcaId, eventId, resultId, best, average) {
  if (!wcaId) return;
  if (best > 0) rows.push({ wca_id: wcaId, event_id: eventId, type: 'single', value: best, result_id: resultId });
  if (average > 0 && eventId !== '333mbf') rows.push({ wca_id: wcaId, event_id: eventId, type: 'average', value: average, result_id: resultId });
}

async function newSystem(comp, rows, failed) {
  const w = await json(`${WCA}/v0/competitions/${comp.id}/wcif/public`);
  const jobs = (w.events || []).flatMap((e) => (e.rounds || []).map((round, i) => async () => {
    const data = await json(`${WCA}/v1/competitions/${comp.id}/live/rounds/${round.id}`);
    const people = new Map((data.competitors || []).map((p) => [p.id, p]));
    for (const x of data.results || []) {
      const p = people.get(x.registration_id) || {};
      add(rows, p.wca_id, e.id, `${comp.id}:${round.id}`, x.best, x.average);
      const solves = [...(x.attempts || [])].sort((a, b) => a.attempt_number - b.attempt_number).map((a) => a.value);
      keep(comp, e.id, i + 1, e.rounds.length, p.wca_id, p.name, x.best, x.average, solves, x.global_pos);
    }
  }));
  await pool(jobs, failed);
}

async function oldSystem(comp, liveId, rows, failed) {
  const { competition } = await gql(`{ competition(id:"${liveId}") { competitionEvents { event { id } rounds { id } } } }`);
  const jobs = competition.competitionEvents.flatMap((e) => e.rounds.map((round, i) => async () => {
    const d = await gql(`{ round(id:"${round.id}") { results { ranking best average attempts { result } person { wcaId name } } } }`);
    for (const x of d.round.results) {
      add(rows, x.person.wcaId, e.event.id, `live:${round.id}`, x.best, x.average);
      keep(comp, e.event.id, i + 1, e.rounds.length, x.person.wcaId, x.person.name, x.best, x.average, (x.attempts || []).map((a) => a.result), x.ranking);
    }
  }));
  await pool(jobs, failed);
}

// Callers asking for the same country at once share one read; different countries take turns,
// because the readers below collect into shared variables.
let queue = Promise.resolve();
const reading = new Map();
export function liveRows(country) {
  if (!reading.has(country)) {
    const next = queue.then(() => readCountry(country)).finally(() => reading.delete(country));
    queue = next.catch(() => {});
    reading.set(country, next);
  }
  return reading.get(country);
}

// Several countries together (group lists with members from more than one).
export async function liveFor(countries) {
  const rows = [];
  const all = [];
  const reports = [];
  for (const country of countries) {
    rows.push(...(await liveRows(country)));
    all.push(...entries);
    reports.push(report);
  }
  entries = all;
  report = reports.join('; ');
  return rows;
}

async function readCountry(country) {
  const key = `live-${country}`;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved?.entries && Date.now() - saved.at < KEEP_MS) { report = saved.report; entries = saved.entries; return saved.rows; }
  } catch {}
  const today = day(Date.now() + DAY / 2);
  const from = day(Date.now() - 7 * DAY);
  const list = await json(`${WCA}/v0/competitions?country_iso2=${country}&ongoing_and_future=${from}&end=${day(Date.now() + 7 * DAY)}&per_page=100`);
  const comps = list.filter((c) => c.start_date <= today && !c.cancelled_at);
  const rows = [];
  const failed = [];
  found = [];
  let oldIds = null;
  for (const c of comps) {
    try {
      if (c.scoretaking_software === 'internal') await newSystem(c, rows, failed);
      else if (c.scoretaking_software === 'wca_live') {
        oldIds ||= new Map((await gql(`{ competitions(from:"${from}", limit:600) { id wcaId } }`)).competitions.map((x) => [x.wcaId, x.id]));
        if (oldIds.has(c.id)) await oldSystem(c, oldIds.get(c.id), rows, failed);
      }
    } catch (e) { failed.push(e.message); }
  }
  report = `${comps.length} competitions, ${rows.length} results${failed.length ? `, ${failed.length} requests failed (${failed[0]})` : ''}`;
  entries = found;
  if (failed.length) console.warn(`Live results incomplete: ${failed.length} request(s) failed (${failed[0]})`);
  else { try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), rows, report, entries })); } catch {} }
  return rows;
}

// Every live result of one competition, for the competition page.
export async function competitionEntries(comp) {
  found = [];
  const failed = [];
  if (comp.scoretaking_software === 'internal') await newSystem(comp, [], failed);
  else {
    const from = day(Date.parse(comp.start_date) - DAY);
    const list = (await gql(`{ competitions(from:"${from}", limit:600) { id wcaId } }`)).competitions;
    const match = list.find((x) => x.wcaId === comp.id);
    if (match) await oldSystem(comp, match.id, [], failed);
  }
  return { entries: found, failed: failed.length };
}

// Live results the history does not hold yet, for people on this page.
export function newEntries(history, live, people) {
  const ids = new Set(people.map((p) => p.wcaId));
  const key = (e) => `${e.wcaId}|${e.eventId}|${e.competitionId}|${e.single}|${e.average}`;
  const have = new Set(history.map(key));
  return live.filter((e) => ids.has(e.wcaId) && !have.has(key(e)));
}

// Returns the rankings with live results laid over them, or null when nothing got better.
// (Loaded when needed: it brings in the list page's code, which other pages must not run.)
export const overlayLive = async (rankings, rows) => (await import('./live-overlay.js')).overlayRankings(rankings, rows)?.rankings || null;
