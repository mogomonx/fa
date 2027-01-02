// Temporary FTO first-weekend page. Delete fto.html, this file and the home.html card afterwards.
// Reads public data straight from the browser: the WCA website (new live system) and WCA Live (old).
import { flagEmoji } from './format.js';

const WCA = 'https://www.worldcubeassociation.org/api';
const OLD = 'https://live.worldcubeassociation.org/api';
const CUBING = 'https://cubing-relay-worker.fawcastats.workers.dev/competitions'; // our relay to cubing.com
// Competitions in China are run on cubing.com; the WCA lists that page as their website.
const cubingSlug = (c) => /^https?:\/\/(?:www\.)?cubing\.com\/competition\/([A-Za-z0-9_-]+)/.exec(c.website || '')?.[1];
const DAYS = ['2027-01-02', '2027-01-03'];
const POLL_MS = 90000;
const HOUR = 3600000;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const country = (c) => { try { return c && !c.startsWith('X') ? regions.of(c) : ''; } catch { return ''; } };
const clock = (ms) => new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const time = (v) => {
  if (v === -1) return 'DNF';
  if (v === -2) return 'DNS';
  if (!(v > 0)) return '';
  const m = Math.floor(v / 6000);
  const s = ((v % 6000) / 100).toFixed(2);
  return m ? `${m}:${s.padStart(5, '0')}` : s;
};

let comps = [];
let oldIds = null;
const open = new Set();
let shownRows = 20;
const continentOf = new Map(); // iso2 -> continent name
const flag = (iso) => (iso && !iso.startsWith('X') ? `${flagEmoji(iso)} ` : '');
// The filter's value is "", a continent name or a two-letter country code.
const inFilter = (iso) => { const f = $('region').value; return !f || (f.length === 2 ? iso === f : continentOf.get(iso) === f); };

// Gender comes from public WCA data: a lookup by WCA ID, or the competition's list for first-timers.
const genders = new Map(); // WCA ID, or "competition|name", -> "m", "f" or "o"
const genderLists = new Set(); // competitions whose list has been read
const isId = (key) => /^\d{4}[A-Z]{4}\d{2}$/.test(key);
const genderOf = (c, x) => genders.get(x.key) || genders.get(`${c.id}|${x.name}`);
try { for (const [k, v] of JSON.parse(localStorage.getItem('fto-genders')) || []) genders.set(k, v); } catch {}

async function loadGenders() {
  const ids = new Set();
  const lists = new Set();
  for (const c of comps) for (const r of c.rounds) for (const x of r.rows || []) {
    if (genderOf(c, x)) continue;
    if (isId(x.key)) ids.add(x.key);
    else if (!genderLists.has(c.id)) lists.add(c.id);
  }
  const wanted = [...ids];
  const batches = Array.from({ length: Math.ceil(wanted.length / 100) }, (_, i) => wanted.slice(i * 100, i * 100 + 100));
  await pool(batches, 2, async (batch) => {
    try {
      for (const { person } of await json(`${WCA}/v0/persons?wca_ids=${batch.join(',')}&per_page=100`)) genders.set(person.wca_id, person.gender);
    } catch {}
  });
  await pool([...lists], 2, async (id) => {
    try {
      const w = await json(`${WCA}/v0/competitions/${id}/wcif/public`);
      for (const p of w.persons || []) if (p.gender) genders.set(p.wcaId || `${id}|${p.name}`, p.gender);
      genderLists.add(id);
    } catch {}
  });
  try { localStorage.setItem('fto-genders', JSON.stringify([...genders].filter(([k]) => isId(k)))); } catch {}
}

// Best result of the weekend for the world, each continent and each country: open, female and other.
const PREFIX = { all: '', f: 'F', o: 'X' };
const CONTINENT_CODE = { Africa: 'AfR', Asia: 'AsR', Europe: 'ER', 'North America': 'NAR', Oceania: 'OcR', 'South America': 'SAR' };
let records = new Map(); // "group|single or average|area" -> { value, x, comp }

