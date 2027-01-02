import { store, state } from '../store.js';
import { formatDate, daysAgo, flagEmoji, kinchColor, formatResultLike, roundLabelFallback, tidyRound, placementSuffix } from '../format.js';
import { showPanel, populateEventSelect, renderTable, downloadCsv } from '../ui.js';
import { individualColumns } from './events.js';
import { liveMark } from '../live-overlay.js';
import { eventIcon } from '../icons.js';
import { hasStates, findState, statePlaces, mountBestRanks } from '../state-ranks.js';
import { renderNameSettings } from '../name-settings.js';
import { upcomingProfileHtml } from './upcoming.js';
import { PROFILE_DATA, hasData, ensureData } from '../data.js';

const WCA_ID_RE = /^[0-9]{4}[A-Z]{4}[0-9]{2}$/;

let wanted = null; // the latest profile asked for

// Country pages with per-person result files (COUNTRY_PAGES in the workflow).
const PROFILE_COUNTRIES = new Set(['AU']);

function pageCountry() {
  const match = /^country-([a-z]{2})$/i.exec(new URLSearchParams(location.search).get('list') || '');
  return match ? match[1].toUpperCase() : null;
}

export function showProfile(wcaId) {
  // The id usually comes from a data-wcaid attribute in the page, so check its shape first.
  if (!WCA_ID_RE.test(String(wcaId))) return;
  // A country page without result files has no profile to show: open the WCA profile instead.
  const country = store.listKind === 'country' ? pageCountry() : null;
  if (store.listKind === 'country' && !PROFILE_COUNTRIES.has(country)) {
    window.open(`https://www.worldcubeassociation.org/persons/${wcaId}`, '_blank', 'noopener');
    return;
  }
  const activeTab = document.querySelector('.tab-btn.active');
  if (activeTab && activeTab.dataset.tab !== 'profile') {
    state.previousTab = activeTab.dataset.tab;
  }
  wanted = wcaId;
  if (country) {
    showCountryProfile(wcaId, country);
    return;
  }
  if (hasData(PROFILE_DATA)) {
    renderProfile(wcaId);
    showPanel('profile');
    return;
  }
  const container = document.getElementById('profile-content');
  container.innerHTML = '<p class="empty-note">Loading profile…</p>';
  showPanel('profile');
  ensureData(PROFILE_DATA)
    .then(() => {
      if (wanted === wcaId) renderProfile(wcaId);
    })
    .catch((err) => {
      console.error('Could not load the profile data:', err);
      if (wanted === wcaId) container.innerHTML = '<p class="empty-note">Could not load this profile. Go back and try again.</p>';
    });
}

function showCountryProfile(wcaId, country) {
  const container = document.getElementById('profile-content');
  container.innerHTML = '<p class="empty-note">Loading profile…</p>';
  showPanel('profile');
  import('./country-profile.js')
    .then((m) => m.renderCountryProfile(wcaId, country, () => wanted === wcaId))
    .catch((err) => {
      console.error('Could not load the profile data:', err);
      if (wanted !== wcaId) return;
      container.innerHTML = `<p class="empty-note">Could not load this profile. <a href="https://www.worldcubeassociation.org/persons/${wcaId}" target="_blank" rel="noopener">See it on the WCA site</a>.</p>`;
    });
}

// Name links anywhere on the page open that person's profile.
export function setupNameLinkDelegation() {
  document.addEventListener('click', (e) => {
    const link = e.target.closest('.name-link');
    if (link) {
      e.preventDefault();
      showProfile(link.dataset.wcaid);
    }
  });
  document.getElementById('profile-back').addEventListener('click', () => {
    showPanel(state.previousTab || 'home');
  });
}

