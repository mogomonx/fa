// One competition's own Sum of Ranks and Kinch, from official results or, until they are posted, live ones.
import { activeEvents, computeRankings } from './rankings-core.js';
import { competitionEntries } from './live-au.js';
import { flagEmoji, formatDate } from './format.js';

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

function table(title, rows, value, people) {
  const body = rows.map((r) => {
    const p = people.get(r.wcaId);
    // Equal values share a place.
    const place = rows.findIndex((x) => value(x) === value(r)) + 1;
    return `<tr><td>${place}</td><td>${p.countryIso2 ? flagEmoji(p.countryIso2) : ''} ${esc(p.name)}</td><td><b>${value(r)}</b></td></tr>`;
  }).join('');
  return `<div><h3>${title}</h3><table>${body}</table></div>`;
}

async function show(id) {
  $('form').hidden = true;
  $('status').textContent = 'Loading results…';
  const comp = await json(`${WCA}/${encodeURIComponent(id)}`);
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

  const people = new Map();
  for (const r of rows) {
    if (!people.has(r.wcaId)) people.set(r.wcaId, { wcaId: r.wcaId, name: r.name, countryIso2: r.iso, events: {} });
    const p = people.get(r.wcaId);
    const best = (p.events[r.eventId] ||= {});
    for (const type of ['single', 'average']) {
      if (r[type] > 0 && !(best[type] <= r[type])) best[type] = r[type];
    }
  }
  const held = new Set(rows.map((r) => r.eventId));
  const built = computeRankings([...people.values()], activeEvents().filter((e) => held.has(e.id)));

  $('status').textContent = `${people.size} competitors, ${held.size} events. ${note}`;
  $('boards').innerHTML =
    table('Kinch', built.kinch.overall, (r) => r.score.toFixed(2), people) +
    table('Sum of Ranks (single)', built.sumOfRanks.single, (r) => r.total, people) +
    table('Sum of Ranks (average)', built.sumOfRanks.average, (r) => r.total, people);
}

const fail = (e) => { $('status').textContent = `Could not load (${e.message}). Reload to try again.`; };
$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  search(`q=${encodeURIComponent($('q').value.trim())}`).catch(fail);
});

const id = new URLSearchParams(location.search).get('id');
if (id) show(id).catch(fail);
else search(`country_iso2=AU&sort=-start_date&start=2026-11-01&end=${new Date(Date.now() + 86400000).toISOString().slice(0, 10)}`).catch(fail);