function findRecords() {
  records = new Map();
  for (const c of comps) for (const r of c.rounds) for (const x of r.rows || []) {
    const gender = genderOf(c, x);
    for (const group of gender === 'f' || gender === 'o' ? ['all', gender] : ['all']) {
      for (const field of ['best', 'average']) {
        if (!(x[field] > 0)) continue;
        for (const area of ['World', continentOf.get(x.iso), x.iso]) {
          const key = `${group}|${field}|${area}`;
          if (area && !(records.get(key)?.value < x[field])) records.set(key, { value: x[field], x, comp: c.name });
        }
      }
    }
  }
}

const code = (group, area) => PREFIX[group] + (area === 'World' ? 'WR' : CONTINENT_CODE[area] || 'NR');

// The widest female (F…) or other (X…) record this result holds, as a small label.
function recordTag(c, x, field) {
  const group = genderOf(c, x);
  if ((group !== 'f' && group !== 'o') || !(x[field] > 0)) return '';
  const area = ['World', continentOf.get(x.iso), x.iso].find((a) => a && records.get(`${group}|${field}|${a}`)?.value === x[field]);
  return area ? ` <small class="live">${code(group, area)}</small>` : '';
}

// A log of every standing record: world ones first, then continental, then national, each fastest first.
function recordsHtml() {
  const found = new Map(); // one line per result and type, with every record it holds
  for (const [key, rec] of records) {
    const [group, field, area] = key.split('|');
    const level = area === 'World' ? 0 : area.length === 2 ? 2 : 1;
    const id = `${rec.x.key}|${field}`;
    if (!found.has(id)) found.set(id, { ...rec, field, tags: {} });
    const tags = found.get(id).tags;
    if (!tags[group] || level < tags[group].level) tags[group] = { level, code: code(group, area) };
  }
  const lines = [...found.values()].map((l) => ({ ...l, level: Math.min(...Object.values(l.tags).map((t) => t.level)) }));
  const table = (title, level) => {
    const body = lines.filter((l) => l.level === level).sort((a, b) => a.value - b.value).map((l) => {
      const tags = ['all', 'f', 'o'].map((g) => l.tags[g]?.code).filter(Boolean).join(' · ');
      return `<tr><td class="live">${tags}</td><td><b>${time(l.value)}</b><br><small>${l.field === 'best' ? 'single' : 'average'}</small></td><td>${flag(l.x.iso)}${esc(l.x.name)}<br><small>${esc(l.comp)}</small></td></tr>`;
    }).join('');
    return body ? `<h3>${title}</h3><table>${body}</table>` : '';
  };
  return table('World', 0) + table('Continental', 1) + table('National', 2) || '<small>No results yet.</small>';
}

// "Find me": one person's places and rounds. The search is remembered in this browser.
function mineHtml() {
  const q = $('me').value.trim().toLowerCase();
  if (q.length < 3) return '<small>Type your name or WCA ID.</small>';
  const people = new Map();
  for (const c of comps) for (const r of c.rounds) for (const x of r.rows || []) {
    if (!people.has(x.key)) people.set(x.key, { key: x.key, name: x.name, iso: x.iso, rounds: [] });
    people.get(x.key).rounds.push({ c, r, x });
  }
  const matches = [...people.values()].filter((p) => p.key.toLowerCase() === q || p.name.toLowerCase().includes(q));
  if (!matches.length) return '<small>No results found yet.</small>';
  if (matches.length > 1) return `<p>${matches.slice(0, 20).map((p) => `<button type="button" data-me="${esc(isId(p.key) ? p.key : p.name)}">${flag(p.iso)}${esc(p.name)}</button>`).join(' ')}</p>`;
  const me = matches[0];
  const bestOf = (p, field) => Math.min(...p.rounds.map(({ x }) => (x[field] > 0 ? x[field] : Infinity)));
  const places = ['best', 'average'].map((field) => {
    const mine = bestOf(me, field);
    if (mine === Infinity) return '';
    const place = (test) => 1 + [...people.values()].filter((p) => test(p) && bestOf(p, field) < mine).length;
    const parts = [`#${place(() => true)} world`];
    const continent = continentOf.get(me.iso);
    if (continent) parts.push(`#${place((p) => continentOf.get(p.iso) === continent)} ${esc(continent)}`);
    if (country(me.iso)) parts.push(`#${place((p) => p.iso === me.iso)} ${esc(country(me.iso))}`);
    return `<p><b>${field === 'best' ? 'Single' : 'Average'} ${time(mine)}</b><br>${parts.join(' · ')}</p>`;
  }).join('');
  const rounds = me.rounds.map(({ c, r, x }) => `<tr><td>${esc(c.name)}<br><small>Round ${r.n}${x.pos ? `, placed ${x.pos}` : ''} · ${x.solves.map(time).join(' · ')}</small></td><td>${time(x.best)}${recordTag(c, x, 'best')}</td><td><b>${time(x.average)}</b>${recordTag(c, x, 'average')}</td></tr>`).join('');
  return `<h3>${flag(me.iso)}${esc(me.name)}</h3>${places}<table>${rounds}</table>`;
}

