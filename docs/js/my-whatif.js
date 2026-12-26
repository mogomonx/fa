// PR What-If: type in any PRs and the whole list is re-ranked as if they were real.
// Only this browser sees it; nothing is sent anywhere. Typed values are remembered here.
import * as core from './rankings-core.js';
import { peopleFromRankings } from './live-core.js';
import { markList } from './live-overlay.js';
import { store, LIST_ID } from './store.js';
import { esc } from './ui.js';
import { eventIcon } from './icons.js';
import { mountPersonPicker } from './person-picker.js';
import { parseWhatIfResult } from './tabs/more-stats.js';

let applied = null; // { real: {rankings, individual}, rankings: the what-if copy }
let redraw = () => {};

const byId = (id) => document.getElementById(id);
const storageKey = (wcaId) => `pr-whatif:${LIST_ID}:${wcaId}`;
const realRankings = () => applied?.real.rankings || store.rankings;

function saved(wcaId) {
  try {
    return JSON.parse(localStorage.getItem(storageKey(wcaId))) || {};
  } catch {
    return {};
  }
}

function save(wcaId, values) {
  try {
    localStorage.setItem(storageKey(wcaId), JSON.stringify(values));
  } catch {
    // Private browsing and the like: the boxes just are not remembered.
  }
}

// A copy of `rankings` with this person's bests replaced by `edits` ([{eventId, type, value}]).
export function rankingsWith(rankings, wcaId, edits) {
  const people = peopleFromRankings(rankings);
  for (const ev of rankings.events) {
    for (const type of ['single', 'average']) {
      for (const row of ev[type] || []) {
        const record = people.get(row.wcaId)?.events[ev.id];
        if (record) record[`${type}Ranks`] = row.officialRanks;
      }
    }
  }
  const person = people.get(wcaId);
  for (const { eventId, type, value } of edits) {
    const record = (person.events[eventId] ||= { single: null, average: null });
    record[type] = value;
    record[`${type}Ranks`] = null; // official world ranks are unknown for a made-up result
  }

  const built = core.computeRankings([...people.values()], core.activeEvents().filter((e) => rankings.events.some((r) => r.id === e.id)));
  const next = { ...rankings, events: built.events, sumOfRanks: built.sumOfRanks, kinch: built.kinch };

  const title = 'What-if result';
  const me = new Set([wcaId]);
  const none = new Set();
  for (const ev of next.events) {
    const old = rankings.events.find((e) => e.id === ev.id);
    for (const type of ['single', 'average']) {
      const edited = edits.some((e) => e.eventId === ev.id && e.type === type);
      markList(old[type] || [], ev[type], (r) => r.value, false, edited ? me : none, (r) => r.display, title);
    }
  }
  markList(rankings.kinch.overall, next.kinch.overall, (r) => r.score, true, me, (r) => r.score.toFixed(2), title);
  for (const type of ['single', 'average']) {
    markList(rankings.sumOfRanks[type], next.sumOfRanks[type], (r) => r.total, false, me, (r) => String(r.total), title);
  }
  return next;
}

function turnOff() {
  if (!applied) return;
  store.rankings = applied.real.rankings;
  store.individual = applied.real.individual;
  applied = null;
  redraw();
}

// Called after every redraw. A date view replaces the rankings, which ends the what-if.
export function syncWhatIfBar() {
  if (applied && store.rankings !== applied.rankings) applied = null;
  let bar = byId('whatif-bar');
  if (!applied) {
    bar?.remove();
    return;
  }
  if (bar) return;
  bar = document.createElement('div');
  bar.id = 'whatif-bar';
  bar.className = 'whatif-bar';
  bar.innerHTML = '<span>Showing your what-if PRs. Only you can see this.</span><button type="button" class="csv-btn">Turn off</button>';
  bar.querySelector('button').addEventListener('click', turnOff);
  document.body.appendChild(bar);
}

// The result typed for one box, shown back in the same format it is typed in.
function current(event, wcaId, type) {
  return (event[type] || []).find((r) => r.wcaId === wcaId)?.display || '';
}

function drawForm() {
  const select = byId('prwhatif-person-select');
  const container = byId('prwhatif-table');
  const note = byId('prwhatif-note');
  const wcaId = select.value;
  const values = saved(wcaId);
  note.textContent = 'Type any results you like. Empty boxes keep the current PR.';

  const input = (event, type) => {
    if (type === 'average' && !event.hasAverage) return '—';
    const key = `${event.id}:${type}`;
    return `<input type="text" class="number-input whatif-input" autocomplete="off" data-key="${key}" data-event="${event.id}" data-type="${type}" value="${esc(values[key] || '')}" placeholder="${esc(current(event, wcaId, type) || 'no result')}" aria-label="${esc(event.name)} ${type}">`;
  };
  container.innerHTML = `<table><thead><tr><th>Event</th><th>Single</th><th>Average</th></tr></thead><tbody>${realRankings()
    .events.map((e) => `<tr><td>${eventIcon(e.id, e.name)}</td><td>${input(e, 'single')}</td><td>${input(e, 'average')}</td></tr>`)
    .join('')}</tbody></table>`;
}

function apply() {
  const wcaId = byId('prwhatif-person-select').value;
  const note = byId('prwhatif-note');
  if (!wcaId) return;
  const values = {};
  const edits = [];
  for (const box of byId('prwhatif-table').querySelectorAll('input')) {
    const { event: eventId, type, key } = box.dataset;
    const parsed = parseWhatIfResult(box.value, eventId, type === 'average');
    if (parsed.empty) continue;
    if (parsed.error) {
      note.textContent = `${box.getAttribute('aria-label')}: ${parsed.error}`;
      box.focus();
      return;
    }
    values[key] = box.value.trim();
    edits.push({ eventId, type, value: parsed.value });
  }
  save(wcaId, values);
  if (!edits.length) {
    turnOff();
    note.textContent = 'Nothing typed, so these are your real PRs.';
    return;
  }

  const real = applied?.real || { rankings: store.rankings, individual: store.individual };
  const rankings = rankingsWith(real.rankings, wcaId, edits);
  const breakdowns = { ...(real.individual?.breakdowns || {}) };
  for (const { eventId, type } of edits) {
    breakdowns[wcaId] = { ...breakdowns[wcaId] };
    breakdowns[wcaId][eventId] = { ...breakdowns[wcaId][eventId], [type]: { competitionName: 'What-if', solves: null } };
  }
  applied = { real, rankings };
  store.rankings = rankings;
  store.individual = real.individual && { ...real.individual, breakdowns };
  redraw();
  note.textContent = `Applied ${edits.length} result${edits.length === 1 ? '' : 's'}. Rankings, records, Kinch and Sum of Ranks now include ${edits.length === 1 ? 'it' : 'them'}.`;
}

let wired = false;

export function renderPrWhatIf(refresh) {
  redraw = refresh;
  const select = byId('prwhatif-person-select');
  if (!select) return;
  // The redraw our own Apply causes must not wipe the message or the boxes.
  if (applied && store.rankings === applied.rankings && byId('prwhatif-table').childElementCount) return;
  mountPersonPicker(select, { getPeople: () => realRankings().kinch.overall, defaultToMe: true });
  if (!wired) {
    wired = true;
    select.addEventListener('change', () => {
      turnOff();
      drawForm();
    });
    byId('prwhatif-apply').addEventListener('click', apply);
    byId('prwhatif-clear').addEventListener('click', () => {
      save(select.value, {});
      turnOff();
      drawForm();
    });
  }
  drawForm();
}
