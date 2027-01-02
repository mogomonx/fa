// One competition's own Sum of Ranks and Kinch, from official results or, until they are posted, live ones.
import { activeEvents, computeRankings } from './rankings-core.js';
import { competitionEntries } from './live-au.js';
import { flagEmoji, formatDate, kinchColor } from './format.js';
import { eventIcon } from './icons.js';
import { EXTRAS, bindExtras } from './comp-extras.js';
import { mostImproved, drawImproved } from './comp-improved.js';

const WCA = 'https://www.worldcubeassociation.org/api/v0/competitions';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const json = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

const link = (c) => `<li><a href="comp.html?id=${esc(c.id)}">${flagEmoji(c.country_iso2)} ${esc(c.name)}</a> <small>${esc(formatDate(c.start_date))} · ${esc(c.city)}</small></li>`;

const COUNTRIES = 'AD AE AF AL AM AR AT AU AZ BA BD BE BG BH BN BO BR BY CA CH CL CN CO CR CU CY CZ DE DK DO DZ EC EE EG ES FI FR GB GE GH GR GT HK HN HR HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KR KW KZ LA LB LK LT LU LV MA MD ME MG MK MM MN MO MT MU MX MY NI NL NO NP NZ OM PA PE PH PK PL PS PT PY QA RO RS RU SA SE SG SI SK SV SY TH TJ TN TR TW UA US UY UZ VE VN ZA ZM ZW'.split(' ');
const today = new Date().toLocaleDateString('en-CA'); // yyyy-mm-dd, local
let page = 1;

// Newest first, over every competition that has started, narrowed by whatever is filled in.
async function search(more = false) {
  page = more ? page + 1 : 1;
  const year = $('year').value;
  const params = new URLSearchParams({ sort: '-start_date', per_page: 25, page, end: year && year < today.slice(0, 4) ? `${year}-12-31` : new Date(Date.now() + 4 * 86400000).toLocaleDateString('en-CA') });
  if (year) params.set('start', `${year}-01-01`);
  if ($('country').value) params.set('country_iso2', $('country').value);
  if ($('q').value.trim()) params.set('q', $('q').value.trim());
  const list = await json(`${WCA}?${params}`);
  const html = list.filter((c) => c.start_date <= today).map(link).join('');
  if (more) $('matches').insertAdjacentHTML('beforeend', html);
  else $('matches').innerHTML = html || '<li>No competitions found.</li>';
  $('more').hidden = list.length < 25;
}

function setupSearch() {
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  $('country').insertAdjacentHTML('beforeend', COUNTRIES.map((c) => [names.of(c), c]).sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, c]) => `<option value="${c}">${esc(name)}</option>`).join(''));
  for (let y = Number(today.slice(0, 4)); y >= 2003; y--) $('year').insertAdjacentHTML('beforeend', `<option>${y}</option>`);
  $('form').addEventListener('submit', (e) => { e.preventDefault(); search().catch(fail); });
  for (const id of ['country', 'year']) $(id).addEventListener('change', () => search().catch(fail));
  $('more').addEventListener('click', () => search(true).catch(fail));
  search().catch(fail);
}

const view = { board: 'records', type: 'single', view: 'leaderboard', metric: 'time' };
let built, people, comp, compRows;
let improved; // null until asked for, then 'loading', an error message or the result

const colored = (score) => `<span style="color:${kinchColor(score)}">${score.toFixed(2)}</span>`;
const MEDALS = { 1: 'rank-gold', 2: 'rank-silver', 3: 'rank-bronze' };
const who = (id) => {
  const p = people.get(id);
  const flag = p.countryIso2 ? flagEmoji(p.countryIso2) : '';
  if (id.startsWith('new:')) return `${flag} ${esc(p.name)}`;
  return `${flag} <a class="name-link" href="https://www.worldcubeassociation.org/persons/${esc(id)}" target="_blank" rel="noopener">${esc(p.name)}</a>`;
};

function cell(v) {
  if (v == null) return '—';
  if (view.board === 'kinch') return `${colored(v.score)}<span class="kinch-source">${v.source ? v.source[0] : ''}</span>`;
  const cls = v.hasResult ? MEDALS[v.rank] : 'rank-none';
  return cls ? `<span class="${cls}">${v.rank}</span>` : v.rank;
}

async function loadImproved() {
  improved = 'loading';
  try {
    improved = await mostImproved(comp, compRows, (text) => {
      if (view.board === 'improved') $('board').innerHTML = `<p class="empty-note">${esc(text)}</p>`;
    });
  } catch (e) {
    console.error(e);
    improved = `Could not load (${e.message}). Open this tab again to retry.`;
  }
  if (view.board === 'improved') draw();
}

