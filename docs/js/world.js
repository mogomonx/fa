// The world page (world.html): rankings, Sum of Ranks and Kinch for the world, a continent or
// a country, and anyone's profile. Everything is read from the small files the build makes
// (scripts/build-world-rankings.py, build-world-totals.js, build-world-profiles.py).
//
// What is on screen is in the address, so Back and shared links work:
//   #<region>/rank/<event>/<single|average>   #<region>/sor/<single|average>
//   #<region>/kinch                           #person/<WCA ID>
//   #<region>/vs/<countries|continents|states>/<kinch|sor|rank>/<event>/<single|average>
//   #<region>/misc   #<region>/misc/<stat>/<event>/<type>/<best|current>
//   #map  #map/<continent>  #map/<continent>/<country>   (the page opens on the map)
import { fetchPage } from './country-pages.js';
import { loadShard, entriesFor } from './person-shards.js';
import { searchKey, matches } from './search-core.js';
import { createMap } from './map.js';
import { initStates } from './states-page.js';
import { STATS, statHtml } from './world-stats.js';
import { drawTool } from './world-tools.js';
import { fillGroupedList } from './tabs/stats-list.js';
import { eventPlaces, sumOfRanks, kinch } from './region-records.js';
import { myWcaId, findPage } from './find-me.js';
import { isPinned, togglePin } from './pins.js';
import { activeEvents, SINGLE_ONLY_EVENTS } from './rankings-core.js';
import { tidyRound, roundLabelFallback } from './format.js';
import { eventIcon } from './icons.js';
import { formatDate, formatResultLike, flagEmoji, kinchColor, placementSuffix } from './format.js';

const CONTINENTS = {
  africa: 'Africa', asia: 'Asia', europe: 'Europe', 'north-america': 'North America',
  oceania: 'Oceania', 'south-america': 'South America',
};
// The WCA's codes for people representing several countries.
const MULTI = { xa: 'Asia', xe: 'Europe', xf: 'Africa', xm: 'the Americas', xn: 'North America', xo: 'Oceania', xs: 'South America', xw: 'the world' };
// Countries with state rankings, and their states.
const STATES = {
  au: { nsw: 'New South Wales', vic: 'Victoria', qld: 'Queensland', wa: 'Western Australia', sa: 'South Australia', tas: 'Tasmania', act: 'Australian Capital Territory', nt: 'Northern Territory' },
  nz: { ni: 'North Island', si: 'South Island' },
};
// Which things can be compared on a region's page.
const levelsFor = (region) => region === 'world' ? ['countries', 'continents']
  : CONTINENTS[region] ? ['countries'] : STATES[region] ? ['states'] : [];
const EVENT_NAMES = new Map(activeEvents(new Date('2100-01-01')).map((e) => [e.id, e.name]));
const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (v) => (v === null || v === undefined ? '—' : v);
const eventName = (id) => EVENT_NAMES.get(id) || id;

function regionName(code) {
  if (code === 'world') return 'World';
  if (CONTINENTS[code]) return CONTINENTS[code];
  if (MULTI[code]) return `Multiple countries (${MULTI[code]})`;
  try {
    return countryNames.of(code.toUpperCase());
  } catch {
    return code.toUpperCase();
  }
}

const cache = new Map();
function load(folder, file) {
  const key = `${folder}/${file}`;
  if (!cache.has(key)) {
    const request = fetchPage(folder, file);
    request.catch(() => cache.delete(key));
    cache.set(key, request);
  }
  return cache.get(key);
}

let index = null;
let view = { region: 'world', view: 'rank', event: '333', type: 'single', stat: null, mode: 'best', level: 'countries', board: 'kinch' };
let shownPages = 1;
const STAT_PAGE = 100; // rows a Misc table adds per "Show more"
let statShown = STAT_PAGE;
let firstPage = 1; // above 1 after "Find me" jumps down the table
let drawing = 0; // a newer draw makes older ones give up
let me = null; // the signed-in person's WCA ID