async function loadContinents() {
  try {
    for (const c of await json(`${WCA}/v0/countries`)) {
      const name = (c.continent_id || c.continentId || '').replace(/^_/, '').replace('Multiple Continents', '');
      if (name) continentOf.set(c.iso2, name);
    }
  } catch { /* the country filter still works */ }
}

function fillRegions() {
  const isos = new Set(comps.flatMap((c) => [c.country_iso2, ...c.rounds.flatMap((r) => (r.rows || []).map((x) => x.iso))]).filter((i) => country(i)));
  const option = (value, label) => `<option value="${esc(value)}">${esc(label)}</option>`;
  const continents = [...new Set([...isos].map((i) => continentOf.get(i)).filter(Boolean))].sort();
  const html = option('', 'Everywhere')
    + (continents.length ? `<optgroup label="Continents">${continents.map((c) => option(c, c)).join('')}</optgroup>` : '')
    + `<optgroup label="Countries">${[...isos].sort((a, b) => country(a).localeCompare(country(b))).map((i) => option(i, `${flag(i)}${country(i)}`)).join('')}</optgroup>`;
  const select = $('region');
  if (select.dataset.html === html) return; // leave an open list alone
  const value = select.value;
  select.innerHTML = html;
  select.value = value;
  select.dataset.html = html;
}

async function json(url, options) {
  // A busy server can refuse in a way the browser only reports as a network error, so both are retried.
  for (let i = 0; ; i++) {
    let res = null;
    try { res = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) }); } catch (e) { if (i >= 2) throw e; }
    if (res?.ok) return res.json();
    if (res && ((res.status !== 429 && res.status < 500) || i >= 2)) throw new Error(`HTTP ${res.status}`);
    await sleep(1500 * (i + 1));
  }
}
const gql = (query) => json(OLD, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) })
  .then((r) => { if (!r.data) throw new Error('WCA Live query failed'); return r.data; });

async function pool(items, size, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

async function listCompetitions() {
  const all = new Map();
  for (let page = 1; page <= 30; page++) {
    const batch = await json(`${WCA}/v0/competitions?event_ids[]=fto&ongoing_and_future=${DAYS[0]}&end=2027-01-08&per_page=100&page=${page}`);
    const before = all.size;
    batch.forEach((c) => all.set(c.id, c));
    if (!batch.length || all.size === before) break;
  }
  return [...all.values()].filter((c) => c.start_date <= DAYS[1] && !c.cancelled_at);
}

// The FTO rounds in a competition's schedule: [{ n, start, end, day }]
function ftoRounds(schedule) {
  const rounds = new Map();
  for (const venue of schedule.venues || []) {
    const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: venue.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const walk = (a) => {
      const m = /^fto-r(\d+)/.exec(a.activityCode || '');
      if (m) {
        const start = Date.parse(a.startTime);
        const end = Date.parse(a.endTime);
        const old = rounds.get(+m[1]);
        rounds.set(+m[1], { n: +m[1], start: Math.min(start, old?.start ?? start), end: Math.max(end, old?.end ?? end), day: localDay.format(Math.min(start, old?.start ?? start)) });
      }
      (a.childActivities || []).forEach(walk);
    };
    (venue.rooms || []).forEach((room) => (room.activities || []).forEach(walk));
  }
  return [...rounds.values()].sort((a, b) => a.n - b.n);
}

async function loadSchedule(c) {
  const key = `fto-schedule-${c.id}`;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved && Date.now() - saved.at < 24 * HOUR) { c.rounds = saved.rounds; return; }
  } catch {}
  try {
    c.rounds = ftoRounds(await json(`${WCA}/v0/competitions/${c.id}/schedule`));
    try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), rounds: c.rounds })); } catch {}
  } catch (e) {
    c.rounds = [];
    c.unknown = true;
  }
}

