import { LIST_ID, store, state } from './store.js';
import { setupTabs, setupSideMenu, setupHomeLinks, setupSubtabs, setupToggle, setupCsvButtons, populateEventSelect } from './ui.js';
import { renderFaRecords, renderRecentActivity, setupProfileSearch } from './tabs/home.js';
import { renderHomeMembers } from './tabs/home-members.js';
import { renderSor, renderKinch } from './tabs/overall.js';
import { renderEventTable, renderIndividual, renderTop100, renderHistory } from './tabs/events.js';
import { tidyRounds } from './format.js';
import { renderFarCounts, renderAge, renderStreaks, renderUpcoming, renderConsistency, renderPrCounting, prCountEvents } from './tabs/misc.js';
import { renderPodiums, renderSubX, renderAttendance, renderWhatIf } from './tabs/more-stats.js';
import { setupStatsList } from './tabs/stats-list.js';
import { renderBestRanks } from './tabs/best-ranks.js';
import { renderMembers } from './tabs/members.js';
import { setupNameLinkDelegation } from './tabs/profile.js';
import { populateCompareSelects, renderHeadToHead, renderNemesis } from './tabs/compare.js';
import { setupImprovementDates, renderImprovement } from './tabs/improvement.js';
import { populateRollingSelects, renderRolling } from './tabs/rolling.js';
import { makeLazyRolling } from './rolling-core.js';
import { fetchPage } from './country-pages.js';
import { setLoader, markLoaded, hasData, ensureData, ALL_DATA } from './data.js';
import { setupDateBanner, restoreTimeTravel } from './timetravel/index.js';
import { renderPrWhatIf, syncWhatIfBar } from './my-whatif.js';
import { loadTravel, loadFrame } from './timetravel/storage.js';
import { buildPeopleSnapshot, computeHistoricalSnapshot, computeStreaksSnapshot } from './timetravel/compute.js';

function friendly(message) {
  const e = new Error(message);
  e.friendly = true;
  return e;
}

// ---------- Load timings ----------
// Printed to the browser console once the page has rendered (two tables):
// the steps of the load, and each file's download / read / parse time.
// Handy for working out where a slow load spends its time.
const marks = [];
let lastMark = performance.now();
function mark(label) {
  const now = performance.now();
  marks.push({ step: label, step_ms: Math.round(now - lastMark), at_ms: Math.round(now) });
  lastMark = now;
}
const fileTimes = [];

// Where this list's JSON comes from: the private Supabase bucket, looked up by slug.
// A country scope (?list=country-au, H1) has no list row and no JSON at all: its
// rankings are worked out in the browser from the Parquet files.
let source = null;

const COUNTRY_SLUG = /^country-([a-z]{2})$/i;

async function resolveSource() {
  const country = COUNTRY_SLUG.exec(LIST_ID);
  if (country) {
    const code = country[1].toUpperCase();
    let name = code;
    try {
      name = new Intl.DisplayNames(['en'], { type: 'region' }).of(code) || code;
    } catch (e) {
      // keep the code as the name
    }
    // official_names_only: nobody's "only me" preferred name is applied here.
    source = {
      supabase: null,
      listId: null,
      list: { kind: 'country', slug: LIST_ID.toLowerCase(), name, country: code, data_level: 'none', official_names_only: true, owner_id: null },
    };
    mark('country scope');
    return;
  }

  let supabase;
  try {
    ({ supabase } = await import('./auth.js'));
  } catch (e) {
    throw friendly('Could not reach the lists service.');
  }
  mark('login module loaded');
  const { data, error } = await supabase.rpc('get_list_by_slug', { p_slug: LIST_ID });
  if (error || !data || data.length === 0) {
    throw friendly('List not found. If it is private, log in with your WCA account (menu) and reload.');
  }
  source = { supabase, listId: data[0].id, list: data[0] };
  mark('list found');
}

// Shows "Edit this list" in the side menu for the list's owner, or for the
// guest who made a guest list in this browser. Never blocks the page.
async function setupEditLink(list) {
  const link = document.getElementById('edit-list-link');
  if (!link || !list || list.kind === 'personal' || list.kind === 'state' || list.kind === 'country') return;
  let canEdit = false;
  try {
    if (!list.owner_id) {
      const g = JSON.parse(localStorage.getItem('fa-guest-list') || 'null');
      canEdit = Boolean(g && g.slug === list.slug);
    } else {
      const { supabase } = await import('./auth.js');
      const { data: { session } } = await supabase.auth.getSession();
      canEdit = session?.user?.id === list.owner_id;
    }
  } catch (e) {
    canEdit = false;
  }
  if (canEdit) {
    link.href = `lists.html?edit=${encodeURIComponent(list.slug)}`;
    link.hidden = false;
  }
}