function hashFor(v) {
  if (v.view === 'vs') return `#${v.region}/vs/${v.level}/${v.board}/${v.event}/${v.type}`;
  if (v.view === 'kinch') return `#${v.region}/kinch`;
  if (v.view === 'sor') return `#${v.region}/sor/${v.type}`;
  if (v.view === 'misc') return v.stat ? `#${v.region}/misc/${v.stat}/${v.event}/${v.type}/${v.mode}` : `#${v.region}/misc`;
  return `#${v.region}/rank/${v.event}/${v.type}`;
}

const go = (changes) => { location.hash = hashFor({ ...view, ...changes }); };

function readHash() {
  const parts = location.hash.slice(1).split('/');
  if (parts[0] === 'person') return { person: parts[1] };
  const [region, what, a, b] = parts;
  const next = { ...view };
  next.region = index.regions[region] ? region : 'world';
  next.view = ['rank', 'sor', 'kinch', 'misc', 'vs'].includes(what) ? what : 'rank';
  const levels = levelsFor(next.region);
  if (next.view === 'vs' && !levels.length) next.view = 'rank';
  if (next.view === 'vs') {
    const [, , , board, event, type] = parts;
    next.level = levels.includes(a) ? a : levels[0];
    next.board = ['kinch', 'sor', 'rank'].includes(board) ? board : 'kinch';
    if (index.events.includes(event)) next.event = event;
    next.type = type === 'average' && !(next.board === 'rank' && SINGLE_ONLY_EVENTS.has(next.event)) ? 'average' : 'single';
  } else if (next.view === 'rank') {
    if (index.events.includes(a)) next.event = a;
    next.type = b === 'average' && !SINGLE_ONLY_EVENTS.has(next.event) ? 'average' : 'single';
  } else if (next.view === 'sor') {
    next.type = a === 'average' ? 'average' : 'single';
  } else if (next.view === 'misc') {
    const [, , , event, type, mode] = parts;
    next.stat = Object.hasOwn(STATS, a) ? a : null;
    if (next.stat && (index.events.includes(event) || (event === 'all' && STATS[next.stat].all))) next.event = event;
    next.type = type === 'average' && !SINGLE_ONLY_EVENTS.has(next.event) ? 'average' : 'single';
    next.mode = mode === 'current' ? 'current' : 'best';
  }
  const skip = next.view === 'misc' && STATS[next.stat]?.skip;
  if (skip && skip.includes(next.event)) next.event = '333';
  if (next.event === 'all' && !(next.view === 'misc' && STATS[next.stat]?.all)) next.event = '333';
  return next;
}

// ---------- tables ----------

const nameCell = (wcaId, name, iso2) => {
  const flag = flagEmoji(iso2);
  return `<td class="name-cell">${flag ? flag + ' ' : ''}<a class="name-link" href="#person/${esc(wcaId)}">${esc(name)}</a></td>`;
};
const placeCell = (place) => `<td class="rank-cell${['', ' rank-gold', ' rank-silver', ' rank-bronze'][place] || ''}">${place}</td>`;
const eventHeads = () => index.events.map((id) => `<th title="${esc(eventName(id))}">${eventIcon(id, eventName(id))}</th>`).join('');

const TABLES = {
  rank: {
    head: () => '<th>#</th><th class="name-header">Name</th><th>Result</th><th>NR</th><th>CR</th><th>WR</th>',
    row: ([place, wcaId, name, iso2, value, wr, cr, nr]) =>
      `${placeCell(place)}${nameCell(wcaId, name, iso2)}<td class="result-cell">${formatResultLike(value, { id: view.event }, view.type === 'average')}</td>` +
      `<td class="dim">${num(nr)}</td><td class="dim">${num(cr)}</td><td class="dim">${num(wr)}</td>`,
  },
  sor: {
    head: () => `<th>#</th><th class="name-header">Name</th><th>Total</th>${eventHeads()}`,
    row: ([wcaId, name, iso2, total, ranks], i) =>
      `${placeCell(i + 1)}${nameCell(wcaId, name, iso2)}<td class="result-cell">${total}</td>` +
      ranks.map((r) => `<td class="${r < 0 ? 'rank-none' : ''}">${Math.abs(r)}</td>`).join(''),
  },
  kinch: {
    head: () => `<th>#</th><th class="name-header">Name</th><th>Score</th>${eventHeads()}`,
    row: ([wcaId, name, iso2, score, scores], i) =>
      `${placeCell(i + 1)}${nameCell(wcaId, name, iso2)}<td class="result-cell" style="color:${kinchColor(score)}">${score.toFixed(2)}</td>` +
      scores.map((s) => `<td style="color:${kinchColor(s)}">${s.toFixed(2)}</td>`).join(''),
  },
};