async function newResults(c, r) {
  const data = await json(`${WCA}/v1/competitions/${c.id}/live/rounds/fto-r${r.n}`);
  const people = new Map((data.competitors || []).map((p) => [p.id, p]));
  const rows = (data.results || []).map((x) => {
    const at = Date.parse(x.last_attempt_entered_at || x.entered_at) || r.start;
    const p = people.get(x.registration_id) || {};
    return { at, key: p.wca_id || `${c.id}:${p.id}`, name: p.name || '?', iso: p.country_iso2, best: x.best, average: x.average, pos: x.global_pos, solves: [...(x.attempts || [])].sort((a, b) => a.attempt_number - b.attempt_number).map((a) => a.value) };
  });
  r.complete = rows.length > 0 && data.completed_competitors >= rows.length;
  return rows;
}

async function cubingResults(c, r) {
  const data = await json(`${CUBING}/${cubingSlug(c)}/live/results/fto/${r.n}`);
  r.complete = data.round?.status === 'finished';
  return (data.results || []).map((x) => {
    const p = x.competitor || {};
    return { at: Date.parse(x.enteredAt) || r.start, key: p.wcaId || `${c.id}:${x.registrationId}`, name: p.name || p.localName || '?', iso: p.regionIso2, best: x.best, average: x.average, pos: x.position, solves: x.attempts || [] };
  });
}

async function oldResults(c, r) {
  if (!oldIds) {
    const d = await gql('{ competitions(from:"2026-12-28", limit:600) { id wcaId } }');
    oldIds = new Map(d.competitions.map((x) => [x.wcaId, x.id]));
  }
  if (!oldIds.has(c.id)) return [];
  if (!r.oldId) {
    const d = await gql(`{ competition(id:"${oldIds.get(c.id)}") { competitionEvents { event { id } rounds { id number } } } }`);
    r.oldId = d.competition.competitionEvents.find((e) => e.event.id === 'fto')?.rounds.find((x) => x.number === r.n)?.id;
    if (!r.oldId) return [];
  }
  const d = await gql(`{ round(id:"${r.oldId}") { results { enteredAt ranking best average attempts { result } person { wcaId name country { iso2 } } } } }`);
  return d.round.results.map((x) => ({ at: Date.parse(x.enteredAt) || r.start, key: x.person.wcaId || `${c.id}:${x.person.name}`, name: x.person.name, iso: x.person.country?.iso2, best: x.best, average: x.average, pos: x.ranking, solves: x.attempts.map((a) => a.result) }));
}

// Rounds that have started (15 minutes' grace) and may still change. A finished round is read once more, then left alone.
const due = () => comps.flatMap((c) => (c.scoretaking_software === 'external' && !cubingSlug(c) ? [] : c.rounds.filter((r) => !r.done && Date.now() > r.start - HOUR / 4).map((r) => [c, r])));

async function poll() {
  const list = due();
  const failed = [];
  await pool(list, 4, async ([c, r]) => {
    try {
      r.rows = (await (cubingSlug(c) ? cubingResults(c, r) : c.scoretaking_software === 'internal' ? newResults(c, r) : oldResults(c, r))).filter((x) => x.solves.length);
      r.done = (r.complete && Date.now() > r.end + HOUR / 2) || Date.now() > r.end + 4 * HOUR;
    } catch (e) { failed.push(`${c.name}, round ${r.n}: ${e.message}`); }
    renderSoon();
  });
  render();
  await loadGenders();
  render();
  try { localStorage.setItem('fto-snapshot', JSON.stringify(snapshot())); } catch {}
  if (!list.length) return;
  const updated = `Results updated ${new Date().toLocaleTimeString()}`;
  const wasOpen = $('status').querySelector('details')?.open; // stays open across refreshes
  $('status').innerHTML = failed.length
    ? `<details${wasOpen ? ' open' : ''}><summary>${updated} · ${failed.length} round(s) could not be read</summary>${failed.map(esc).join('<br>')}</details>`
    : updated;
}