function esc(text) {
  return String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function compLink(competitionId, name) {
  return `<a href="https://www.worldcubeassociation.org/competitions/${encodeURIComponent(competitionId)}" target="_blank" rel="noopener">${esc(name)}</a>`;
}

function statBox(label, value) {
  return `<div class="profile-stat"><div class="stat-value">${value}</div><div class="stat-label">${label}</div></div>`;
}

function findPosition(list, wcaId) {
  const i = list.findIndex((r) => r.wcaId === wcaId);
  return i === -1 ? null : i + 1;
}

const num = (v) => (v == null ? '—' : v);

// Records table laid out like the WCA profile, symmetric around the results:
const STATE_NAMES = { nsw: 'New South Wales', vic: 'Victoria', qld: 'Queensland', wa: 'Western Australia', sa: 'South Australia', tas: 'Tasmania', act: 'ACT', nt: 'Northern Territory', ni: 'North Island', si: 'South Island' };
// "Queensland rank" on a state page, "Group" on a list.
function rankLabel() {
  const state = store.listKind === 'state' && new URLSearchParams(location.search).get('list')?.split('-')[2];
  return STATE_NAMES[state] ? `${STATE_NAMES[state]} rank` : 'Group';
}

// NR | CR | WR | group rank | SINGLE || AVERAGE | group rank | WR | CR | NR
// A personal profile has no group, so the "group rank" columns are left out.
// state: { code, places } adds an SR column (profiles of people from a country with states).
export function recordsTableHtml(wcaId, personal, liveRanks = null, state = null, changes = null) {
  const rows = store.rankings.events
    .map((event) => {
      const s = (event.single || []).find((r) => r.wcaId === wcaId);
      const a = event.hasAverage ? (event.average || []).find((r) => r.wcaId === wcaId) : null;
      return { event, s, a };
    })
    .filter(({ s, a }) => s || a);

  const body = rows
    .map(({ event, s, a }) => {
      const sr = liveRanks?.get(`${event.id}|single`) || s?.officialRanks || {};
      const ar = liveRanks?.get(`${event.id}|average`) || a?.officialRanks || {};
      const moved = (type, key) => rankMove(changes?.get(`${event.id}|${type}`)?.[key]);
      const sr1 = state ? `<td class="dim">${num(state.places.get(`${event.id}|single`))}${moved('single', 'state')}</td>` : '';
      const sr2 = state ? `<td class="dim">${num(state.places.get(`${event.id}|average`))}${moved('average', 'state')}</td>` : '';
      return `
      <tr>
        <td class="icon-cell">${eventIcon(event.id, event.name)}</td>
        <td class="event-name-cell">${esc(event.name)}</td>
        ${sr1}<td class="dim">${num(sr.country)}${moved('single', 'country')}</td>
        <td class="dim">${num(sr.continent)}${moved('single', 'continent')}</td>
        <td class="dim">${num(sr.world)}${moved('single', 'world')}</td>
        ${personal ? '' : `<td>${s ? `#${s.rank}` : '—'}</td>`}
        <td class="result-cell split-l">${s ? s.display + liveMark(s.live) : '—'}</td>
        <td class="result-cell split-r">${event.hasAverage ? (a ? a.display + liveMark(a.live) : '—') : 'N/A'}</td>
        ${personal ? '' : `<td>${a ? `#${a.rank}` : '—'}</td>`}
        <td class="dim">${num(ar.world)}${moved('average', 'world')}</td>
        <td class="dim">${num(ar.continent)}${moved('average', 'continent')}</td>
        <td class="dim">${num(ar.country)}${moved('average', 'country')}</td>${sr2}
      </tr>`;
    })
    .join('');

  const span = (personal ? 4 : 5) + (state ? 1 : 0);
  const cols = (personal ? 10 : 12) + (state ? 2 : 0);
  const srHead = state ? `<th title="${state.code} state rank">SR</th>` : '';
  return `
    <div class="table-wrap">
      <table class="records-table">
        <thead>
          <tr><th colspan="2"></th><th class="grp" colspan="${span}">Single</th><th class="grp grp-avg" colspan="${span}">Average</th></tr>
          <tr>
            <th class="icon-cell"></th><th class="event-name-cell">Event</th>
            ${srHead}<th>NR</th><th>CR</th><th>WR</th>${personal ? '' : `<th>${rankLabel()}</th>`}<th class="split-l">Result</th>
            <th class="split-r">Result</th>${personal ? '' : `<th>${rankLabel()}</th>`}<th>WR</th><th>CR</th><th>NR</th>${srHead}
          </tr>
        </thead>
        <tbody>${body || `<tr><td colspan="${cols}" class="empty-note">No results yet.</td></tr>`}</tbody>
      </table>
    </div>`;
}

// Places climbed (up) or lost (down) because of this week's live results.
function rankMove(n) {
  if (!n) return '';
  return ` <span class="live-move ${n > 0 ? 'up' : 'down'}" title="Change from live results">${n > 0 ? '▲' : '▼'}${Math.abs(n)}</span>`;
}

// Map("event|type" -> { world, continent, country, state }) of places climbed.
function rankChanges(wcaId, ranks, mine, wcaPlaces) {
  const out = new Map();
  for (const event of store.beforeLive?.events || []) {
    for (const type of ['single', 'average']) {
      const key = `${event.id}|${type}`;
      const old = (event[type] || []).find((r) => r.wcaId === wcaId)?.officialRanks || wcaPlaces?.get(key);
      const now = ranks?.get(key);
      const change = {};
      for (const k of ['world', 'continent', 'country']) if (old?.[k] > 0 && now?.[k] > 0) change[k] = old[k] - now[k];
      const was = mine?.before.get(key);
      const is = mine?.places.get(key);
      if (was && is) change.state = was - is;
      out.set(key, change);
    }
  }
  return out;
}

// The person's official ranks straight from the WCA (what their WCA profile shows).
// Map("event|type" -> { best, world, continent, country }); empty if the WCA cannot be read.
const wcaRecords = new Map();
function officialFromWca(wcaId) {
  if (!wcaRecords.has(wcaId)) {
    wcaRecords.set(wcaId, fetch(`https://www.worldcubeassociation.org/api/v0/persons/${wcaId}`, { signal: AbortSignal.timeout(15000) })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        const out = new Map();
        for (const [eventId, record] of Object.entries(data.personal_records || {})) {
          for (const type of ['single', 'average']) {
            const r = record[type];
            if (r) out.set(`${eventId}|${type}`, { best: r.best, world: r.world_rank, continent: r.continent_rank, country: r.country_rank });
          }
        }
        return out;
      })
      .catch((err) => {
        console.warn('Could not read ranks from the WCA:', err);
        wcaRecords.delete(wcaId);
        return new Map();
      }));
  }
  return wcaRecords.get(wcaId);
}