function drawControls() {
  $('world-region').value = view.region;
  for (const b of $('world-view').children) b.classList.toggle('active', b.dataset.view === view.view);
  const onMisc = view.view === 'misc';
  const misc = onMisc ? STATS[view.stat] : null;
  const onVs = view.view === 'vs';
  const levels = levelsFor(view.region);
  const vsButton = $('world-view').querySelector('[data-view="vs"]');
  vsButton.hidden = !levels.length;
  vsButton.textContent = levels[0] === 'states' ? (view.region === 'nz' ? 'North vs South' : 'State vs state') : 'Country vs country';
  $('world-vs').hidden = !onVs;
  $('world-level').hidden = levels.length < 2;
  for (const b of $('world-level').children) b.classList.toggle('active', b.dataset.level === view.level);
  for (const b of $('world-board').children) b.classList.toggle('active', b.dataset.board === view.board);
  $('world-type').hidden = view.view === 'kinch' || (onVs && view.board === 'kinch') || (onMisc && !misc?.type) || (misc?.mode && view.event === 'all');
  $('world-stat-list').hidden = !onMisc || !!misc;
  $('world-stat-head').hidden = !misc;
  $('world-mode').hidden = !misc?.mode;
  if (misc) {
    $('world-stat-title').textContent = misc.label;
    $('world-stat-desc').textContent = misc.desc;
    $('world-stat-back').href = `#${view.region}/misc`;
    for (const b of $('world-mode').children) b.classList.toggle('active', b.dataset.mode === view.mode);
  }
  $('world-pin').textContent = isPinned(pinHref()) ? 'Unpin from home' : 'Pin to home';
  for (const b of $('world-type').children) {
    b.classList.toggle('active', b.dataset.type === view.type);
    b.disabled = (view.view === 'rank' || (onVs && view.board === 'rank')) && b.dataset.type === 'average' && SINGLE_ONLY_EVENTS.has(view.event);
  }
  const picker = $('world-events');
  picker.hidden = !(view.view === 'rank' || misc?.event || (onVs && view.board === 'rank'));
  const allButton = misc?.all ? `<button type="button" class="event-btn${view.event === 'all' ? ' active' : ''}" data-event="all">All</button>` : '';
  picker.innerHTML = allButton + index.events.filter((id) => !misc?.skip?.includes(id))
    .map((id) => `<button type="button" class="event-btn${id === view.event ? ' active' : ''}" data-event="${esc(id)}" title="${esc(eventName(id))}" aria-label="${esc(eventName(id))}">${eventIcon(id, eventName(id), { title: false })}</button>`)
    .join('');
  const where = view.region === 'world' ? 'World' : regionName(view.region);
  $('world-title').textContent = `${where} rankings`;
  document.title = `${where} rankings`;
}

// Each compared region with its records. States come from the state pages' own rankings.
async function recordsFor() {
  if (view.level === 'states') {
    const names = STATES[view.region];
    const found = await Promise.all(Object.keys(names).map(async (state) => {
      const slug = `state-${view.region}-${state}`;
      try {
        const { events } = await load(slug, 'rankings');
        const bests = Object.fromEntries(events.map((e) => [e.id, [e.single[0]?.value, e.average[0]?.value]]));
        return { code: state, name: names[state], href: `index.html?list=${slug}`, bests };
      } catch (err) {
        if (err.missing) return null;
        throw err;
      }
    }));
    return found.filter(Boolean);
  }
  const all = await load('rank', 'records');
  const wanted = (code) => view.level === 'continents' ? Boolean(CONTINENTS[code])
    : code !== 'world' && !CONTINENTS[code] && !MULTI[code] && (view.region === 'world' || index.continents?.[code] === view.region);
  return Object.keys(all).filter(wanted).map((code) => ({
    code,
    name: `${code.length === 2 ? flagEmoji(code.toUpperCase()) || '' : ''} ${regionName(code)}`.trim(),
    href: `#${code}/rank/333/single`,
    bests: all[code],
  }));
}

