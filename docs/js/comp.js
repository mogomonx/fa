// One competition's own Sum of Ranks and Kinch, from official results or, until they are posted, live ones.
import { activeEvents, computeRankings } from './rankings-core.js';
import { competitionEntries } from './live-au.js';
import { flagEmoji, formatDate, kinchColor } from './format.js';
import { eventIcon } from './icons.js';
import { EXTRAS, bindExtras } from './comp-extras.js';
import { mostImproved } from './comp-improved.js';

const WCA = 'https://www.worldcubeassociation.org/api/v0/competitions';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const json = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

const link = (c) => `<li><a href="comp.html?id=${esc(c.id)}">${esc(c.name)}</a> <small>${esc(formatDate(c.start_date))} · ${esc(c.city)}</small></li>`;

async function search(query) {
  const list = await json(`${WCA}?${query}&per_page=25`);
  $('matches').innerHTML = list.map(link).join('') || '<li>No competitions found.</li>';
}

const view = { board: 'records', type: 'single', view: 'leaderboard' };
let built;
let people;
let comp;
let compRows;
let improved; // null until asked for, then 'loading', an error message or the result

const colored = (score) => `<span style="color:${kinchColor(score)}">${score.toFixed(2)}</span>`;
const MEDALS = { 1: 'rank-gold', 2: 'rank-silver', 3: 'rank-bronze' };

function cell(v) {
  if (v == null) return '—';
  if (view.board === 'kinch') return `${colored(v.score)}<span class="kinch-source">${v.source ? v.source[0] : ''}</span>`;
  const cls = v.hasResult ? MEDALS[v.rank] : 'rank-none';
  return cls ? `<span class="${cls}">${v.rank}</span>` : v.rank;
}

async function loadImproved() {
  improved = 'loading';
  try {
    improved = await mostImproved(comp, compRows, (done, total) => {
      if (view.board === 'improved') $('board').innerHTML = `<p class="empty-note">Loading histories: ${done} of ${total}…</p>`;
    });
  } catch (e) {
    improved = `Could not load (${e.message}). Click the tab again to retry.`;
  }
  if (view.board === 'improved') draw();
}

function drawImproved() {
  if (improved === 'loading') return;
  if (typeof improved === 'string' || !improved) {
    $('board').innerHTML = `<p class="empty-note">${esc(improved || 'Loading…')}</p>`;
    return;
  }
  const body = improved.list.map((r, i) => `<tr><td class="rank-cell">${r.first ? '—' : i + 1}</td><td class="name-cell"><a class="name-link" href="https://www.worldcubeassociation.org/persons/${esc(r.wcaId)}" target="_blank" rel="noopener">${esc(r.name)}</a>${r.first ? ' <small>first comp</small>' : ''}</td><td>${colored(r.before)}</td><td>${colored(r.after)}</td><td><strong>+${r.change.toFixed(2)}</strong></td></tr>`).join('');
  const missed = improved.failed ? `<p class="empty-note">${improved.failed} competitor(s) could not be loaded.</p>` : '';
  $('board').innerHTML = improved.list.length
    ? `<p class="board-note">National Kinch before and after this competition, Australians only, against today's national records.</p><table><thead><tr><th>#</th><th class="name-header">Name</th><th>Before</th><th>After</th><th>Change</th></tr></thead><tbody>${body}</tbody></table>${missed}`
    : `<p class="empty-note">No Australian competitors to compare.</p>${missed}`;
}