// Redraws the records table with SR (where the person's country has states) and live NR / CR / WR.
export function showLiveRanks(wcaId, personal, container) {
  const dated = store.timeTravelDate || store.timeFrame;
  if (dated) return Promise.resolve(null);
  const rows = store.liveRows || [];
  const country = store.people.get(wcaId)?.countryIso2;
  // State pages already show the state rank as their own column.
  const wantState = store.listKind !== 'state' && hasStates(country);
  const items = store.rankings.events.flatMap((event) =>
    ['single', 'average'].flatMap((type) => {
      const row = (event[type] || []).find((r) => r.wcaId === wcaId);
      return row ? [{ eventId: event.id, type, value: row.value, ranks: row.officialRanks }] : [];
    })
  );
  let ranks = null;
  let mine = null;
  let wcaPlaces = null;
  const draw = () => {
    const table = container.querySelector('.records-table')?.closest('.table-wrap');
    if (table && wanted === wcaId) table.outerHTML = recordsTableHtml(wcaId, personal, ranks, mine, rankChanges(wcaId, ranks, mine, wcaPlaces));
  };
  // WCA ranks go in first, then the places adjusted for this week's live results.
  const result = officialFromWca(wcaId).then(async (wca) => {
    wcaPlaces = wca;
    ranks = new Map(wca);
    draw();
    try {
      // A result the WCA does not hold yet has no official rank: it is counted in live-ranks.js.
      const known = items.map((i) => {
        const w = wca.get(`${i.eventId}|${i.type}`);
        return { ...i, ranks: w?.best === i.value ? w : i.ranks };
      });
      if (rows.length || known.some((i) => !(i.ranks?.world > 0))) {
        const m = await import('../live-ranks.js');
        const live = await m.liveRanks({ wcaId, country, rows, items: known });
        for (const [key, value] of live) if (value.world > 0 || value.country > 0) ranks.set(key, value);
        draw();
      }
    } catch (err) {
      console.warn('Live ranks unavailable:', err);
      container.querySelector('.records-table')?.closest('.table-wrap')
        ?.insertAdjacentHTML('afterend', `<p class="board-note">Could not update rankings with live results: ${esc(err.message)}</p>`);
    }
    return ranks;
  });
  if (wantState) {
    findState(wcaId, country)
      .then((s) => {
        if (!s) return;
        // The same places without this week's results, to show what changed.
        const was = (store.beforeLive?.events || []).flatMap((e) =>
          ['single', 'average'].flatMap((type) => {
            const row = (e[type] || []).find((r) => r.wcaId === wcaId);
            return row ? [{ eventId: e.id, type, value: row.value }] : [];
          })
        );
        mine = { code: s.code, places: statePlaces(s, wcaId, items, rows), before: statePlaces(s, wcaId, was) };
        draw();
      })
      .catch((err) => console.warn('State ranks unavailable:', err));
  }
  return result;
}

