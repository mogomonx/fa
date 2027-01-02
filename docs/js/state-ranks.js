// State ranks (SR) for profiles outside the state pages, and the profile's "Best ranks" pane.
import { store } from './store.js';
import { fetchPage } from './country-pages.js';
import { peakRanks } from './peak-ranks.js';
import { eventIcon } from './icons.js';
import { formatDate } from './format.js';

// Countries with state lists on this site.
const STATES = {
  au: ['nsw', 'vic', 'qld', 'wa', 'sa', 'tas', 'act', 'nt'],
  nz: ['ni', 'si'],
};
export const hasStates = (country) => String(country || '').toLowerCase() in STATES;

const files = new Map();
function stateRankings(slug) {
  if (!files.has(slug)) {
    files.set(
      slug,
      fetchPage(slug, 'rankings').catch(async () => {
        const { supabase } = await import('./auth.js');
        const { data: lists } = await supabase.rpc('get_list_by_slug', { p_slug: slug });
        if (!lists?.length) return null;
        const { data, error } = await supabase.storage.from('list-data').download(`${lists[0].id}/rankings.json`);
        return error || !data ? null : JSON.parse(await data.text());
      }).catch(() => null)
    );
  }
  return files.get(slug);
}

// The detected state from the small assignments file, so usually only one state is downloaded.
let assignments = null;
async function detectedState(wcaId, cc) {
  assignments ||= (async () => {
    const { supabase } = await import('./auth.js');
    const { data: lists } = await supabase.rpc('get_list_by_slug', { p_slug: `state-${cc}-${STATES[cc][0]}` });
    const { data } = await supabase.storage.from('list-data').download(`${lists[0].id}/state-assignments.json`);
    return JSON.parse(await data.text()).auto;
  })().catch(() => ({}));
  const code = String((await assignments)[wcaId] || '').toLowerCase();
  return STATES[cc].includes(code) ? code : null;
}

// The state list the person is on, or null. It respects people's own state choice.
const found = new Map();
export function findState(wcaId, country) {
  const cc = String(country || '').toLowerCase();
  if (!STATES[cc]) return Promise.resolve(null);
  if (!found.has(wcaId)) {
    found.set(wcaId, (async () => {
      const load = async (code) => {
        const rankings = await stateRankings(`state-${cc}-${code}`);
        return rankings?.people?.some((p) => p.wcaId === wcaId) ? { code: code.toUpperCase(), rankings } : null;
      };
      const likely = await detectedState(wcaId, cc);
      const first = likely && (await load(likely));
      if (first) return first;
      return (await Promise.all(STATES[cc].filter((c) => c !== likely).map(load))).find(Boolean) || null;
    })());
  }
  return found.get(wcaId);
}

// The person's place in their state for each result shown on the profile, live results included.
// items: [{ eventId, type, value }]. Returns Map("event|type" -> place).
export function statePlaces(state, wcaId, items, liveRows = []) {
  const members = new Set(state.rankings.people.map((p) => p.wcaId));
  const out = new Map();
  for (const { eventId, type, value } of items) {
    const event = state.rankings.events.find((e) => e.id === eventId);
    const best = new Map((event?.[type] || []).map((r) => [r.wcaId, r.value]));
    for (const r of liveRows) {
      if (r.event_id !== eventId || r.type !== type || !(r.value > 0) || !members.has(r.wca_id)) continue;
      if (!(best.get(r.wca_id) <= r.value)) best.set(r.wca_id, r.value);
    }
    let ahead = 0;
    for (const [id, v] of best) if (id !== wcaId && v < value) ahead++;
    out.set(`${eventId}|${type}`, ahead + 1);
  }
  return out;
}