// Drawing is heavy, so while results stream in it happens at most once a second.
let drawing = 0;
const renderSoon = () => { drawing ||= setTimeout(() => { drawing = 0; render(); }, 1000); };

const KEPT = ['id', 'name', 'city', 'country_iso2', 'start_date', 'scoretaking_software', 'website', 'rounds'];
const snapshot = () => ({
  at: Date.now(),
  comps: comps.filter((c) => c.rounds.length).map((c) => Object.fromEntries(KEPT.map((k) => [k, c[k]]))),
  genders: [...genders],
});

// Start times and results already read: from this browser, or else the optional docs/fto-data.json.
async function savedData() {
  const own = (() => { try { return JSON.parse(localStorage.getItem('fto-snapshot')); } catch { return null; } })();
  let shared = null;
  try { const res = await fetch('fto-data.json', { cache: 'no-cache' }); if (res.ok) shared = await res.json(); } catch {}
  return (own?.at || 0) > (shared?.at || 0) ? own : shared;
}

const byResult = (field) => (a, b) => a[field] - b[field];

// Each person's highest place so far, replaying results in the order they were entered. Only an
// improvement can raise someone's place, so it is enough to look at the moment of each one.
function peakPlaces(results, field) {
  const values = [];
  const current = new Map();
  const peak = new Map();
  const below = (v) => { let lo = 0; let hi = values.length; while (lo < hi) { const m = (lo + hi) >> 1; if (values[m] < v) lo = m + 1; else hi = m; } return lo; };
  for (const x of [...results].sort((a, b) => a.at - b.at)) {
    const old = current.get(x.key);
    const v = x[field];
    if (old <= v) continue;
    if (old !== undefined) values.splice(below(old), 1);
    const i = below(v);
    values.splice(i, 0, v);
    current.set(x.key, v);
    peak.set(x.key, Math.min(peak.get(x.key) ?? Infinity, i + 1));
  }
  return peak;
}

function board(title, field) {
  const best = new Map();
  const counted = [];
  for (const c of comps) for (const r of c.rounds) for (const x of r.rows || []) {
    if (!(x[field] > 0 && inFilter(x.iso))) continue;
    if ($('gender').value && genderOf(c, x) !== $('gender').value) continue;
    counted.push(x);
    if (!(best.get(x.key)?.[field] <= x[field])) best.set(x.key, { ...x, comp: c.name, at_comp: c });
  }
  const all = [...best.values()].sort(byResult(field));
  const top = all.slice(0, shownRows);
  const peaks = peakPlaces(counted, field);
  const peakNote = (x) => (peaks.get(x.key) < all.findIndex((y) => y[field] === x[field]) + 1 ? `<br><small>best #${peaks.get(x.key)}</small>` : '');
  const body = top.map((x, i) => `<tr><td>${i + 1}${recordTag(x.at_comp, x, field)}</td><td>${flag(x.iso)}${esc(x.name)}<br><small>${esc(x.comp)}</small></td><td><b>${time(x[field])}</b>${peakNote(x)}</td></tr>`).join('');
  return `<div><h3>${title}</h3>${top.length ? `<table>${body}</table>` : '<small>No results yet.</small>'}${all.length > top.length ? `<p><button type="button" class="more">Show more (${all.length - top.length} left)</button></p>` : ''}</div>`;
}

