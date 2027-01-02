// Who improved most at one competition. Before = results from competitions that started earlier;
// after = before plus this one. State and national ranks re-rank Australia with only that change.
import { activeEvents, computeRankings } from './rankings-core.js';
import { fetchPage, unpackPeople } from './country-pages.js';
import { SUPABASE_URL, SUPABASE_KEY } from './supabase-config.js';

const API = 'https://www.worldcubeassociation.org/api/v0';

async function get(path, tries = 4) {
  const res = await fetch(`${API}${path}`);
  if (res.ok) return res.json();
  if ((res.status === 429 || res.status >= 500) && tries > 1) {
    await new Promise((r) => setTimeout(r, 5000));
    return get(path, tries - 1);
  }
  throw new Error(`HTTP ${res.status}`);
}

function keepBest(events, eventId, single, average) {
  const best = (events[eventId] ||= {});
  if (single > 0 && !(best.single <= single)) best.single = single;
  if (average > 0 && !(best.average <= average)) best.average = average;
}

// { wcaId: state code }, from the file the state lists are built with.
async function loadStates() {
  const auth = { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` };
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_list_by_slug`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{"p_slug":"state-au-nsw"}' });
  const id = (await res.json())[0]?.id;
  const file = await fetch(`${SUPABASE_URL}/storage/v1/object/list-data/${id}/state-assignments.json`, { headers: auth });
  if (!file.ok) throw new Error(`states HTTP ${file.status}`);
  return (await file.json()).auto || {};
}

// { sorSingle, sorAverage, kinch } maps of wcaId -> place (equal values share one).
function places(people, events) {
  const built = computeRankings(people.filter((p) => Object.keys(p.events).length), events);
  const map = (rows, key) => {
    let place = 0;
    return new Map(rows.map((r, i) => {
      if (!i || r[key] !== rows[i - 1][key]) place = i + 1;
      return [r.wcaId, place];
    }));
  };
  return { sorsingle: map(built.sumOfRanks.single, 'total'), soraverage: map(built.sumOfRanks.average, 'total'), kinch: map(built.kinch.overall, 'score') };
}

export async function mostImproved(comp, rows, onProgress) {
  onProgress('Loading national results…');
  const code = comp.country_iso2;
  let failed = 0;
  let rankNote = '';
  let pool = [];
  let events = activeEvents();
  let states = {};
  try {
    const file = await fetchPage(code, 'people');
    events = events.filter((e) => file.events.includes(e.id));
    pool = unpackPeople(file, code);
  } catch (e) {
    rankNote = `National ranks could not load (${e.message}).`;
  }
  try { if (code === 'AU') states = await loadStates(); } catch (e) { rankNote += ` State ranks could not load (${e.message}).`; }

  const ids = [...new Set(rows.map((r) => r.wcaId).filter((id) => /^\d{4}[A-Z]{4}\d{2}$/.test(id)))];
  const found = [];
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      try {
        const [results, comps] = await Promise.all([get(`/persons/${id}/results`), get(`/persons/${id}/competitions`)]);
        const earlier = new Set(comps.filter((c) => c.id !== comp.id && c.start_date < comp.start_date).map((c) => c.id));
        const before = {};
        for (const r of results) if (earlier.has(r.competition_id)) keepBest(before, r.event_id, r.best, r.average);
        const after = structuredClone(before);
        const mine = rows.filter((r) => r.wcaId === id);
        for (const r of mine) keepBest(after, r.eventId, r.single, r.average);
        found.push({ wcaId: id, name: mine[0].name, iso: mine[0].iso, before, after });
      } catch (e) {
        console.warn(id, e);
        failed++;
      }
      onProgress(`Loading histories: ${++done} of ${ids.length}…`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  onProgress('Working out ranks…');
  const known = new Set(pool.map((p) => p.wcaId));
  const aussies = new Map(found.filter((p) => known.has(p.wcaId) || p.iso === code).map((p) => [p.wcaId, p]));
  const at = (when) => [
    ...pool.filter((p) => !aussies.has(p.wcaId)),
    ...[...aussies.values()].map((p) => ({ wcaId: p.wcaId, name: p.name, events: p[when] })),
  ];
  const both = (filter) => (pool.length ? { before: places(at('before').filter(filter), events), after: places(at('after').filter(filter), events) } : null);
  const national = both(() => true);
  const byState = {};
  for (const id of aussies.keys()) {
    const s = states[id];
    if (s) byState[s] ||= both((p) => states[p.wcaId] === s);
  }
  return { found, national, byState, states, failed, rankNote, code };
}

// Time: every timed event's drop added up (not FMC or Multi-Blind). Percent: each event's drop, added up.
function dropped(p, type, metric) {
  let total = 0;
  let count = 0;
  for (const [id, now] of Object.entries(p.after)) {
    const was = p.before[id]?.[type];
    if (!(was > now[type]) || id === '333mbf' || (metric === 'time' && id === '333fm')) continue;
    total += metric === 'time' ? was - now[type] : ((was - now[type]) / was) * 100;
    count++;
  }
  return { total, count };
}

export function drawImproved(data, metric, type, esc) {
  const name = (p) => `<td class="name-cell"><a class="name-link" href="https://www.worldcubeassociation.org/persons/${esc(p.wcaId)}" target="_blank" rel="noopener">${esc(p.name)}</a></td>`;
  const key = metric === 'kinch' ? 'kinch' : `sor${type}`;
  let head;
  let rows;
  let note;
  if (metric === 'time' || metric === 'percent') {
    note = metric === 'time' ? 'PB time taken off, added across timed events.' : 'Each event’s PB percentage drop, added up.';
    head = ['Events improved', metric === 'time' ? 'Time dropped' : 'Total %'];
    rows = data.found.map((p) => ({ p, ...dropped(p, type, metric) })).filter((r) => r.count).sort((a, b) => b.total - a.total)
      .map((r) => ({ p: r.p, cells: [r.count, `<strong>${metric === 'time' ? `${(r.total / 100).toFixed(2)}s` : `${r.total.toFixed(1)}%`}</strong>`] }));
  } else {
    note = `Places gained in ${metric === 'kinch' ? 'Kinch' : `Sum of Ranks (${type})`}. Competitors from the host country only${data.code === 'AU' ? '' : ', no state ranks outside Australia'}. ${data.rankNote}`;
    head = ['State', 'SR', 'National', 'NR'];
    const move = (ranks, id) => {
      const was = ranks?.before[key].get(id);
      const now = ranks?.after[key].get(id);
      if (!now) return { gain: null, text: '—', change: '—' };
      return { gain: was ? was - now : null, text: was ? `${was} → ${now}` : `new: ${now}`, change: was ? `<strong>${was - now > 0 ? '+' : ''}${was - now}</strong>` : '—' };
    };
    rows = data.found.map((p) => {
      const s = data.states[p.wcaId];
      const n = move(data.national, p.wcaId);
      const st = move(data.byState[s], p.wcaId);
      return { p, gain: n.gain, cells: [s ? `${esc(s.toUpperCase())} ${st.text}` : '—', st.change, n.text, n.change], show: data.national?.after[key].has(p.wcaId) };
    }).filter((r) => r.show).sort((a, b) => (b.gain ?? -Infinity) - (a.gain ?? -Infinity));
  }
  const failed = data.failed ? ` ${data.failed} competitor(s) could not be loaded.` : '';
  const body = rows.map((r, i) => `<tr class="${i < 3 ? `rank-${i + 1}` : ''}"><td class="rank-cell">${i + 1}</td>${name(r.p)}${r.cells.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('');
  return `<p class="board-note">${note}${failed}</p>${rows.length ? `<table><thead><tr><th>#</th><th class="name-header">Name</th>${head.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>` : '<p class="empty-note">Nobody to show.</p>'}`;
}