function draw() {
  const improving = view.board === 'improved';
  const tabled = view.board === 'sor' || view.board === 'kinch';
  $('metric-toggle').style.display = improving ? '' : 'none';
  $('type-toggle').style.display = view.board === 'sor' || view.board === 'rankings' || (improving && view.metric !== 'kinch') ? '' : 'none';
  $('view-toggle').style.display = tabled ? '' : 'none';
  if (improving) {
    if (!improved || (typeof improved === 'string' && improved !== 'loading')) loadImproved();
    if (typeof improved === 'object') $('board').innerHTML = drawImproved(improved, view.metric, view.type, esc);
    return;
  }
  if (EXTRAS[view.board]) {
    $('board').innerHTML = EXTRAS[view.board](built, who, view.board === 'h2h' ? people : view.board === 'results' ? compRows : view.type);
    return;
  }
  // The same two layouts as a list's All-Rounding tab.
  const kinch = view.board === 'kinch';
  const rows = kinch ? built.kinch.overall : built.sumOfRanks[view.type];
  const events = view.view === 'detailed' && rows.length ? built.events.filter((e) => e.id in rows[0].components) : [];
  const head = events.map((e) => `<th>${eventIcon(e.id, e.name)}</th>`).join('');
  const body = rows.map((row, i) => `<tr class="${i < 3 ? `rank-${i + 1}` : ''}"><td class="rank-cell">${i + 1}</td><td class="name-cell">${who(row.wcaId)}</td>${events.map((e) => `<td>${cell(row.components[e.id])}</td>`).join('')}<td><strong>${kinch ? colored(row.score) : row.total}</strong></td></tr>`).join('');
  $('board').innerHTML = rows.length
    ? `<table><thead><tr><th>#</th><th class="name-header">Name</th>${head}<th>${kinch ? 'Kinch' : 'Total'}</th></tr></thead><tbody>${body}</tbody></table>`
    : '<p class="empty-note">No results yet.</p>';
}

bindExtras($('board'), draw);
for (const [id, key] of [['metric-toggle', 'metric'], ['type-toggle', 'type'], ['view-toggle', 'view']]) {
  const buttons = $(id).querySelectorAll('button');
  buttons.forEach((b) => b.addEventListener('click', () => {
    view[key] = b.dataset[key];
    buttons.forEach((x) => x.classList.toggle('active', x === b));
    draw();
  }));
}

// The side menu picks a section; sections with more than one board get subtabs.
const SECTIONS = {
  records: [['records', 'Records']],
  rankings: [['rankings', 'Rankings']],
  results: [['results', 'Results']],
  allround: [['sor', 'Sum of Ranks'], ['kinch', 'Kinch Rank']],
  misc: [['improved', 'Most Improved'], ['medals', 'Top 3s'], ['h2h', 'Head-to-Head']],
};
function subtabs(section) {
  const list = SECTIONS[section];
  $('board-tabs').style.display = list.length > 1 ? '' : 'none';
  $('board-tabs').innerHTML = list.map(([id, label], i) => `<button type="button" class="subtab-btn${i ? '' : ' active'}" data-board="${id}">${label}</button>`).join('');
  view.board = list[0][0];
}
$('board-tabs').addEventListener('click', (e) => {
  if (!e.target.dataset.board) return;
  view.board = e.target.dataset.board;
  $('board-tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === e.target));
  draw();
});

const menu = (open) => {
  document.body.classList.toggle('menu-open', open);
  $('menu-toggle').setAttribute('aria-expanded', open);
};
$('menu-toggle').addEventListener('click', () => menu(!document.body.classList.contains('menu-open')));
$('menu-backdrop').addEventListener('click', () => menu(false));

// The section is kept in the address, so a refresh stays where you were.
function go(section) {
  menu(false);
  if (!built) return;
  if (section !== 'home' && !SECTIONS[section]) section = 'home';
  document.querySelectorAll('.menu-item[data-section]').forEach((x) => x.classList.toggle('active', x.dataset.section === section));
  history.replaceState(null, '', `#${section}`);
  $('home').hidden = section !== 'home';
  $('boards').hidden = section === 'home';
  if (section !== 'home') {
    subtabs(section);
    draw();
  }
}
document.querySelectorAll('[data-section]').forEach((item) => item.addEventListener('click', (e) => {
  e.preventDefault();
  go(item.dataset.section);
  window.scrollTo(0, 0);
}));

// Competitors in Kinch order, narrowed by the search box.
function chips() {
  const wanted = $('profile-search').value.trim().toLowerCase();
  $('chips').innerHTML = built.kinch.overall.map((r) => people.get(r.wcaId))
    .filter((p) => p.name.toLowerCase().includes(wanted))
    .map((p) => `<span class="member-chip">${who(p.wcaId)}</span>`)
    .join('');
}
$('profile-search').addEventListener('input', chips);

async function show(id) {
  $('status').textContent = 'Loading results…';
  comp = await json(`${WCA}/${encodeURIComponent(id)}`);
  $('title').textContent = comp.name;

  let rows = (await json(`${WCA}/${encodeURIComponent(id)}/results`)).map((r) => ({
    wcaId: r.wca_id, name: r.name, iso: r.country_iso2, eventId: r.event_id, single: r.best, average: r.average, attempts: r.attempts, round: r.round_type_id, pos: r.pos,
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
  chips();
  go(location.hash.slice(1) || 'home');
}

const fail = (e) => { $('status').textContent = `Could not load (${e.message}). Reload to try again.`; };

const id = new URLSearchParams(location.search).get('id');
if (id) {
  $('form').hidden = true;
  show(id).catch(fail);
} else setupSearch();