// Walks loaded data and swaps in a name wherever an object has this wcaId.
function renameEverywhere(root, wcaId, name) {
  const seen = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node.wcaId === wcaId && typeof node.name === 'string') node.name = name;
    for (const value of Object.values(node)) walk(value);
  };
  walk(root);
}

// People who chose "only me" for their preferred name see it in their own
// browser only; everyone else keeps seeing the official name.
//
// lookupOwnName() only asks the database (it needs no list data), so it is
// started before the files download and runs alongside them. It resolves to
// { wcaId, name } when a swap is wanted, otherwise null, and never throws.
async function lookupOwnName() {
  if (!source) return null;
  const list = source.list;
  if (!list || list.official_names_only || list.kind === 'personal') return null;
  try {
    const { data: { session } } = await source.supabase.auth.getSession();
    if (!session) return null;
    const { data } = await source.supabase
      .from('profiles')
      .select('wca_id, preferred_name, name_visibility')
      .eq('id', session.user.id)
      .maybeSingle();
    if (data?.wca_id && data.preferred_name && data.name_visibility === 'me') {
      const { data: member } = await source.supabase
        .from('list_members')
        .select('display_name')
        .eq('list_id', source.listId)
        .eq('wca_id', data.wca_id)
        .maybeSingle();
      // The list owner's typed name beats the member's own choice.
      if (!member?.display_name) return { wcaId: data.wca_id, name: data.preferred_name };
    }
  } catch (e) {
    // names are cosmetic: never block the page
  }
  return null;
}

// Applies the swap to a file as it arrives. Skipped (no walk through the data)
// when the person isn't on this list at all, e.g. someone from another state
// opening Victoria.
let ownName = null;

function applyOwnName(data) {
  if (ownName && data) renameEverywhere(data, ownName.wcaId, ownName.name);
}

async function fetchJson(file, required) {
  // State pages are public and come from R2. Anything not there yet (or if R2 is down)
  // comes from Supabase, as every other list does.
  if (source.list?.kind === 'state') {
    try {
      const t0 = performance.now();
      const json = await fetchPage(LIST_ID, file.replace(/\.json$/, ''));
      fileTimes.push({ file, from: 'R2', download_ms: Math.round(performance.now() - t0) });
      return tidyRounds(json);
    } catch (e) {
      console.info(`${file} is not on R2 (${e.message}); using Supabase.`);
    }
  }
  try {
    const t0 = performance.now();
    const { data, error } = await source.supabase.storage.from('list-data').download(`${source.listId}/${file}`);
    const t1 = performance.now();
    if (!error && data) {
      const text = await data.text();
      const t2 = performance.now();
      const json = JSON.parse(text);
      fileTimes.push({
        file,
        mb: Number((text.length / 1048576).toFixed(1)),
        download_ms: Math.round(t1 - t0),
        read_ms: Math.round(t2 - t1),
        parse_ms: Math.round(performance.now() - t2),
      });
      return tidyRounds(json);
    }
  } catch (e) {
    // fall through
  }
  if (required) {
    if (source.list && source.list.data_level === 'none') {
      throw friendly('This list is still being built. Check back in a few minutes.');
    }
    throw new Error(`Could not load ${file}`);
  }
  return null;
}

// A list with no built data yet (data_level 'none'): work out the rankings in this
// browser from the Parquet files instead of waiting for the build. Returns null if
// that isn't possible, and the page then shows the old "still being built" message.
// A country scope always takes this route (there is nothing built to wait for) and
// reads everyone of that nationality instead of a member list.
async function loadInstant() {
  const kind = source.list?.kind;
  if (kind === 'state' || source.list?.data_level !== 'none') return null;
  try {
    const m = await import('./instant-rankings.js');
    return kind === 'country' ? await m.buildCountryData(source) : await m.buildInstantData(source);
  } catch (e) {
    console.warn('Instant rankings unavailable:', e);
    return null;
  }
}

// Draws only once the files it reads are here (toggles and event buttons can be
// pressed while a file is still on its way).
const whenReady = (keys, draw) => () => {
  if (hasData(keys)) draw();
};
const drawIndividual = whenReady(['individual'], renderIndividual);
const drawTop100 = whenReady(['individual'], renderTop100);
const drawHistory = whenReady(['historical'], renderHistory);
const drawFarCounts = whenReady(['historical'], renderFarCounts);
const drawAge = whenReady(['historical', 'individual'], renderAge);
const drawStreaks = whenReady(['streaks'], renderStreaks);
const drawImprovement = whenReady(['fullResults'], renderImprovement);
const drawConsistency = whenReady(['fullResults'], renderConsistency);
const drawPrCounting = whenReady(['fullResults'], renderPrCounting);
const drawPodiums = whenReady(['fullResults'], renderPodiums);
const drawSubX = whenReady(['fullResults'], renderSubX);
const drawAttendance = whenReady(['fullResults'], renderAttendance);