async function drawVersus(mine, content) {
  try {
    const records = await recordsFor();
    if (mine !== drawing) return;
    const by = new Map(records.map((r) => [r.code, r]));
    let home = null; // my country or continent
    if (me && view.level !== 'states') {
      const country = (await loadShard(me).catch(() => null))?.people[me]?.[1]?.toLowerCase();
      home = view.level === 'continents' ? index.continents?.[country] : country;
      if (mine !== drawing) return;
    }
    const nameTd = (code) => `<td class="name-cell"><a class="name-link" ${code === home ? 'data-mine ' : ''}href="${esc(by.get(code).href)}">${esc(by.get(code).name)}</a></td>`;
    const heads = (ids) => ids.map((id) => `<th title="${esc(eventName(id))}">${eventIcon(id, eventName(id))}</th>`).join('');
    const i = view.type === 'average' ? 1 : 0;
    let head;
    let rows;
    if (view.board === 'rank') {
      head = '<th>#</th><th class="name-header">Region</th><th>Record</th>';
      rows = eventPlaces(records, view.event, i).have.map((r) =>
        `${placeCell(r.place)}${nameTd(r.code)}<td class="result-cell">${formatResultLike(r.value, { id: view.event }, i === 1)}</td>`);
    } else if (view.board === 'sor') {
      const table = sumOfRanks(records, index.events, i);
      head = `<th>#</th><th class="name-header">Region</th><th>Total</th>${heads(table.events)}`;
      rows = table.rows.map((r, n) => `${placeCell(n + 1)}${nameTd(r.code)}<td class="result-cell">${r.total}</td>` +
        r.cells.map((c) => `<td class="${c.none ? 'rank-none' : ''}">${c.place}</td>`).join(''));
    } else {
      const table = kinch(records, index.events);
      head = `<th>#</th><th class="name-header">Region</th><th>Score</th>${heads(table.events)}`;
      rows = table.rows.map((r, n) => `${placeCell(n + 1)}${nameTd(r.code)}<td class="result-cell" style="color:${kinchColor(r.score)}">${r.score.toFixed(2)}</td>` +
        r.scores.map((s) => `<td style="color:${kinchColor(s)}">${s.toFixed(2)}</td>`).join(''));
    }
    content.innerHTML = rows.length
      ? `<p class="board-note">Only each region's records count.</p>
        <div class="scroll-table"><table><thead><tr>${head}</tr></thead><tbody>${rows.map((r) => `<tr>${r}</tr>`).join('')}</tbody></table></div>`
      : '<p class="empty-note">No results yet.</p>';
    markMe(false);
  } catch (err) {
    if (mine !== drawing) return;
    console.error(err);
    content.innerHTML = '<p class="empty-note">Could not load this table. Please try again.</p>';
  }
}

const tableFiles = () => view.view === 'rank'
  ? ['rank', `${view.region}/${view.event}-${view.type}`]
  : ['totals', `${view.region}/${view.view === 'sor' ? `sor-${view.type}` : 'kinch'}`];

// Highlights my row (or my country's, when comparing) and, if asked, scrolls to it.
function markMe(scroll) {
  if (!me) return false;
  const link = $('world-content').querySelector(`a.name-link[href="#person/${me}"], a.name-link[data-mine]`);
  const row = link?.closest('tr');
  if (!row) return false;
  row.style.outline = '2px solid var(--accent)';
  row.style.outlineOffset = '-2px';
  if (scroll && row.hidden) {
    statShown = Math.ceil((row.sectionRowIndex + 1) / STAT_PAGE) * STAT_PAGE;
    pageStat();
  }
  if (scroll) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  return true;
}