// Who is registered for FTO, read only when a competition is opened.
async function loadEntrants(c) {
  if (c.entrants !== undefined) return;
  c.entrants = null;
  try {
    const w = await json(`${WCA}/v0/competitions/${c.id}/wcif/public`);
    c.entrants = (w.persons || [])
      .filter((p) => p.registration?.status === 'accepted' && p.registration.eventIds?.includes('fto'))
      .map((p) => ({ name: p.name, iso: p.countryIso2 }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    c.entrants = false;
  }
  render();
}

function entrantsHtml(c) {
  const list = c.entrants;
  if (list === undefined || list === null) return '<p><small>Loading competitors…</small></p>';
  if (list === false) return '<p><small>Could not load the competitors. Refresh to try again.</small></p>';
  if (!list.length) return '<p><small>The WCA website has no FTO registrations for this competition.</small></p>';
  return `<h4>Registered for FTO (${list.length})</h4><p>${list.map((p) => `${flag(p.iso)}${esc(p.name)}`).join(' · ')}</p>`;
}

function roundHtml(c, r) {
  const rows = [...(r.rows || [])].sort((a, b) => (a.pos || 1e9) - (b.pos || 1e9));
  const body = rows.map((x) => `<tr><td>${x.pos || ''}</td><td>${flag(x.iso)}${esc(x.name)}<br><small>${x.solves.map(time).join(' · ')}</small></td><td>${time(x.best)}${recordTag(c, x, 'best')}</td><td><b>${time(x.average)}</b>${recordTag(c, x, 'average')}</td></tr>`).join('');
  return `<h4>Round ${r.n} <small>${r.start ? clock(r.start) : ''}</small></h4>${rows.length ? `<table><tr><td></td><td></td><td><small>Single</small></td><td><small>Average</small></td></tr>${body}</table>` : '<small>No results yet.</small>'}`;
}

// Filled in only for an open competition.
function bodyHtml(c) {
  const cubing = /^https?:\/\/(www\.)?cubing\.com\//.test(c.website || '') ? c.website : null;
  const note = cubing ? `<p><a href="${esc(cubing)}" target="_blank" rel="noopener">Also on cubing.com</a></p>`
    : c.scoretaking_software === 'external' ? '<p><small>This competition does not publish live results here.</small></p>' : '';
  return `${note}${c.rounds.map((r) => roundHtml(c, r)).join('')}${entrantsHtml(c)}<p><a href="https://www.worldcubeassociation.org/competitions/${esc(c.id)}" target="_blank" rel="noopener">Competition page</a> · <a href="comp.html?id=${esc(c.id)}">Sum of Ranks and Kinch</a></p>`;
}

function render() {
  fillRegions();
  findRecords();
  $('records').innerHTML = recordsHtml();
  $('mine').innerHTML = mineHtml();
  $('boards').innerHTML = board('Single', 'best') + board('Average', 'average');
  const q = $('search').value.trim().toLowerCase();
  const now = Date.now();
  const shown = comps.filter((c) => inFilter(c.country_iso2)).filter((c) => !q || [c.name, c.city, country(c.country_iso2), ...(c.entrants || []).map((p) => p.name), ...c.rounds.flatMap((r) => (r.rows || []).map((x) => x.name))].join(' ').toLowerCase().includes(q));
  $('comps').innerHTML = shown.map((c) => {
    const first = c.rounds[0];
    const state = !first ? (c.unknown ? 'loading start time…' : 'time not published')
      : c.rounds.some((r) => now >= r.start && now <= r.end) ? '<span class="live">● Live now</span>'
      : now > c.rounds.at(-1).end ? 'Finished' : `${clock(c.rounds.find((r) => r.start > now).start)}`;
    return `<details data-id="${esc(c.id)}"${open.has(c.id) ? ' open' : ''}><summary>${flag(c.country_iso2)}<b>${esc(c.name)}</b> · ${state}<br><small>${esc([c.city, country(c.country_iso2)].filter(Boolean).join(', '))}</small></summary><div class="body">${open.has(c.id) ? bodyHtml(c) : ''}</div></details>`;
  }).join('') || '<p><small>Nothing matches.</small></p>';
}

let target = null;
function tick() {
  if (!target) return;
  const left = Math.floor((target - Date.now()) / 1000);
  if (left <= 0) { $('count').textContent = 'FTO is live'; return; }
  const d = Math.floor(left / 86400);
  const hms = [Math.floor(left / 3600) % 24, Math.floor(left / 60) % 60, left % 60].map((n) => String(n).padStart(2, '0')).join(':');
  $('count').textContent = d ? `${d}d ${hms}` : hms;
}

$('comps').addEventListener('toggle', (e) => {
  const { id } = e.target.dataset;
  open[e.target.open ? 'add' : 'delete'](id);
  const c = e.target.open && comps.find((x) => x.id === id);
  if (!c) return;
  e.target.querySelector('.body').innerHTML = bodyHtml(c);
  loadEntrants(c);
}, true);
$('search').addEventListener('input', render);
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('[data-tab]').forEach((o) => o.setAttribute('aria-pressed', o === b));
  $('board-tab').hidden = b.dataset.tab !== 'board';
  $('record-tab').hidden = b.dataset.tab !== 'records';
  $('me-tab').hidden = b.dataset.tab !== 'me';
}));
$('me').addEventListener('input', () => {
  try { localStorage.setItem('fto-me', $('me').value); } catch {}
  $('mine').innerHTML = mineHtml();
});
$('mine').addEventListener('click', (e) => {
  const button = e.target.closest('[data-me]');
  if (!button) return;
  $('me').value = button.dataset.me;
  $('me').dispatchEvent(new Event('input'));
});
try { $('me').value = localStorage.getItem('fto-me') || ''; } catch {}
$('gender').addEventListener('change', () => { shownRows = 20; render(); });
$('region').addEventListener('change', () => { shownRows = 20; render(); });
$('boards').addEventListener('click', (e) => {
  if (!e.target.classList.contains('more')) return;
  shownRows += 50;
  render();
});