// Event dropdowns -- also re-run by time travel (data swapped underneath).
function populateSelects() {
  const r = store.rankings;
  populateEventSelect('event-select', r.events, 'eventId', renderEventTable);
  if (store.individual) populateEventSelect('individual-event-select', store.individual.events, 'individualEventId', drawIndividual);
  populateEventSelect('history-event-select', r.events, 'historyEventId', drawHistory);
  populateEventSelect('age-event-select', r.events, 'ageEventId', drawAge);
  if (store.streaks) populateEventSelect('streaks-event-select', store.streaks.events, 'streaksEventId', drawStreaks);
  populateEventSelect('improvement-event-select', r.events, 'improvementEventId', drawImprovement);
  populateEventSelect('consistency-event-select', r.events, 'consistencyEventId', drawConsistency);
  populateEventSelect('prcount-event-select', prCountEvents(), 'prCountEventId', drawPrCounting);
  populateEventSelect('podium-event-select', r.events, 'podiumEventId', drawPodiums);
  populateEventSelect('subx-event-select', r.events, 'subxEventId', drawSubX);
  populateCompareSelects();
}

// ---------- Country pages: every result, loaded when first needed (H2) ----------
// A country page starts from the ranks files only. The Rolling tab and On This Date / Time frame
// need every individual result, so they load them (about 260,000 rounds for Australia) the first
// time they are used, and only once. If loading fails the next attempt starts again.
let countryEntriesPromise = null;

function ensureCountryEntries() {
  if (!countryEntriesPromise) {
    let live;
    countryEntriesPromise = ensureData(['fullRankings'])
      .then(() => import('./country-results.js'))
      .then((m) => {
        live = store.live.rankings;
        return m.loadCountryEntries({ country: source.list.country, events: live.events || [], people: live.people || [] });
      })
      .then(async (loaded) => {
        let entries = loaded;
        const code = source.list.country;
        if (code === 'AU' || code === 'NZ') {
          try {
            const au = await import('./live-au.js');
            await au.liveRows(code);
            entries = loaded.concat(au.newEntries(loaded, au.entries, live.people || []));
          } catch (err) {
            console.warn('Live results unavailable:', err);
          }
        }
        store.fullResults = { entries };
        store.rolling = makeLazyRolling(() => store.fullResults.entries, live.people || [], live.events || []);
        populateRollingSelects();
      })
      .catch((err) => {
        countryEntriesPromise = null;
        throw err;
      });
  }
  return countryEntriesPromise;
}

// Records Set, Historical Records and PR Streaks on a country page are worked out from every
// result, the first time one of the three is opened (about 1 to 2 s after the results load).
// With a date view active, timetravel/index.js has already worked them out for that window.
// The live versions are kept on store.live, so "Back to live" restores them.
let countrySnapshotsPromise = null;
let countrySnapshotsDone = false;
const dateViewActive = () => Boolean(store.timeTravelDate || store.timeFrame);

function ensureCountrySnapshots() {
  if (!countrySnapshotsPromise) {
    countrySnapshotsPromise = (async () => {
      await ensureCountryEntries();
      await new Promise((resolve) => setTimeout(resolve, 0)); // let the "Loading..." line show first
      const live = store.live.rankings;
      const events = live.events || [];
      const dated = store.fullResults.entries.filter((e) => e.date);
      const t0 = performance.now();
      const people = buildPeopleSnapshot(events, live.people || [], dated, { onlyWithResults: true });
      const historical = computeHistoricalSnapshot(events, dated, people, null);
      const streaks = computeStreaksSnapshot(events, dated, people, null);
      console.info(`Country records and streaks worked out in ${Math.round(performance.now() - t0)} ms`);
      store.live.historical = historical;
      store.live.streaks = streaks;
      if (!dateViewActive()) {
        store.historical = historical;
        store.streaks = streaks;
      }
      countrySnapshotsDone = true;
    })().catch((err) => {
      countrySnapshotsPromise = null; // allow a retry
      throw err;
    });
  }
  return countrySnapshotsPromise;
}

// Wraps a tab's draw function: on a country page (live view) it first makes sure the results and
// the worked-out records and streaks are there. Every other list, and any date view, draws at once.
function withCountrySnapshots(draw, loadingId) {
  return () => {
    if (store.listKind !== 'country' || dateViewActive() || countrySnapshotsDone) {
      draw();
      return;
    }
    const container = document.getElementById(loadingId);
    if (container) container.innerHTML = '<p class="empty-note">Loading every result for this country (a few seconds the first time)…</p>';
    ensureCountrySnapshots()
      .then(() => draw())
      .catch((err) => {
        console.error('Could not load the results for this tab:', err);
        if (container) container.innerHTML = '<p class="empty-note">Could not load the results. Try reloading.</p>';
      });
  };
}