async function findMe() {
  const note = $('find-note');
  note.textContent = '';
  if (markMe(true)) return;
  if (!['rank', 'sor', 'kinch'].includes(view.view)) {
    note.textContent = 'You are not in this table.';
    return;
  }
  const mine = drawing;
  note.textContent = 'Looking…';
  try {
    const [folder, path] = tableFiles();
    const page = await findPage({ wcaId: me, view, index, continents: new Set(Object.keys(CONTINENTS)), load, folder, path });
    if (mine !== drawing) return;
    note.textContent = page ? '' : 'You are not in this table.';
    if (!page) return;
    firstPage = page;
    shownPages = 1;
    await drawTable();
    markMe(true);
  } catch (err) {
    console.error(err);
    note.textContent = 'Could not look that up.';
  }
}

async function drawTable() {
  const mine = ++drawing;
  const content = $('world-content');
  const more = $('world-more');
  more.hidden = true;
  $('find-note').textContent = '';
  if (shownPages === 1) content.innerHTML = '<p class="empty-note">Loading…</p>';
  if (view.view === 'vs') return drawVersus(mine, content);
  if (view.view === 'misc') {
    if (view.stat) return drawStat(mine, content);
    content.innerHTML = '';
    return;
  }

  const [folder, path] = tableFiles();

  // Sum of Ranks and Kinch show every event in the columns, so they use the build's own list.
  if (view.view === 'rank') {
    const counts = index.regions[view.region]?.[view.event];
    if (!counts?.[view.type === 'single' ? 0 : 1]) {
      content.innerHTML = '<p class="empty-note">No results yet.</p>';
      return;
    }
  }

  try {
    const pages = await Promise.all(Array.from({ length: shownPages }, (_, i) => load(folder, `${path}/${firstPage + i}`)));
    if (mine !== drawing) return;
    const rows = pages.flatMap((p) => p.rows);
    const total = pages[0].total;
    const table = TABLES[view.view];
    const above = (firstPage - 1) * index.pageSize;
    content.innerHTML = `
      <p class="board-note">Showing ${(above + 1).toLocaleString('en-AU')} to ${(above + rows.length).toLocaleString('en-AU')} of ${total.toLocaleString('en-AU')}.
        ${above ? '<button type="button" class="csv-btn" data-top>Back to top</button>' : ''}</p>
      <div class="scroll-table"><table>
        <thead><tr>${table.head()}</tr></thead>
        <tbody>${rows.map((r, i) => `<tr>${table.row(r, above + i)}</tr>`).join('')}</tbody>
      </table></div>`;
    more.hidden = above + rows.length >= total;
    markMe(false);
  } catch (err) {
    if (mine !== drawing) return;
    console.error(err);
    content.innerHTML = '<p class="empty-note">Could not load this table. Please try again.</p>';
  }
}

// Misc tables hold up to 1,000 rows; show them a page at a time.
function pageStat() {
  let hidden = 0;
  for (const body of $('world-content').querySelectorAll('tbody')) {
    [...body.rows].forEach((row, n) => { row.hidden = n >= statShown; });
    hidden += Math.max(0, body.rows.length - statShown);
  }
  $('world-more').hidden = !hidden;
}

async function drawStat(mine, content) {
  content.onclick = null;
  if (STATS[view.stat].tool) {
    const box = document.createElement('div');
    content.replaceChildren(box);
    await myWcaId().then((id) => { me = id; });
    if (mine === drawing) await drawTool(view.stat, box, { view: { ...view }, index, load, me, esc, eventName });
    return;
  }
  try {
    const tables = await load('stats', `${view.region}/${STATS[view.stat].file || view.stat}`);
    if (mine !== drawing) return;
    const person = (wcaId, name, iso2) => `${flagEmoji(iso2) || ''} <a class="name-link" href="#person/${esc(wcaId)}">${esc(name)}</a>`;
    content.innerHTML = statHtml(view.stat, tables, view, person, esc);
    pageStat();
    markMe(false);
  } catch (err) {
    if (mine !== drawing) return;
    console.error(err);
    content.innerHTML = '<p class="empty-note">Nothing to show yet.</p>';
  }
}

