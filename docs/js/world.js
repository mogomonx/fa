// The world page (world.html): rankings, Sum of Ranks and Kinch for the world, a continent or
// a country, and anyone's profile. Everything is read from the small files the build makes
// (scripts/build-world-rankings.py, build-world-totals.js, build-world-profiles.py).
//
// What is on screen is in the address, so Back and shared links work:
//   #<region>/rank/<event>/<single|average>   #<region>/sor/<single|average>
//   #<region>/kinch                           #person/<WCA ID>
//   #<region>/misc   #<region>/misc/<stat>/<event>/<type>/<best|current>
//   #map  #map/<continent>  #map/<continent>/<country>   (the page opens on the map)
import { fetchPage } from './country-pages.js';
import { loadShard, entriesFor } from './person-shards.js';
import { searchKey, matches } from './search-core.js';
import { createMap } from './map.js';
import { STATS, statHtml } from './world-stats.js';
import { isPinned, togglePin } from './pins.js';
import { activeEvents, SINGLE_ONLY_EVENTS } from './rankings-core.js';
import { eventIcon } from './icons.js';
import { formatDate, formatResultLike, flagEmoji, kinchColor, placementSuffix } from './format.js';

const CONTINENTS = {
  africa: 'Africa', asia: 'Asia', europe: 'Europe', 'north-america': 'North America',
  oceania: 'Oceania', 'south-america': 'South America',
};
// The WCA's codes for people representing several countries.
const MULTI = { xa: 'Asia', xe: 'Europe', xf: 'Africa', xm: 'the Americas', xn: 'North America', xo: 'Oceania', xs: 'South America', xw: 'the world' };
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
let view = { region: 'world', view: 'rank', event: '333', type: 'single', stat: null, mode: 'best' };
let shownPages = 1;
let drawing = 0; // a newer draw makes older ones give up

function hashFor(v) {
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
  next.view = ['rank', 'sor', 'kinch', 'misc'].includes(what) ? what : 'rank';
  if (next.view === 'rank') {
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
  $('world-type').hidden = view.view === 'kinch' || (onMisc && !misc?.type) || (misc?.mode && view.event === 'all');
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
    b.disabled = view.view === 'rank' && b.dataset.type === 'average' && SINGLE_ONLY_EVENTS.has(view.event);
  }
  const picker = $('world-events');
  picker.hidden = !(view.view === 'rank' || misc?.event);
  const allButton = misc?.all ? `<button type="button" class="event-btn${view.event === 'all' ? ' active' : ''}" data-event="all">All</button>` : '';
  picker.innerHTML = allButton + index.events.filter((id) => !misc?.skip?.includes(id))
    .map((id) => `<button type="button" class="event-btn${id === view.event ? ' active' : ''}" data-event="${esc(id)}" title="${esc(eventName(id))}" aria-label="${esc(eventName(id))}">${eventIcon(id, eventName(id), { title: false })}</button>`)
    .join('');
  const where = view.region === 'world' ? 'World' : regionName(view.region);
  $('world-title').textContent = `${where} rankings`;
  document.title = `${where} rankings`;
}

async function drawTable() {
  const mine = ++drawing;
  const content = $('world-content');
  const more = $('world-more');
  more.hidden = true;
  if (shownPages === 1) content.innerHTML = '<p class="empty-note">Loading…</p>';
  if (view.view === 'misc') {
    if (view.stat) return drawStat(mine, content);
    content.innerHTML = '';
    return;
  }

  const [folder, path] = view.view === 'rank'
    ? ['rank', `${view.region}/${view.event}-${view.type}`]
    : ['totals', `${view.region}/${view.view === 'sor' ? `sor-${view.type}` : 'kinch'}`];

  // Sum of Ranks and Kinch show every event in the columns, so they use the build's own list.
  if (view.view === 'rank') {
    const counts = index.regions[view.region]?.[view.event];
    if (!counts?.[view.type === 'single' ? 0 : 1]) {
      content.innerHTML = '<p class="empty-note">No results yet.</p>';
      return;
    }
  }

  try {
    const pages = await Promise.all(Array.from({ length: shownPages }, (_, i) => load(folder, `${path}/${i + 1}`)));
    if (mine !== drawing) return;
    const rows = pages.flatMap((p) => p.rows);
    const total = pages[0].total;
    const table = TABLES[view.view];
    content.innerHTML = `
      <p class="board-note">Showing ${rows.length.toLocaleString('en-AU')} of ${total.toLocaleString('en-AU')}.</p>
      <div class="scroll-table"><table>
        <thead><tr>${table.head()}</tr></thead>
        <tbody>${rows.map((r, i) => `<tr>${table.row(r, i)}</tr>`).join('')}</tbody>
      </table></div>`;
    more.hidden = rows.length >= total;
  } catch (err) {
    if (mine !== drawing) return;
    console.error(err);
    content.innerHTML = '<p class="empty-note">Could not load this table. Please try again.</p>';
  }
}

async function drawStat(mine, content) {
  try {
    const tables = await load('stats', `${view.region}/${view.stat}`);
    if (mine !== drawing) return;
    const person = (wcaId, name, iso2) => `${flagEmoji(iso2) || ''} <a class="name-link" href="#person/${esc(wcaId)}">${esc(name)}</a>`;
    content.innerHTML = statHtml(view.stat, tables, view, person, esc);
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
      <td>${esc(e.competitionName)}</td><td>${formatDate(e.date)}</td><td>${esc(e.roundName || e.round)}</td>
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
  $('world-type').addEventListener('click', (e) => e.target.dataset.type && go({ type: e.target.dataset.type }));
  $('world-events').addEventListener('click', (e) => {
    const button = e.target.closest('[data-event]');
    if (!button) return;
    const id = button.dataset.event;
    go({ event: id, type: SINGLE_ONLY_EVENTS.has(id) ? 'single' : view.type });
  });
  $('world-more').addEventListener('click', () => { shownPages++; drawTable(); });
  window.addEventListener('hashchange', draw);
  $('world-search').addEventListener('input', () => {
    clearTimeout(typingTimer);
    typingTimer = setTimeout(search, 150);
  });
  draw();
}

start();
