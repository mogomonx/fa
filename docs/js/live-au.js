// Live results for state rankings and the Australia / New Zealand pages: every result at that
// country's competitions from the last week, read straight from both live systems.
import { overlayRankings } from './live-overlay.js';

const WCA = 'https://www.worldcubeassociation.org/api';
const OLD = 'https://live.worldcubeassociation.org/api';
const KEEP_MS = 10 * 60000;
const DAY = 86400000;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// What the last read found, shown on the page so a missing result can be traced.
export let report = '';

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
  const jobs = (w.events || []).flatMap((e) => (e.rounds || []).map((round) => async () => {
    const data = await json(`${WCA}/v1/competitions/${comp.id}/live/rounds/${round.id}`);
    const ids = new Map((data.competitors || []).map((p) => [p.id, p.wca_id]));
    for (const x of data.results || []) add(rows, ids.get(x.registration_id), e.id, `${comp.id}:${round.id}`, x.best, x.average);
  }));
  await pool(jobs, failed);
}

async function oldSystem(liveId, rows, failed) {
  const { competition } = await gql(`{ competition(id:"${liveId}") { competitionEvents { event { id } rounds { id } } } }`);
  const jobs = competition.competitionEvents.flatMap((e) => e.rounds.map((round) => async () => {
    const d = await gql(`{ round(id:"${round.id}") { results { best average person { wcaId } } } }`);
    for (const x of d.round.results) add(rows, x.person.wcaId, e.event.id, `live:${round.id}`, x.best, x.average);
  }));
  await pool(jobs, failed);
}

export async function liveRows(country) {
  const key = `live-${country}`;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved?.report && Date.now() - saved.at < KEEP_MS) { report = saved.report; return saved.rows; }
  } catch {}
  const today = day(Date.now() + DAY / 2);
  const from = day(Date.now() - 7 * DAY);
  const list = await json(`${WCA}/v0/competitions?country_iso2=${country}&ongoing_and_future=${from}&end=${day(Date.now() + 7 * DAY)}&per_page=100`);
  const comps = list.filter((c) => c.start_date <= today && !c.cancelled_at);
  const rows = [];
  const failed = [];
  let oldIds = null;
  for (const c of comps) {
    try {
      if (c.scoretaking_software === 'internal') await newSystem(c, rows, failed);
      else if (c.scoretaking_software === 'wca_live') {
        oldIds ||= new Map((await gql(`{ competitions(from:"${from}", limit:600) { id wcaId } }`)).competitions.map((x) => [x.wcaId, x.id]));
        if (oldIds.has(c.id)) await oldSystem(oldIds.get(c.id), rows, failed);
      }
    } catch (e) { failed.push(e.message); }
  }
  report = `${comps.length} competitions, ${rows.length} results${failed.length ? `, ${failed.length} requests failed (${failed[0]})` : ''}`;
  if (failed.length) console.warn(`Live results incomplete: ${failed.length} request(s) failed (${failed[0]})`);
  else { try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), rows, report })); } catch {} }
  return rows;
}

// Returns the rankings with live results laid over them, or null when nothing got better.
export const overlayLive = (rankings, rows) => overlayRankings(rankings, rows)?.rankings || null;