const pinHref = () => `world.html#${view.region}/rank/333/single`;

// ---------- profile ----------

function recordsHtml(bests) {
  const body = index.events
    .map((id, i) => {
      const b = bests[i];
      if (!b) return '';
      const [single, average, wr, cr, nr, awr, acr, anr] = b;
      const event = { id };
      return `<tr>
        <td class="icon-cell">${eventIcon(id, eventName(id))}</td><td class="event-name-cell">${esc(eventName(id))}</td>
        <td class="dim">${num(nr)}</td><td class="dim">${num(cr)}</td><td class="dim">${num(wr)}</td>
        <td class="result-cell split-l">${single ? formatResultLike(single, event, false) : '—'}</td>
        <td class="result-cell split-r">${SINGLE_ONLY_EVENTS.has(id) ? 'N/A' : average ? formatResultLike(average, event, true) : '—'}</td>
        <td class="dim">${num(awr)}</td><td class="dim">${num(acr)}</td><td class="dim">${num(anr)}</td>
      </tr>`;
    })
    .join('');
  return `<div class="table-wrap"><table class="records-table">
    <thead>
      <tr><th colspan="2"></th><th class="grp" colspan="4">Single</th><th class="grp grp-avg" colspan="4">Average</th></tr>
      <tr><th class="icon-cell"></th><th class="event-name-cell">Event</th><th>NR</th><th>CR</th><th>WR</th><th class="split-l">Result</th>
        <th class="split-r">Result</th><th>WR</th><th>CR</th><th>NR</th></tr>
    </thead>
    <tbody>${body || '<tr><td colspan="10" class="empty-note">No results yet.</td></tr>'}</tbody>
  </table></div>`;
}

function resultsHtml(entries, eventId) {
  const event = { id: eventId };
  const mine = entries
    .filter((e) => e.eventId === eventId)
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.roundRank || 0) - (a.roundRank || 0));
  const solves = (e) => (e.attempts || []).filter((v) => v !== 0).map((v) => formatResultLike(v, event, false)).join(', ');
  return `<div class="scroll-table"><table>
    <thead><tr><th>Competition</th><th>Date</th><th>Round</th><th>Place</th><th>Single</th><th>Average</th><th>Solves</th></tr></thead>
    <tbody>${mine.map((e) => `<tr>
      <td>${esc(e.competitionName)}</td><td>${formatDate(e.date)}</td><td>${esc(tidyRound(e.roundName) || roundLabelFallback(e.round))}</td>
      <td>${e.pos ? e.pos + placementSuffix(e.pos) : '—'}</td>
      <td class="result-cell">${formatResultLike(e.single, event, false)}</td>
      <td class="result-cell">${formatResultLike(e.average, event, true)}</td>
      <td>${solves(e)}</td></tr>`).join('')}</tbody>
  </table></div>`;
}