async function start() {
  setInterval(tick, 1000);
  loadContinents().then(renderSoon);
  const saved = await savedData();
  const known = new Map((saved?.comps || []).map((c) => [c.id, c]));
  for (const [k, v] of saved?.genders || []) genders.set(k, v);
  const prepare = (c) => Object.assign(c, { rounds: known.get(c.id)?.rounds || [], unknown: !known.has(c.id) });
  if (known.size) show([...known.values()].map((c) => prepare({ ...c })));

  let all;
  try {
    all = await listCompetitions();
  } catch (e) {
    if (!known.size) throw e;
    all = [...known.values()];
  }
  all = all.map(prepare);
  show(all);

  // Start times and results load side by side; Australian competitions first.
  const queue = all.filter((c) => c.unknown).sort((a, b) => (b.country_iso2 === 'AU') - (a.country_iso2 === 'AU'));
  const total = queue.length;
  let n = 0;
  let reading = total > 0;
  pool(queue, 4, async (c) => {
    c.unknown = false;
    await loadSchedule(c);
    if (++n % 10 === 0) show(all, `Reading start times… ${n} of ${total}`);
  }).then(() => { reading = false; show(all); });
  for (;;) {
    if (!document.hidden) await poll();
    await sleep(reading ? 3000 : POLL_MS);
  }
}

// Adding ?save to the address gives a button that downloads the snapshot, to upload as docs/fto-data.json.
if (new URLSearchParams(location.search).has('save')) {
  const button = document.createElement('button');
  button.textContent = 'Download snapshot';
  button.onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(snapshot())], { type: 'application/json' }));
    a.download = 'fto-data.json';
    a.click();
  };
  $('status').after(' ', button);
}

function show(all, progress) {
  // Only competitions with FTO on the weekend itself (local dates); unknown schedules stay listed.
  comps = all.filter((c) => c.unknown || !c.rounds.length || c.rounds.some((r) => DAYS.includes(r.day)));
  comps.sort((a, b) => (a.rounds[0]?.start ?? Infinity) - (b.rounds[0]?.start ?? Infinity) || a.name.localeCompare(b.name));
  const firsts = comps.filter((c) => c.rounds.length).sort((a, b) => a.rounds[0].start - b.rounds[0].start);
  target = firsts[0]?.rounds[0].start;
  $('when').textContent = firsts.length
    ? `First round: ${firsts[0].name}, ${new Date(target).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' })} · ${comps.length} competitions`
    : `${comps.length} competitions`;
  if (progress) $('when').textContent = progress;
  $('count').textContent = target ? $('count').textContent : '';
  tick();
  render();
}

start().catch((e) => { $('when').textContent = `Could not load the competitions (${e.message}). Refresh to try again.`; $('count').textContent = ''; });