// The Best ranks pane; it loads nothing until its tab is opened.
export function setupBestRanks(wcaId, container, liveRanks) {
  const country = store.people.get(wcaId)?.countryIso2 || pageCountry();
  const pane = container.querySelector('#profile-pane-best');
  const events = store.rankings.events.filter((e) => (e.single || []).some((r) => r.wcaId === wcaId));
  if (!country) {
    pane.innerHTML = '<p class="empty-note">Best ranks aren\'t available: no country is recorded for this person.</p>';
    return;
  }
  mountBestRanks(pane, wcaId, country, events, liveRanks);
  container.querySelector('[data-ptab="best"]').addEventListener('click', () => pane.draw?.(), { once: true });
}

// Draws the open profile again after live results arrive.
export function redrawProfile() {
  const open = document.getElementById('tab-profile')?.classList.contains('active');
  if (open && wanted && document.querySelector('#profile-content .records-table')) showProfile(wanted);
}

// Stat boxes for a personal profile (nothing group-related).
function personalStats(wcaId) {
  const mine = (store.fullResults.entries || []).filter((e) => e.wcaId === wcaId);
  if (!mine.length) return [];
  return [
    statBox('Competitions', new Set(mine.map((e) => e.competitionId)).size),
    statBox('Events', new Set(mine.map((e) => e.eventId)).size),
    statBox('Rounds', mine.length),
  ];
}

