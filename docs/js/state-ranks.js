// State ranks (SR) for profiles outside the state pages, and the profile's "Best ranks" pane.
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

// Best-ever places, worked out by the daily build (scripts/build-best-ranks.py).
async function bestEver(wcaId) {
  if (!/^[0-9]{4}[A-Z]{4}[0-9]{2}$/.test(wcaId)) throw new Error('Bad WCA ID');
  const { queryParquet } = await import('./db.js');
  await queryParquet('SET enable_object_cache = true').catch(() => {});
  return queryParquet(`SELECT * FROM best_ranks.parquet WHERE wca_id = '${wcaId}'`);
}

const SCOPES = ['country', 'continent', 'world'];

// Draws the "Best ranks" pane of a profile. live: promise of this week's places (or null).
export function mountBestRanks(pane, wcaId, country, events, live) {
  if (!events.length) {
    pane.innerHTML = '<p class="empty-note">No results yet.</p>';
    return;
  }
  pane.draw = async () => {
    pane.innerHTML = '<p class="empty-note">Loading best ranks…</p>';
    let rows;
    try {
      rows = await bestEver(wcaId);
    } catch (err) {
      console.warn('Best ranks unavailable:', err);
      pane.innerHTML = '<p class="empty-note">Best ranks aren’t available yet. They appear after the next daily data build.</p>';
      return;
    }
    const found = new Map(rows.map((r) => [`${r.event_id}|${r.type}`, r]));
    const show = (now) => {
      const cell = (id, type, scope) => {
        const row = found.get(`${id}|${type}`);
        let place = row?.[scope];
        let when = place ? formatDate(row[`${scope}_date`]) : '';
        const current = now?.get(`${id}|${type}`)?.[scope];
        if (current > 0 && (!place || current < place)) [place, when] = [current, 'this week'];
        return place ? `<td title="${when}"><strong>${place}</strong></td>` : '<td>—</td>';
      };
      const body = events
        .map((e) => `<tr><td class="icon-cell">${eventIcon(e.id, e.name)}</td><td class="event-name-cell">${e.name}</td>${SCOPES.map((s) => cell(e.id, 'single', s)).join('')}${[...SCOPES].reverse().map((s) => cell(e.id, 'average', s)).join('')}</tr>`)
        .join('');
      pane.querySelector('.best-table').innerHTML = `<div class="table-wrap"><table class="records-table"><thead>
        <tr><th colspan="2"></th><th class="grp" colspan="3">Single</th><th class="grp grp-avg" colspan="3">Average</th></tr>
        <tr><th></th><th class="event-name-cell">Event</th><th>NR</th><th>CR</th><th>WR</th><th>WR</th><th>CR</th><th>NR</th></tr>
      </thead><tbody>${body}</tbody></table></div>`;
    };
    pane.innerHTML = '<p class="board-note">The highest place ever held. Hover a number to see when it was first reached.</p><div class="best-table"></div><div class="best-state"></div>';
    show(null);
    live?.then(show);
    mountStateBest(pane.querySelector('.best-state'), wcaId, country, events);
  };
}

// Best-ever state place, one event at a time (it needs every result of the country).
async function mountStateBest(box, wcaId, country, events) {
  const state = await findState(wcaId, country).catch(() => null);
  if (!state) return;
  box.innerHTML = `<h3>Best ${state.code} state rank</h3>
    <div class="panel-controls"><select aria-label="Event"><option value="">Pick an event</option>${events.map((e) => `<option value="${e.id}">${e.name}</option>`).join('')}</select></div>
    <p class="best-state-out"></p>`;
  const select = box.querySelector('select');
  const out = box.querySelector('.best-state-out');
  const members = new Set(state.rankings.people.map((p) => p.wcaId));
  select.onchange = async () => {
    const eventId = select.value;
    if (!eventId) return;
    out.textContent = 'Loading…';
    try {
      const entries = (await nationalResults(country, eventId)).filter((e) => members.has(e.wcaId));
      if (select.value !== eventId) return;
      out.textContent = ['single', 'average']
        .flatMap((type) => {
          const r = peakRanks(entries, eventId, type).get(wcaId);
          return r ? [`${type === 'single' ? 'Single' : 'Average'}: #${r.peak} (${formatDate(r.date)})`] : [];
        })
        .join(' · ') || 'No results to rank.';
    } catch (err) {
      console.warn('State best rank unavailable:', err);
      out.textContent = 'Could not load the results.';
    }
  };
}