async function drawProfile(wcaId) {
  const mine = ++drawing;
  const box = $('world-profile');
  box.innerHTML = '<p class="empty-note">Loading profile…</p>';
  try {
    if (!/^[0-9]{4}[A-Z]{4}[0-9]{2}$/.test(wcaId || '')) throw new Error('not a WCA ID');
    const shard = await loadShard(wcaId);
    if (mine !== drawing) return;
    const person = shard.people[wcaId];
    if (!person) throw new Error('not in the files');
    const [name, iso2, bests] = person;
    // The shard has its own event list; put the bests into the page's order.
    const ordered = index.events.map((id) => bests[shard.events.indexOf(id)]);
    const entries = entriesFor(shard, wcaId, name);
    const events = index.events.filter((id) => entries.some((e) => e.eventId === id));
    const flag = flagEmoji(iso2);
    document.title = name;
    $('world-title').textContent = `${flag ? flag + ' ' : ''}${name}`;
    box.innerHTML = `
      <p class="board-note"><a href="${hashFor(view)}">Back to the rankings</a> ·
        <a href="https://www.worldcubeassociation.org/persons/${wcaId}" target="_blank" rel="noopener">${wcaId} on the WCA site</a></p>
      <p class="board-note">Competitions: ${new Set(entries.map((e) => e.competitionId)).size} · Rounds: ${entries.length.toLocaleString('en-AU')}</p>
      ${recordsHtml(ordered)}
      <h2>Results</h2>
      <div class="event-picker" id="profile-events">${events.map((id) => `<button type="button" class="event-btn" data-event="${esc(id)}" title="${esc(eventName(id))}" aria-label="${esc(eventName(id))}">${eventIcon(id, eventName(id), { title: false })}</button>`).join('')}</div>
      <div id="profile-results"></div>`;
    const show = (id) => {
      for (const b of $('profile-events').children) b.classList.toggle('active', b.dataset.event === id);
      $('profile-results').innerHTML = resultsHtml(entries, id);
    };
    $('profile-events').addEventListener('click', (e) => {
      const button = e.target.closest('[data-event]');
      if (button) show(button.dataset.event);
    });
    if (events.length) show(events.includes(view.event) ? view.event : events[0]);
  } catch (err) {
    if (mine !== drawing) return;
    console.error(err);
    box.innerHTML = `<p class="empty-note">Could not load this profile. <a href="${hashFor(view)}">Back to the rankings</a></p>`;
  }
}

// ---------- name search ----------

let searching = 0;
let typingTimer = null;

const clearSearch = () => {
  searching++;
  clearTimeout(typingTimer);
  $('world-search').value = '';
  $('world-search-results').innerHTML = '';
};

async function search() {
  const mine = ++searching;
  const query = $('world-search').value.trim();
  const box = $('world-search-results');
  const note = (text) => { box.innerHTML = `<p class="empty-note">${text}</p>`; };
  const item = ([wcaId, name, iso2]) => {
    const flag = flagEmoji(iso2);
    return `<a class="search-result-item" href="#person/${esc(wcaId)}">${flag ? flag + ' ' : ''}${esc(name)} <span class="dim">${esc(wcaId)}</span></a>`;
  };

  if (/^[0-9]{4}[a-z]{4}[0-9]{2}$/i.test(query)) {
    box.innerHTML = item([query.toUpperCase(), 'Open profile', null]);
    return;
  }
  const wanted = searchKey(query);
  if (!wanted) {
    if (query) note('Type at least two letters.');
    else box.innerHTML = '';
    return;
  }
  try {
    const bucket = await load('search', String(wanted.bucket));
    if (mine !== searching) return;
    const found = matches(bucket[wanted.key] || [], query);
    if (found.length) box.innerHTML = found.map(item).join('');
    else note('No one found.');
  } catch (err) {
    if (mine !== searching) return;
    console.error(err);
    note('Search is not available right now.');
  }
}

// ---------- start ----------

// The map is built the first time it is needed, then only zoomed.
let mapReady = null;
function showMap(continent, country) {
  $('world-title').textContent = 'World rankings';
  document.title = 'World rankings';
  mapReady ||= createMap({ box: $('map-box'), bar: $('map-bar'), index, regionName, open: (region) => go({ region }) });
  mapReady
    .then((map) => {
      if (!$('world-map').hidden) map.show(continent, country);
    })
    .catch((err) => {
      console.error(err);
      mapReady = null;
      $('map-box').innerHTML = '<p class="empty-note">Could not load the map. <a href="#world/rank/333/single">See the rankings</a></p>';
    });
}

function draw() {
  const [first, continent, country] = location.hash.slice(1).split('/');
  const onMap = first === '' || first === 'map';
  $('world-map').hidden = !onMap;
  if (onMap) {
    drawing++;
    clearSearch();
    $('world-tables').hidden = true;
    $('world-profile').hidden = true;
    showMap(continent, country);
    return;
  }
  const next = readHash();
  const profile = 'person' in next;
  clearSearch();
  $('world-tables').hidden = profile;
  $('world-profile').hidden = !profile;
  if (profile) {
    drawProfile(next.person);
    window.scrollTo(0, 0);
    return;
  }
  view = next;
  shownPages = 1;
  firstPage = 1;
  const above = view.region === 'world' ? '' : CONTINENTS[view.region] ? view.region : index.continents?.[view.region];
  $('world-to-map').href = above ? `#map/${above}` : '#map';
  drawControls();
  drawTable();
}