function renderProfile(wcaId) {
  const { rankings, individual, historical, fullResults } = store;
  const personal = Boolean(store.personal);
  const person = store.people.get(wcaId);
  const name = person ? person.name : wcaId;
  const flag = person ? flagEmoji(person.countryIso2) : '';
  const listName = rankings.listName || 'Group';
  const container = document.getElementById('profile-content');

  let stats;
  const currentRecords = [];
  if (personal) {
    stats = personalStats(wcaId);
  } else {
    const find = (list) => list.find((r) => r.wcaId === wcaId);
    const sorSingleRow = find(rankings.sumOfRanks.single);
    const sorAverageRow = find(rankings.sumOfRanks.average);
    const kinchRow = find(rankings.kinch.overall);
    const top100SingleRow = find(individual.top100.single);
    const top100AverageRow = find(individual.top100.average);
    const farSingleRow = find(historical.farCounts.single);
    const farAverageRow = find(historical.farCounts.average);

    stats = [
      statBox('Kinch score', kinchRow ? `<span style="color:${kinchColor(kinchRow.score)}">${kinchRow.score.toFixed(2)}</span> (#${findPosition(rankings.kinch.overall, wcaId)})` : '—'),
      statBox('Sum of Ranks (Single)', sorSingleRow ? `${sorSingleRow.total} (#${findPosition(rankings.sumOfRanks.single, wcaId)})` : '—'),
      statBox('Sum of Ranks (Average)', sorAverageRow ? `${sorAverageRow.total} (#${findPosition(rankings.sumOfRanks.average, wcaId)})` : '—'),
      statBox('Top-100 spots (Single)', top100SingleRow ? `${top100SingleRow.total} (#${findPosition(individual.top100.single, wcaId)})` : '0'),
      statBox('Top-100 spots (Average)', top100AverageRow ? `${top100AverageRow.total} (#${findPosition(individual.top100.average, wcaId)})` : '0'),
      statBox(`${esc(listName)} Records set`, `${(farSingleRow?.total || 0) + (farAverageRow?.total || 0)}`),
    ];

    for (const event of rankings.events) {
      if ((event.single || []).some((r) => r.wcaId === wcaId && r.rank === 1)) currentRecords.push(`${eventIcon(event.id, event.name)} (Single)`);
      if (event.hasAverage && (event.average || []).some((r) => r.wcaId === wcaId && r.rank === 1)) currentRecords.push(`${eventIcon(event.id, event.name)} (Average)`);
    }
  }

  // Full results tab: selectable per event, grouped by competition.
  const eventIdsWithResults = [...new Set((fullResults.entries || []).filter((e) => e.wcaId === wcaId).map((e) => e.eventId))];
  const resultsEventOptions = rankings.events.filter((e) => eventIdsWithResults.includes(e.id));
  const resultsPaneHtml = resultsEventOptions.length
    ? `
      <div class="panel-controls">
        <div class="event-picker" id="profile-results-event-select"></div>
      </div>
      <div id="profile-results-content"></div>
    `
    : '<p class="empty-note">Full result history isn\'t available for this list yet.</p>';

  // Personal profiles only: every result of theirs, ranked (the lists' Results tab).
  const rankEvents = personal ? (store.individual.events || []).filter((e) => eventIdsWithResults.includes(e.id)) : [];
  const rankPaneHtml = rankEvents.length
    ? `
      <p class="board-note">Every one of your results (not just PRs), ranked.</p>
      <div class="panel-controls">
        <div class="event-picker" id="profile-rank-event-select"></div>
        <div class="toggle" id="profile-rank-type-toggle">
          <button type="button" class="toggle-btn" data-type="single">Single</button>
          <button type="button" class="toggle-btn" data-type="average">Average</button>
        </div>
        <button type="button" class="csv-btn" id="profile-rank-csv">Export CSV</button>
      </div>
      <div id="profile-rank-table"></div>
    `
    : '<p class="empty-note">No ranked results yet.</p>';

  container.innerHTML = `
    <h2 style="margin-bottom:0.25rem;">${flag ? flag + ' ' : ''}${esc(name)}</h2>
    <p class="board-note"><a href="https://www.worldcubeassociation.org/persons/${wcaId}" target="_blank" rel="noopener">${wcaId} on the WCA site</a></p>
    <div class="profile-stats">${stats.join('')}</div>
    ${currentRecords.length ? `<p class="board-note">Currently holds the ${esc(listName)} Record in: ${currentRecords.join(', ')}.</p>` : ''}
    ${recordsTableHtml(wcaId, personal)}

    <div class="subtabs" id="profile-tabs" style="margin-top:1.5rem;">
      <button type="button" class="subtab-btn active" data-ptab="results">Full results</button>
      ${personal ? '<button type="button" class="subtab-btn" data-ptab="ranks">Results rankings</button>' : ''}
      <button type="button" class="subtab-btn" data-ptab="best">Best ranks</button>
      <button type="button" class="subtab-btn" data-ptab="ages">PR age</button>
      <button type="button" class="subtab-btn" data-ptab="rolling">Rolling averages</button>
      <button type="button" class="subtab-btn" data-ptab="upcoming">Upcoming competitions</button>
    </div>

    <div class="profile-pane" id="profile-pane-results">${resultsPaneHtml}</div>

    ${personal ? `<div class="profile-pane" id="profile-pane-ranks" hidden>${rankPaneHtml}</div>` : ''}

    <div class="profile-pane" id="profile-pane-best" hidden></div>

    <div class="profile-pane" id="profile-pane-ages" hidden>
      <p class="board-note">Their own current personal bests, oldest first.</p>
      <div class="scroll-table">
        <table>
          <thead><tr><th>Event</th><th>Type</th><th>Result</th><th>Competition</th><th>Solves</th><th>Standing since</th></tr></thead>
          <tbody>${prAgeRowsHtml(wcaId) || '<tr><td colspan="6" class="empty-note">No results yet.</td></tr>'}</tbody>
        </table>
      </div>
    </div>

    <div class="profile-pane" id="profile-pane-rolling" hidden>
      <p class="board-note">Their official average next to their best-ever unofficial rolling average of the chosen format (see the Rolling Averages tab for how this is calculated).</p>
      <div class="panel-controls">
        <select id="profile-rolling-format-select"></select>
      </div>
      <div id="profile-rolling-content"></div>
    </div>

    <div class="profile-pane" id="profile-pane-upcoming" hidden>
      ${upcomingProfileHtml(wcaId, personal)}
    </div>
  `;

  // Profile tabs (own handlers, so they don't clash with the page-level subtabs).
  const tabButtons = container.querySelectorAll('#profile-tabs .subtab-btn');
  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      tabButtons.forEach((b) => b.classList.toggle('active', b === btn));
      container.querySelectorAll('.profile-pane').forEach((p) => {
        p.hidden = p.id !== `profile-pane-${btn.dataset.ptab}`;
      });
    });
  });

  if (store.rolling) {
    const formatSelect = document.getElementById('profile-rolling-format-select');
    store.rolling.formats.forEach((f) => {
      const opt = document.createElement('option');
      opt.value = f.key;
      opt.textContent = f.label;
      formatSelect.appendChild(opt);
    });
    formatSelect.value = state.rollingFormat;
    formatSelect.addEventListener('change', () => renderProfileRolling(wcaId, formatSelect.value));
    renderProfileRolling(wcaId, formatSelect.value);
  } else {
    document.getElementById('profile-rolling-content').innerHTML =
      '<p class="empty-note">Rolling averages aren\'t available for this list yet.</p>';
  }

  if (resultsEventOptions.length) {
    populateEventSelect('profile-results-event-select', resultsEventOptions, 'profileResultsEventId', () =>
      renderProfileResultsForEvent(wcaId, state.profileResultsEventId)
    );
    renderProfileResultsForEvent(wcaId, state.profileResultsEventId);
  }

  if (rankEvents.length) setupProfileRankings(rankEvents);

  setupBestRanks(wcaId, container, showLiveRanks(wcaId, personal, container));

  // Personal profiles end with the display-name settings (and "Remove my profile").
  if (personal) renderNameSettings(container, store.personalListId);

  // Admins looking at a person on a state list get their state and name tools.
  if (store.listKind === 'state' && new URLSearchParams(location.search).get('list')?.startsWith('state-au-')) {
    import('../admin-person.js').then((m) => m.mountAdminPanel(container, wcaId)).catch(() => {});
  }
}