// Every national result of one event (loaded when asked for, and kept).
const loaded = new Map();
function nationalResults(country, eventId) {
  const key = `${country}|${eventId}`;
  if (!loaded.has(key)) {
    const read = (async () => {
      if (!/^[A-Z]{2}$/.test(country) || !/^[a-z0-9]+$/.test(eventId)) throw new Error('Bad country or event');
      const { queryParquet } = await import('./db.js');
      await queryParquet('SET enable_object_cache = true').catch(() => {});
      const t0 = performance.now();
      // One row per person per day is all the places need.
      const rows = await queryParquet(
        `SELECT wca_id, year, month, day,
                min(CASE WHEN best > 0 THEN best END) AS single, min(CASE WHEN average > 0 THEN average END) AS average
         FROM results_by_country.parquet
         WHERE country_iso2 = '${country}' AND event_id = '${eventId}'
         GROUP BY wca_id, year, month, day`
      );
      console.info(`Best ranks: ${rows.length} rows for ${country} ${eventId} in ${Math.round(performance.now() - t0)} ms`);
      const pad = (n) => String(n).padStart(2, '0');
      return rows.map((r) => ({ wcaId: r.wca_id, eventId, date: `${r.year}-${pad(r.month)}-${pad(r.day)}`, single: r.single, average: r.average }));
    })();
    read.catch(() => loaded.delete(key));
    loaded.set(key, read);
  }
  return loaded.get(key);
}

// This week's results, added to the table once they arrive.
async function withLive(country, eventId, entries) {
  if (country !== 'AU' && country !== 'NZ') return null;
  const au = await import('./live-au.js');
  await au.liveRows(country);
  const ids = new Set(entries.map((e) => e.wcaId));
  const added = au.entries.filter((e) => e.eventId === eventId && ids.has(e.wcaId));
  return added.length ? entries.concat(added) : null;
}

// Draws the "Best ranks" pane of a profile: one event at a time.
export function mountBestRanks(pane, wcaId, country, events) {
  if (!events.length) {
    pane.innerHTML = '<p class="empty-note">No results yet.</p>';
    return;
  }
  pane.innerHTML = `
    <p class="board-note">The highest place ever held, worked out by competition date. State places use today’s state members.</p>
    <div class="panel-controls"><select aria-label="Event">${events.map((e) => `<option value="${e.id}">${e.name}</option>`).join('')}</select></div>
    <div class="best-ranks-table"></div>`;
  const select = pane.querySelector('select');
  const table = pane.querySelector('.best-ranks-table');
  const draw = async () => {
    const eventId = select.value;
    table.innerHTML = '<p class="empty-note">Loading every result for this event…</p>';
    try {
      let entries = await nationalResults(country, eventId);
      let state = null;
      const show = () => {
        if (select.value !== eventId) return;
        const until = [store.timeTravelDate, store.timeFrame?.end].filter(Boolean).sort()[0] || null;
        const members = state && new Set(state.rankings.people.map((p) => p.wcaId));
        const scopes = [['National', entries]];
        if (state) scopes.push([`${state.code} state`, entries.filter((e) => members.has(e.wcaId))]);
        const rows = scopes.flatMap(([scope, list]) =>
          ['single', 'average'].flatMap((type) => {
            const r = peakRanks(list, eventId, type, until).get(wcaId);
            return r ? [`<tr><td>${scope}</td><td>${type === 'single' ? 'Single' : 'Average'}</td><td>#${r.now}</td><td><strong>#${r.peak}</strong></td><td>${formatDate(r.date)}</td></tr>`] : [];
          })
        );
        const name = events.find((e) => e.id === eventId).name;
        table.innerHTML = rows.length
          ? `<div class="scroll-table"><table><thead><tr><th>${eventIcon(eventId, name)}</th><th>Type</th><th>Now</th><th>Best ever</th><th>First reached</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`
          : '<p class="empty-note">No results to rank.</p>';
      };
      show(); // national places first; state and live rows fill in after
      await Promise.all([
        findState(wcaId, country).then((s) => { state = s; if (s) show(); }).catch((err) => console.warn('State unavailable:', err)),
        withLive(country, eventId, entries).then((all) => { if (all) { entries = all; show(); } }).catch((err) => console.warn('Live results unavailable:', err)),
      ]);
    } catch (err) {
      console.warn('Best ranks unavailable:', err);
      table.innerHTML = '<p class="empty-note">Could not load the results. Pick the event again to retry.</p>';
    }
  };
  select.addEventListener('change', draw);
  pane.draw = draw;
}