function fillRegions() {
  const codes = Object.keys(index.regions);
  const option = (code) => `<option value="${esc(code)}">${esc(regionName(code))}</option>`;
  const countries = codes
    .filter((c) => c !== 'world' && !CONTINENTS[c])
    .sort((a, b) => regionName(a).localeCompare(regionName(b)));
  $('world-region').innerHTML =
    option('world') +
    `<optgroup label="Continents">${codes.filter((c) => CONTINENTS[c]).sort().map(option).join('')}</optgroup>` +
    `<optgroup label="Countries">${countries.map(option).join('')}</optgroup>`;
}

async function start() {
  try {
    index = await load('rank', 'index');
  } catch (err) {
    console.error(err);
    $('world-content').innerHTML = '<p class="empty-note">Could not load the rankings. Please try again.</p>';
    return;
  }
  $('world-updated').textContent = `From the WCA export, built ${formatDate(index.generatedAt.slice(0, 10))}.`;
  fillRegions();
  $('world-stat-list').innerHTML = Object.entries(STATS)
    .map(([k, s]) => `<button type="button" class="subtab-btn stat-row" data-stat="${k}"><strong>${esc(s.label)}</strong><span>${esc(s.desc)}</span></button>`)
    .join('');
  fillGroupedList($('world-stat-list'), [...$('world-stat-list').children], (r) => r.dataset.stat);
  $('world-stat-list').addEventListener('click', (e) => {
    const row = e.target.closest('[data-stat]');
    if (row) go({ stat: row.dataset.stat });
  });
  $('stat-random').addEventListener('click', () => {
    const others = Object.keys(STATS).filter((k) => k !== view.stat);
    go({ stat: others[Math.floor(Math.random() * others.length)] });
  });
  $('world-mode').addEventListener('click', (e) => e.target.dataset.mode && go({ mode: e.target.dataset.mode }));
  $('world-pin').addEventListener('click', () => {
    togglePin(pinHref(), `${regionName(view.region)} rankings`);
    drawControls();
  });
  $('world-region').addEventListener('change', (e) => go({ region: e.target.value }));
  $('world-view').addEventListener('click', (e) => e.target.dataset.view && go({ view: e.target.dataset.view, stat: null }));
  $('world-level').addEventListener('click', (e) => e.target.dataset.level && go({ level: e.target.dataset.level }));
  $('world-board').addEventListener('click', (e) => e.target.dataset.board && go({ board: e.target.dataset.board }));
  $('world-type').addEventListener('click', (e) => e.target.dataset.type && go({ type: e.target.dataset.type }));
  $('world-events').addEventListener('click', (e) => {
    const button = e.target.closest('[data-event]');
    if (!button) return;
    const id = button.dataset.event;
    go({ event: id, type: SINGLE_ONLY_EVENTS.has(id) ? 'single' : view.type });
  });
  $('world-find').addEventListener('click', findMe);
  $('world-content').addEventListener('click', (e) => {
    if (!e.target.closest('[data-top]')) return;
    firstPage = 1;
    shownPages = 1;
    drawTable();
  });
  myWcaId().then((id) => {
    if (!id) return;
    me = id;
    $('world-find').hidden = false;
    $('world-me').hidden = false;
    $('world-me').href = `#person/${id}`;
    if (!$('world-tables').hidden) drawTable();
  });
  $('world-more').addEventListener('click', () => {
    if (view.view === 'misc') {
      statShown += STAT_PAGE;
      pageStat();
      return;
    } shownPages++; drawTable(); });
  window.addEventListener('hashchange', () => { statShown = STAT_PAGE; });
  window.addEventListener('hashchange', draw);
  $('world-search').addEventListener('input', () => {
    clearTimeout(typingTimer);
    typingTimer = setTimeout(search, 150);
  });
  draw();
}

start();

// "Your state" box under the map (this used to be on the state rankings page).
initStates();