function setupProfileRankings(events) {
  const table = document.getElementById('profile-rank-table');
  const toggle = document.getElementById('profile-rank-type-toggle');
  const current = () => events.find((e) => e.id === state.profileRankEventId) || events[0];
  const type = () => (current().average && state.profileRankType === 'average' ? 'average' : 'single');

  const draw = () => {
    toggle.querySelectorAll('.toggle-btn').forEach((btn) => {
      const off = btn.dataset.type === 'average' && !current().average;
      btn.disabled = off;
      btn.style.opacity = off ? '0.4' : '1';
      btn.classList.toggle('active', btn.dataset.type === type());
    });
    renderTable(table, current()[type()]?.ranked || [], individualColumns(type(), false));
  };

  toggle.querySelectorAll('.toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.profileRankType = btn.dataset.type;
      draw();
    });
  });
  document.getElementById('profile-rank-csv').addEventListener('click', () => downloadCsv('profile-rank-table', `${current().id}-${type()}-results.csv`));
  populateEventSelect('profile-rank-event-select', events, 'profileRankEventId', draw);
  draw();
}

// Finds the result a PR came from: same person, event and date, and the
// same formatted value (falls back to the only candidate that day).
function findPrEntry(wcaId, pr, eventDef, entries) {
  if (!pr.date) return null;
  const field = pr.type === 'single' ? 'single' : 'average';
  const sameDay = entries.filter(
    (e) => e.wcaId === wcaId && e.eventId === pr.eventId && e.date === pr.date && e[field] != null && e[field] > 0
  );
  return (
    sameDay.find((e) => formatResultLike(e[field], eventDef, field === 'average') === pr.display) ||
    (sameDay.length === 1 ? sameDay[0] : null)
  );
}

// Own PRs, oldest first. Averages also show their competition and five solves.
export function prAgeRowsHtml(wcaId, prAges = store.individual.prAges || [], entries = store.fullResults.entries || []) {
  return prAges
    .filter((r) => r.wcaId === wcaId)
    .map((r) => {
      const eventDef = store.rankings.events.find((e) => e.id === r.eventId);
      const entry = findPrEntry(wcaId, r, eventDef, entries);
      const comp = entry ? esc(entry.competitionName || entry.competitionId) : '—';
      const solves = r.type === 'average' ? (entry ? solvesCell(entry.attempts, eventDef) : '—') : '—';
      return `
      <tr>
        <td>${eventIcon(r.eventId, r.eventName)}</td>
        <td>${r.type === 'single' ? 'Single' : 'Average'}</td>
        <td>${r.display}</td>
        <td>${comp}</td>
        <td>${solves}</td>
        <td>${r.date ? `${formatDate(r.date)} (${daysAgo(r.date)}d)` : '—'}</td>
      </tr>`;
    })
    .join('');
}