// The same two layouts as a list's All-Rounding tab.
function draw() {
  const isImproved = view.board === 'improved';
  const tabled = view.board === 'sor' || view.board === 'kinch';
  $('type-toggle').style.display = view.board === 'sor' || view.board === 'rankings' ? '' : 'none';
  $('view-toggle').style.display = tabled ? '' : 'none';
  if (isImproved) {
    if (!improved || (typeof improved === 'string' && improved !== 'loading')) loadImproved();
    drawImproved();
    return;
  }
  if (EXTRAS[view.board]) {
    const who = (id) => {
      const p = people.get(id);
      return `${p.countryIso2 ? flagEmoji(p.countryIso2) : ''} <a class="name-link" href="https://www.worldcubeassociation.org/persons/${esc(id)}" target="_blank" rel="noopener">${esc(p.name)}</a>`;
    };
    $('board').innerHTML = EXTRAS[view.board](built, who, view.board === 'h2h' ? people : view.type);
    return;
  }
  const kinch = view.board === 'kinch';
  const rows = kinch ? built.kinch.overall : built.sumOfRanks[view.type];
  const events = view.view === 'detailed' && rows.length ? built.events.filter((e) => e.id in rows[0].components) : [];
  const head = events.map((e) => `<th>${eventIcon(e.id, e.name)}</th>`).join('');
  const body = rows.map((row, i) => {
    const p = people.get(row.wcaId);
    const name = `<a class="name-link" href="https://www.worldcubeassociation.org/persons/${esc(row.wcaId)}" target="_blank" rel="noopener">${esc(p.name)}</a>`;
    return `<tr class="${i < 3 ? `rank-${i + 1}` : ''}"><td class="rank-cell">${i + 1}</td><td class="name-cell">${p.countryIso2 ? flagEmoji(p.countryIso2) : ''} ${name}</td>${events.map((e) => `<td>${cell(row.components[e.id])}</td>`).join('')}<td><strong>${kinch ? colored(row.score) : row.total}</strong></td></tr>`;
  }).join('');
  $('board').innerHTML = rows.length
    ? `<table><thead><tr><th>#</th><th class="name-header">Name</th>${head}<th>${kinch ? 'Kinch' : 'Total'}</th></tr></thead><tbody>${body}</tbody></table>`
    : '<p class="empty-note">No results yet.</p>';
}

bindExtras($('board'), draw);

for (const [id, key] of [['board-tabs', 'board'], ['type-toggle', 'type'], ['view-toggle', 'view']]) {
  const buttons = $(id).querySelectorAll('button');
  buttons.forEach((b) => b.addEventListener('click', () => {
    view[key] = b.dataset[key];
    buttons.forEach((x) => x.classList.toggle('active', x === b));
    draw();
  }));
}

async function show(id) {
  $('form').hidden = true;
  $('status').textContent = 'Loading results…';
  comp = await json(`${WCA}/${encodeURIComponent(id)}`);
  $('title').textContent = comp.name;

  let rows = (await json(`${WCA}/${encodeURIComponent(id)}/results`)).map((r) => ({
    wcaId: r.wca_id, name: r.name, iso: r.country_iso2, eventId: r.event_id, single: r.best, average: r.average,
  }));
  let note = 'Official results.';
  if (!rows.length) {
    const live = await competitionEntries(comp);
    rows = live.entries;
    note = `Live results, so far.${live.failed ? ` ${live.failed} request(s) failed; reload to try again.` : ''}`;
  }
  if (!rows.length) { $('status').textContent = 'No results for this competition yet.'; return; }

  people = new Map();
  for (const r of rows) {
    if (!people.has(r.wcaId)) people.set(r.wcaId, { wcaId: r.wcaId, name: r.name, countryIso2: r.iso, events: {} });
    const p = people.get(r.wcaId);
    const best = (p.events[r.eventId] ||= {});
    for (const type of ['single', 'average']) {
      if (r[type] > 0 && !(best[type] <= r[type])) best[type] = r[type];
    }
  }
  compRows = rows;
  const held = new Set(rows.map((r) => r.eventId));
  built = computeRankings([...people.values()], activeEvents().filter((e) => held.has(e.id)));

  $('status').textContent = `${people.size} competitors, ${held.size} events. ${note}`;
  $('boards').hidden = false;
  draw();
}

const fail = (e) => { $('status').textContent = `Could not load (${e.message}). Reload to try again.`; };
$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  search(`q=${encodeURIComponent($('q').value.trim())}`).catch(fail);
});

const id = new URLSearchParams(location.search).get('id');
if (id) show(id).catch(fail);
else search(`country_iso2=AU&sort=-start_date&start=2026-11-01&end=${new Date(Date.now() + 86400000).toISOString().slice(0, 10)}`).catch(fail);