// ---------- Lazy drawing and loading ----------
// Only rankings.json is downloaded when the page opens. A tab is drawn the first
// time it is opened, and the files it reads (NEEDS) are fetched then.
//
// Opening is detected by watching the panels' "active" class (setupLazyRendering),
// so it works however a tab is opened: side menu, Home links, the Members button,
// Random statistic, and so on.
//
// When the data underneath changes (On This Date / Time frame), everything drawn
// so far is marked stale and only the visible tab is redrawn (refreshAll). The
// LIVE groups always show present-day data, so they are not redrawn.
//
// To add a statistic: add a group to RENDER, map its panel id to it in LAZY, and
// list the files it reads in NEEDS.

// What each group draws.
const RENDER = {
  'home-members': () => {
    // The members chips are for group lists; state and country scopes have thousands of people.
    if (store.listKind !== 'state' && store.listKind !== 'country') renderHomeMembers();
  },
  records: renderFaRecords,
  'event-table': renderEventTable,
  individual: renderIndividual,
  overall: () => {
    renderSor();
    renderKinch();
  },
  members: renderMembers,
  top100: renderTop100,
  farcounts: withCountrySnapshots(renderFarCounts, 'far-table'),
  age: renderAge,
  streaks: withCountrySnapshots(renderStreaks, 'streaks-list'), // draws both PR Streaks and Event Streaks
  // PR Counting reads every result. On a country page they load first (the first time only).
  prcount: () => {
    if (store.listKind !== 'country' || store.rolling) {
      renderPrCounting();
      return;
    }
    const container = document.getElementById('prcount-table');
    container.innerHTML = '<p class="empty-note">Loading every result for this country (a few seconds the first time)…</p>';
    ensureCountryEntries()
      .then(() => {
        const t0 = performance.now();
        renderPrCounting();
        console.info(`PR Counting worked out in ${Math.round(performance.now() - t0)} ms`);
      })
      .catch((err) => {
        console.error('Could not load the results for PR Counting:', err);
        container.innerHTML = '<p class="empty-note">Could not load the results. Try reloading.</p>';
      });
  },
  history: withCountrySnapshots(renderHistory, 'historical-records-table'),
  h2h: renderHeadToHead,
  bestranks: () => {
    if (store.listKind !== 'country' || store.rolling) {
      renderBestRanks();
      return;
    }
    const container = document.getElementById('bestranks-table');
    container.innerHTML = '<p class="empty-note">Loading every result for this country (a few seconds the first time)…</p>';
    ensureCountryEntries()
      .then(() => renderBestRanks())
      .catch((err) => {
        console.error('Could not load the results for Best Ranks:', err);
        container.innerHTML = '<p class="empty-note">Could not load the results. Try reloading.</p>';
      });
  },
  nemesis: renderNemesis, // draws both Nemesis and Chasing
  podiums: renderPodiums,
  subx: renderSubX,
  attendance: renderAttendance,
  whatif: renderWhatIf,
  prwhatif: () => renderPrWhatIf(refreshAll),
  upcoming: () => renderUpcoming(),
  improvement: () => renderImprovement(),
  consistency: () => renderConsistency(),
  // Country pages load every result first; other lists already have them by now (NEEDS).
  rolling: () => {
    if (store.listKind !== 'country' || store.rolling) {
      renderRolling();
      return;
    }
    const container = document.getElementById('rolling-table');
    container.innerHTML = '<p class="empty-note">Loading every result for this country (a few seconds the first time)…</p>';
    ensureCountryEntries()
      .then(() => renderRolling())
      .catch((err) => {
        console.error('Could not load the results for Rolling:', err);
        container.innerHTML = '<p class="empty-note">Could not load the results. Try reloading.</p>';
      });
  },
};

// The files each group reads besides rankings.json.
const NEEDS = {
  individual: ['individual'],
  top100: ['individual'],
  farcounts: ['historical'],
  age: ['historical', 'individual'],
  history: ['historical'],
  streaks: ['streaks'],
  prcount: ['fullResults'],
  podiums: ['fullResults'],
  subx: ['fullResults'],
  bestranks: ['fullResults'],
  attendance: ['fullResults'],
  h2h: ['fullRankings'],
  nemesis: ['fullRankings'],
  whatif: ['fullRankings'],
  prwhatif: ['individual', 'fullRankings'],
  rolling: ['rolling'],
  upcoming: ['upcoming'],
  improvement: ['fullResults'],
  consistency: ['fullResults'],
};