// One event's results for the profile, grouped by competition (each
// competition gets a heading with its round(s) under it) -- mirrors how a
// WCA profile groups results.
export function renderProfileResultsForEvent(wcaId, eventId, allEntries = store.fullResults.entries || []) {
  const container = document.getElementById('profile-results-content');
  if (!container) return;
  const eventDef = store.rankings.events.find((e) => e.id === eventId);

  const entries = allEntries
    .filter((e) => e.wcaId === wcaId && e.eventId === eventId)
    .slice()
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  const groups = [];
  const groupByComp = new Map();
  for (const e of entries) {
    if (!groupByComp.has(e.competitionId)) {
      const g = { competitionId: e.competitionId, competitionName: e.competitionName || e.competitionId, date: e.date, rows: [] };
      groupByComp.set(e.competitionId, g);
      groups.push(g);
    }
    groupByComp.get(e.competitionId).rows.push(e);
  }
  // Rounds in official order within each competition (stable if roundRank is missing).
  groups.forEach((g) => g.rows.sort((a, b) => (a.roundRank ?? 0) - (b.roundRank ?? 0)));

  container.innerHTML =
    groups
      .map(
        (g) => `
      <div class="board" style="margin-bottom:1rem;">
        <h3 style="margin:0 0 0.5rem;">${compLink(g.competitionId, g.competitionName)}<span class="board-note" style="display:inline; margin-left:0.5rem;">${formatDate(g.date)}</span></h3>
        <div class="scroll-table">
          <table>
            <thead><tr><th>Round</th><th>Placement</th><th>Single</th><th>Average</th><th>Solves</th></tr></thead>
            <tbody>
              ${g.rows
                .map(
                  (r) => `
                <tr>
                  <td>${esc(tidyRound(r.roundName) || roundLabelFallback(r.round))}</td>
                  <td>${r.pos ? `${r.pos}${placementSuffix(r.pos)}` : '—'}</td>
                  <td>${formatResultLike(r.single, eventDef, false)}</td>
                  <td>${formatResultLike(r.average, eventDef, true)}</td>
                  <td>${solvesCell(r.attempts, eventDef)}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `
      )
      .join('') || '<p class="empty-note">No results for this event.</p>';
}

// Client-side dropped-best/worst solve display for 5-solve rounds.
function solvesCell(attempts, event) {
  if (!attempts || attempts.length === 0) return '<span class="empty-note">—</span>';
  const sortKey = (v) => (v === -1 || v === -2 ? Infinity : v);
  const dropped = new Set();
  if (attempts.length === 5) {
    const sorted = attempts.map((_, i) => i).sort((a, b) => sortKey(attempts[a]) - sortKey(attempts[b]));
    dropped.add(sorted[0]);
    dropped.add(sorted[sorted.length - 1]);
  }
  const text = attempts
    .map((v, i) => {
      const d = formatResultLike(v, event, false);
      return dropped.has(i) ? `(${d})` : d;
    })
    .join(', ');
  return `<span class="solves-cell">${text}</span>`;
}

// A person's official average next to their best rolling average of the
// chosen format, for every event.
export function renderProfileRolling(wcaId, formatKey, rolling = store.rolling) {
  const container = document.getElementById('profile-rolling-content');
  if (!rolling) return;

  const rows = rolling.events
    .map((event) => {
      const rollingRow = (event.byFormat[formatKey] || []).find((r) => r.wcaId === wcaId);
      if (!rollingRow) return null;
      const eventDef = store.rankings.events.find((e) => e.id === event.id);
      const officialRow = eventDef?.hasAverage ? (eventDef.average || []).find((r) => r.wcaId === wcaId) : null;
      return { eventId: event.id, eventName: event.name, official: officialRow, rolling: rollingRow };
    })
    .filter(Boolean);

  if (rows.length === 0) {
    container.innerHTML = '<p class="empty-note">Not enough solves recorded yet for this format.</p>';
    return;
  }

  container.innerHTML = `
    <div class="scroll-table">
      <table>
        <thead><tr><th class="name-header">Event</th><th>Official average</th><th>Best rolling (${formatKey})</th></tr></thead>
        <tbody>
          ${rows
            .map(
              (r) => `
            <tr>
              <td>${eventIcon(r.eventId, r.eventName)}</td>
              <td>${r.official ? r.official.display : '—'}</td>
              <td>${r.rolling.display}</td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}