// These are drawn straight from rankings.json, then again once the solves and
// competition names (individual-rankings.json) arrive.
const EXTRAS = { records: ['individual'], 'event-table': ['individual'] };

// Groups that date views leave alone.
const LIVE = new Set(['upcoming', 'improvement', 'consistency', 'rolling']);

// Which groups a panel needs when it is shown (key = the panel's element id).
const LAZY = {
  'tab-home': ['home-members'],
  'tab-records': ['records'],
  'tab-events': ['event-table'],
  'tab-individual': ['individual'],
  'tab-overall': ['overall'],
  'subtab-rolling': ['rolling'],
  'subtab-upcoming': ['upcoming'],
  'subtab-improvement': ['improvement'],
  'subtab-consistency': ['consistency'],
  'tab-members': ['members'],
  'subtab-top100': ['top100'],
  'subtab-farcounts': ['farcounts'],
  'subtab-age': ['age'],
  'subtab-streaks': ['streaks'],
  'subtab-streaks-event': ['streaks'],
  'subtab-prcount': ['prcount'],
  'subtab-history': ['history'],
  'subtab-h2h': ['h2h'],
  'subtab-nemesis': ['nemesis'],
  'subtab-chasing': ['nemesis'],
  'subtab-podiums': ['podiums'],
  'subtab-subx': ['subx'],
  'subtab-bestranks': ['bestranks'],
  'subtab-attendance': ['attendance'],
  'subtab-whatif': ['whatif'],
  'subtab-prwhatif': ['prwhatif'],
};

const rendered = new Set(); // groups drawn since the data last changed

function draw(group) {
  const t0 = performance.now();
  try {
    RENDER[group]();
    rendered.add(group);
  } catch (err) {
    // One broken tab must not stop the others from working.
    console.error(`Could not draw "${group}":`, err);
    return;
  }
  console.info(`Drew "${group}" in ${Math.round(performance.now() - t0)} ms`);
}

// A "Loading…" line at the bottom of a panel while its files are on the way.
function loadingNote(panel) {
  let note = panel.querySelector(':scope > .loading-note');
  if (!note) {
    note = document.createElement('p');
    note.className = 'empty-note loading-note';
    panel.appendChild(note);
  }
  note.textContent = 'Loading…';
  return note;
}

function renderGroup(group, panel) {
  if (rendered.has(group) || !RENDER[group]) return;
  const needs = NEEDS[group] || [];
  if (!hasData(needs)) {
    const note = loadingNote(panel);
    ensureData(needs)
      .then(() => {
        note.remove();
        renderGroup(group, panel);
      })
      .catch((err) => {
        console.error(`Could not load data for "${group}":`, err);
        note.textContent = 'Could not load this. Open the tab again to retry.';
      });
    return;
  }
  draw(group);
  const extras = EXTRAS[group];
  if (extras && !hasData(extras)) {
    ensureData(extras)
      .then(() => draw(group))
      .catch((err) => console.warn(`Extra columns for "${group}" unavailable:`, err));
  }
}

// Draws whatever is on screen right now (cheap when it is already drawn).
function renderVisible() {
  const panels = document.querySelectorAll('.tab-panel.active, #tab-misc.active > .subtab-panel.active');
  panels.forEach((panel) => (LAZY[panel.id] || []).forEach((group) => renderGroup(group, panel)));
}

function setupLazyRendering() {
  const observer = new MutationObserver(renderVisible);
  document.querySelectorAll('.tab-panel, #tab-misc > .subtab-panel').forEach((el) => {
    observer.observe(el, { attributes: true, attributeFilter: ['class'] });
  });
}

// Passed to time travel so it can refresh the UI after swapping data.
function refreshAll() {
  populateSelects();
  for (const group of [...rendered]) if (!LIVE.has(group)) rendered.delete(group);
  renderVisible();
  syncWhatIfBar();
}

// A personal profile list (one person, private): hide the group menu and open
// that person's profile page straight away.
async function enterPersonalMode() {
  document.body.classList.add('personal-mode');
  const wcaId = (store.rankings.people || [])[0]?.wcaId;
  if (!wcaId) return;
  try {
    const m = await import('./tabs/profile.js');
    if (typeof m.showProfile === 'function') {
      m.showProfile(wcaId);
      return;
    }
  } catch (e) {
    // fall back to a synthetic name-link click below
  }
  const a = document.createElement('a');
  a.className = 'name-link';
  a.dataset.wcaid = wcaId;
  a.href = '#';
  a.hidden = true;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ---------- Files fetched on demand ----------

const FILES = {
  individual: 'individual-rankings.json',
  historical: 'historical-records.json',
  upcoming: 'upcoming.json',
  fullResults: 'full-results.json',
  streaks: 'streaks.json',
  rolling: 'rolling-averages.json',
};
const REQUIRED = new Set(['individual', 'historical']);
const DATE_VIEW_KEYS = new Set(['individual', 'historical', 'streaks']); // also kept on store.live
let patchIndividual = null; // adds live results' solves once individual-rankings.json is here

async function loadFile(key) {
  // Prepared country pages open on the top 250 of each table; this swaps in everyone.
  if (key === 'fullRankings') {
    const m = await import('./instant-rankings.js');
    const full = await m.loadCountryRankings(source);
    store.rankings = full;
    store.live.rankings = full;
    for (const row of full.people) store.people.set(row.wcaId, { name: row.name, countryIso2: row.countryIso2 });
    refreshAll();
    return;
  }

  // State lists have no rolling-averages.json (H2): work the tables out from the full results,
  // one event and format at a time. A leftover file from the first state build is ignored.
  if (key === 'rolling' && store.listKind === 'state') {
    await ensureData(['fullResults']);
    store.rolling = store.fullResults.entries.length
      ? makeLazyRolling(() => store.fullResults.entries, store.live.rankings.people || [], store.live.rankings.events || [])
      : null;
    populateRollingSelects();
    return;
  }

  const t0 = performance.now();
  let data = await fetchJson(FILES[key], REQUIRED.has(key));
  applyOwnName(data);
  if (key === 'individual' && patchIndividual) data = patchIndividual(data);
  store[key] = key === 'fullResults' ? data || { entries: [] } : data;
  if (DATE_VIEW_KEYS.has(key)) store.live[key] = data;
  if (key === 'rolling') populateRollingSelects();
  // These two pickers list the events in their own file, so they are filled when it arrives.
  if (key === 'individual') populateEventSelect('individual-event-select', data.events, 'individualEventId', drawIndividual);
  if (key === 'streaks' && data) populateEventSelect('streaks-event-select', data.events, 'streaksEventId', drawStreaks);
  console.info(`Fetched ${FILES[key]} in ${Math.round(performance.now() - t0)} ms`);
}

// State, country and personal pages: added after the first draw, so the page is not held up.
async function addLiveResults(countries, official = null, botRows = []) {
  const dateView = () => Boolean(store.timeTravelDate || store.timeFrame);
  const line = document.getElementById('updated-at');
  const before = line.textContent;
  const say = (text) => { line.textContent = `${before} · Live results: ${text}`; };
  try {
    say('loading…');
    const live = await import('./live-au.js');
    const rows = await live.liveFor(countries);
    if (dateView()) return say('off in date views');
    if (store.listKind !== 'country') await addLiveHistory(countries); // country pages add theirs when loaded
    await ensureData(['fullRankings']); // places are only right with everyone loaded
    // Group lists start again from the official file, so bot and live results are marked together.
    const all = botRows.concat(rows);
    const next = all.length ? await live.overlayLive(official || store.live.rankings, all) : null;
    store.liveRows = all; // profiles use these for NR / CR / WR, which others can change
    store.beforeLive = official || store.beforeLive || store.live.rankings; // for the rank changes
    if (!next) {
      (await import('./tabs/profile.js')).redrawProfile();
      return say(`${live.report}, no changes`);
    }
    store.rankings = next;
    store.live.rankings = next;
    refreshAll();
    (await import('./tabs/profile.js')).redrawProfile();
    say(`${live.report}, rankings updated`);
  } catch (err) {
    console.warn('Live results unavailable:', err);
    say(`failed (${err.message})`);
  }
}

// Adds live results to the results history and works the Misc tables out again.
async function addLiveHistory(countries) {
  const dateView = () => Boolean(store.timeTravelDate || store.timeFrame);
  try {
    const au = await import('./live-au.js');
    await au.liveFor(countries);
    const mine = new Set((store.live.rankings?.people || []).map((p) => p.wcaId));
    if (!au.entries.some((e) => mine.has(e.wcaId))) return;
    // One at a time: a list that lacks one of these files still gets the others.
    for (const need of ['fullResults', 'historical', 'streaks', 'individual']) {
      await ensureData([need]).catch((err) => console.warn(`Live results: no ${need} here`, err));
    }
    const history = store.fullResults?.entries;
    const { events = [], people = [] } = store.live.rankings;
    const added = history ? au.newEntries(history, au.entries, people) : [];
    if (!added.length || dateView()) return;
    const all = history.concat(added);
    const m = await import('./timetravel/compute.js');
    const dated = all.filter((e) => e.date);
    const snapshot = m.buildPeopleSnapshot(events, people, dated);
    store.fullResults = { entries: all };
    // The built rolling-averages file is official only, so work the tables out from the results.
    store.rolling = makeLazyRolling(() => store.fullResults.entries, people, events);
    markLoaded(['rolling']);
    rendered.delete('rolling');
    populateRollingSelects();
    if (store.historical) store.historical = store.live.historical = m.computeHistoricalSnapshot(events, dated, snapshot, null);
    if (store.streaks) {
      // The round-by-round Event Streaks are not rebuilt; they keep their official figures.
      const byEvent = store.streaks.byEvent;
      store.streaks = store.live.streaks = { ...m.computeStreaksSnapshot(events, dated, snapshot, null), byEvent };
    }
    if (store.individual) store.individual = store.live.individual = m.computeIndividualSnapshot(events, dated, snapshot);
    refreshAll();
    (await import('./tabs/profile.js')).redrawProfile();
  } catch (err) {
    console.warn('Live results unavailable for Misc:', err);
  }
}

// The name search on a prepared country page: fetch everyone once it is clicked into.
function searchEveryone() {
  const input = document.getElementById('profile-search');
  input.addEventListener('focus', () => {
    ensureData(['fullRankings'])
      .then(() => input.dispatchEvent(new Event('input')))
      .catch((err) => console.warn('Could not load every name:', err));
  });
}

async function loadData() {
  if (!LIST_ID) return; // store.js is redirecting to home.html
  mark('page script started');
  await resolveSource();

  const kind = source.list?.kind;
  const isState = kind === 'state';
  const isCountry = kind === 'country';
  store.listKind = kind || 'group';
  store.personal = kind === 'personal';
  store.personalListId = source.listId;
  if (isState) document.body.classList.add('state-mode');
  if (isCountry) document.body.classList.add('country-mode');
  if (isState || isCountry) {
    const statesLink = document.getElementById('states-link');
    if (statesLink) statesLink.hidden = false;
  }

  setupEditLink(source.list);

  // Ask about the viewer's "only me" name now, so it runs while the files download.
  const ownNamePromise = lookupOwnName();

  // Nothing built yet? Try computing the rankings in the browser (rebuild step 6).
  const instant = await loadInstant();
  if (!instant && isCountry) {
    throw friendly('Could not work out these rankings in your browser. Try reloading; if it keeps happening, the data server may be having trouble.');
  }

  // Only what the first screen needs. State lists have no Recent activity file.
  let [rankings, recentActivity, meta] = instant
    ? [instant.rankings, null, { level: isCountry ? 'country' : 'basic' }]
    : await Promise.all([
      fetchJson('rankings.json', true),
      isState ? null : fetchJson('recent-activity.json'),
      fetchJson('meta.json'),
    ]);
  mark('files downloaded and parsed');

  const own = await ownNamePromise;
  if (own && (rankings.people || []).some((p) => p.wcaId === own.wcaId)) ownName = own;
  applyOwnName(rankings);
  applyOwnName(recentActivity);
  mark('own name applied');

  const officialRankings = rankings;
  let botRows = [];

  // Groups: lay this weekend's unverified WCA Live PRs over the official rankings.
  if (store.listKind === 'group') {
    const live = await import('./live-overlay.js').catch(() => null);
    if (live) ({ rankings, recentActivity, patchIndividual = null, rows: botRows = [] } = await live.applyLiveResults(source, { rankings, recentActivity }));
    mark('live results');
  }

  const individual = instant ? instant.individual : null;
  const historical = instant ? instant.historical : null;
  Object.assign(store, {
    rankings,
    individual: individual && patchIndividual ? patchIndividual(individual) : individual,
    historical,
    upcoming: null,
    fullResults: { entries: [] },
    streaks: null,
    recentActivity,
    rolling: null,
  });
  store.live = { rankings, individual: store.individual, historical, streaks: null };
  setLoader(loadFile);
  // Instant lists and country pages have no files to fetch.
  if (instant) markLoaded(ALL_DATA);
  if (!rankings.partial) markLoaded(['fullRankings']);

  for (const row of rankings.people || []) {
    store.people.set(row.wcaId, { name: row.name, countryIso2: row.countryIso2 });
  }

  // A saved date view recomputes from every file, and a profile list opens on a
  // profile: both need everything before the first draw.
  if (store.personal || (!isCountry && (loadTravel() || loadFrame()))) {
    await ensureData(ALL_DATA);
    mark('all files (date view or profile)');
  }

  if (rankings.listName) {
    document.getElementById('page-title').textContent = rankings.listName;
    document.title = `${rankings.listName} Records`;
  }
  let updated = rankings.dataFetchedAt
    ? `Last updated ${new Date(rankings.generatedAt).toLocaleString()}`
    : 'No data yet — waiting on the first automatic update.';
  if (instant) {
    updated = `Calculated in your browser in ${(instant.ms / 1000).toFixed(1)} s from the latest WCA export (official ranks may be a day behind).`;
  }
  if (meta && meta.level === 'basic') {
    updated += ' · Full history is still being processed, so some tabs are empty for now.';
  }
  document.getElementById('updated-at').textContent = updated;

  populateSelects();
  setupImprovementDates();
  setupProfileSearch();
  if (rankings.partial) searchEveryone();
  populateRollingSelects();
  mark('selects and setup');

  // Only what is on screen is drawn now; the rest draws (and downloads) when first opened.
  setupLazyRendering();
  renderVisible();
  renderRecentActivity(); // part of the Home tab; its file came with the rankings
  mark('visible tab drawn');

  // State lists use On This Date / Time frame too (H2). Country pages do as well, but only after
  // every result has been loaded (see the end of this function).
  if (!isCountry) restoreTimeTravel(refreshAll);

  if (store.personal) enterPersonalMode();

  const liveCountry = isState ? (LIST_ID.toLowerCase().startsWith('state-nz') ? 'NZ' : 'AU') : source.list?.country;
  if ((isState || isCountry) && liveCountry) addLiveResults([liveCountry]);
  // A personal profile follows the live results of that person's own country.
  else if (store.personal) addLiveResults([store.rankings.people?.[0]?.countryIso2 || 'AU']);
  else if (!isState && !isCountry) {
    // Group lists: read the countries live results are supported for, where the list has members.
    const countries = ['AU', 'NZ'].filter((c) => (officialRankings.people || []).some((p) => p.countryIso2 === c));
    if (countries.length) addLiveResults(countries, officialRankings, botRows);
  }

  // List lifecycle: tell the database an owner/member opened this list (once a day per browser).
  import('./list-activity.js').then((m) => m.recordListOpen(source)).catch(() => {});

  console.info(`Load timings for ${LIST_ID} (step_ms = time for that step, at_ms = time since the page started loading)`);
  console.table(marks);
  console.table(fileTimes);

  // Country pages: a saved date view needs every result, so load them now and then apply it.
  // The live rankings are already on screen; if loading fails they simply stay.
  if (isCountry && (loadTravel() || loadFrame())) {
    const note = document.getElementById('updated-at');
    note.textContent = 'Loading every result for your saved date view…';
    try {
      await ensureCountryEntries();
      restoreTimeTravel(refreshAll);
    } catch (err) {
      console.warn('Could not load the results for the date view; showing live data:', err);
      note.textContent = updated;
    }
  }
}

// ---------- Wiring ----------

setupTabs();
setupSideMenu();
setupDateBanner(refreshAll);
setupHomeLinks();
setupNameLinkDelegation();
setupSubtabs('overall-subtabs');
setupStatsList();
setupSubtabs('misc-subtabs');
setupCsvButtons();
import('./auth.js').then((m) => m.setupAuth()).catch((err) => console.warn('Login unavailable:', err));

[
  ['sor-type-toggle', 'type', 'sorType', renderSor],
  ['sor-view-toggle', 'view', 'sorView', renderSor],
  ['kinch-view-toggle', 'view', 'kinchView', renderKinch],
  ['event-type-toggle', 'type', 'eventType', renderEventTable],
  ['individual-type-toggle', 'type', 'individualType', drawIndividual],
  ['top100-type-toggle', 'type', 'top100Type', drawTop100],
  ['top100-view-toggle', 'view', 'top100View', drawTop100],
  ['far-type-toggle', 'type', 'farType', drawFarCounts],
  ['far-view-toggle', 'view', 'farView', drawFarCounts],
  ['age-mode-toggle', 'mode', 'ageMode', drawAge],
  ['age-format-toggle', 'type', 'ageType', drawAge],
  ['age-active-toggle', 'active', 'ageActive', drawAge],
  ['history-type-toggle', 'type', 'historyType', drawHistory],
  ['streaks-mode-toggle', 'mode', 'streaksMode', drawStreaks],
  ['streaks-event-mode-toggle', 'mode', 'streaksEventMode', drawStreaks],
  ['streaks-type-toggle', 'type', 'streaksType', drawStreaks],
  ['improvement-type-toggle', 'type', 'improvementType', drawImprovement],
  ['consistency-type-toggle', 'type', 'consistencyType', drawConsistency],
  ['podium-sort-toggle', 'sort', 'podiumSort', drawPodiums],
  ['subx-type-toggle', 'type', 'subxType', drawSubX],
  ['attendance-view-toggle', 'view', 'attendanceView', drawAttendance],
].forEach(([id, attr, key, render]) => {
  setupToggle(id, attr, (value) => {
    state[key] = value;
    render();
  });
});

loadData().catch((err) => {
  console.error(err);
  document.getElementById('updated-at').textContent = err.friendly ? err.message : 'Could not load data.';
});
