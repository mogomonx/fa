// Live page (live.html?list=<slug>): what the live bot announced recently, and provisional rankings that include results
// the WCA has not published yet. Official bests come from the list's built rankings.json, the unpublished results from the
// bot's live_pings table (RPC live_pings_for_list, which only answers for lists the viewer may see).
// The maths is in live-core.js (pure); the ranking code is the site's own rankings-core.js.
import { EVENT_ORDER, provisionalRankings, overallRows, eventRows, groupActivity } from './live-core.js';

const ACTIVITY_DAYS = 14;
const ROW_DAYS = 21; // how far back the bot's saved results are read (the WCA publishes results days after a competition)

// Small element helper: text only goes in through textContent / text nodes, never innerHTML.
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return e;
}

const wcaLink = (id, name) => el('a', { href: `https://www.worldcubeassociation.org/persons/${encodeURIComponent(id)}`, target: '_blank', rel: 'noopener noreferrer', text: name });

function change(n, suffix = '') {
  if (!n) return el('span', { class: 'live-move' }, '');
  return el('span', { class: `live-move ${n > 0 ? 'move-up' : 'move-down'}` }, `${n > 0 ? '▲' : '▼'} ${Math.abs(n)}${suffix}`);
}

function table(headers, rows) {
  return el(
    'div',
    { class: 'scroll-table live-table' },
    el('table', {}, el('thead', {}, el('tr', {}, headers.map((h) => el('th', { text: h })))), el('tbody', {}, rows.map((cells) => el('tr', {}, cells.map((c) => el('td', {}, c)))))
  ));
}

export async function initLive(deps = {}) {
  const status = document.getElementById('live-status');
  const say = (text) => {
    if (status) status.textContent = text;
  };
  const slug = new URLSearchParams(location.search).get('list');
  if (!slug) {
    say('Open this page with ?list=<link name of the list>.');
    return;
  }
  say('Loading…');

  // Backend, login and ranking code are loaded here so a problem shows a message instead of a blank page.
  let supabase = deps.supabase;
  let setupAuth = deps.setupAuth;
  let core = deps.core;
  try {
    if (!supabase) {
      const auth = await import('./auth.js');
      supabase = auth.supabase;
      setupAuth = auth.setupAuth;
    }
    if (!core) core = await import('./rankings-core.js');
  } catch (e) {
    console.error(e);
    say('Could not load the live page (login or ranking code).');
    return;
  }
  try {
    if (setupAuth) setupAuth();
  } catch (e) {
    console.warn('Login button unavailable', e);
  }

  // The list (the database decides whether this viewer may see it).
  let list = null;
  for (const args of [{ p_slug: slug }, { slug }]) {
    const { data, error } = await supabase.rpc('get_list_by_slug', args);
    if (!error && data) {
      list = Array.isArray(data) ? data[0] : data;
      if (list) break;
    }
  }
  if (!list || !list.id) {
    say('List not found. If it is private, log in first.');
    return;
  }

  // Official bests as of the last build.
  let rankings;
  try {
    const { data, error } = await supabase.storage.from('list-data').download(`${list.id}/rankings.json`);
    if (error || !data) throw error || new Error('no file');
    rankings = JSON.parse(await data.text());
  } catch (e) {
    console.error(e);
    say('This list has no rankings yet.');
    return;
  }
  const listName = rankings.listName || list.name || slug;
  const title = document.getElementById('live-title');
  if (title) title.textContent = `${listName}: live results`;

  // What the bot saved. If the SQL for it has not been run, only the activity part is empty and the rest still works.
  let rows = [];
  let rowsProblem = '';
  {
    const { data, error } = await supabase.rpc('live_pings_for_list', { p_slug: slug, p_days: ROW_DAYS });
    if (error) {
      console.warn('live_pings_for_list failed', error);
      rowsProblem = 'The live results table could not be read (has the live-site SQL been run?).';
    } else rows = data || [];
  }

  const names = new Map((rankings.people || []).map((p) => [p.wcaId, p.name]));
  const nameOf = (id) => names.get(id) || id;
  const result = provisionalRankings(core, rankings, rows);
  const eventsById = new Map(result.events.map((e) => [e.id, e]));
  const fmt = (eventId, type, value) => core.formatResult(value, eventsById.get(eventId) || { format: 'time' }, type === 'average');
  const typeName = (eventId, type) => (type === 'single' ? 'Single' : ['333bf', '444bf', '555bf', '666', '777', '333fm'].includes(eventId) ? 'Mean' : 'Average');

  const changedBests = [...result.changes.values()].reduce((n, l) => n + l.length, 0);
  say(
    rowsProblem ||
      `Official bests as of ${rankings.generatedAt ? new Date(rankings.generatedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }) : 'the last build'}, ` +
        `plus ${changedBests} new best${changedBests === 1 ? '' : 's'} from ${result.changes.size} ${result.changes.size === 1 ? 'person' : 'people'} that the WCA may not have published yet.`
  );

  // ---- views ----
  const content = document.getElementById('live-content');
  const state = { tab: 'activity', eventId: result.events[0] ? result.events[0].id : '333', type: 'average' };

  function activityView() {
    const groups = groupActivity(rows, nameOf, ACTIVITY_DAYS);
    if (!groups.length) return el('p', { class: 'live-note', text: `Nothing announced in the last ${ACTIVITY_DAYS} days.` });
    return el(
      'div',
      { class: 'live-activity' },
      groups.map((g) =>
        el(
          'section',
          { class: 'live-comp' },
          el('h3', { text: g.competition }),
          g.people.map((p) =>
            el(
              'div',
              { class: 'live-person' },
              el('h4', {}, wcaLink(p.wcaId, p.name)),
              el(
                'ul',
                {},
                p.items.map((i) => {
                  const ev = eventsById.get(i.eventId);
                  const parts = i.entries.map((e) => `${(e.tag === 'PR' ? 'PR' : e.tag)} ${typeName(i.eventId, e.type)} ${fmt(i.eventId, e.type, e.value)}`).join(' + ');
                  const far = i.entries.some((e) => e.far);
                  const solves = i.attempts ? i.attempts.filter((a) => a !== 0).map((a) => fmt(i.eventId, 'single', a)).join(' ') : '';
                  return el('li', {}, `${ev ? ev.name : i.eventId}: ${parts}`, far ? el('strong', { class: 'live-far', text: ' FaR' }) : null, i.round ? ` (${i.round})` : '', solves ? el('span', { class: 'live-solves', text: ` · ${solves}` }) : null);
                })
              )
            )
          )
        )
      )
    );
  }

  function overallView(kind) {
    const rowsOut = overallRows(result, kind, nameOf);
    const isKinch = kind === 'kinch';
    const headers = ['#', 'Name', isKinch ? 'Kinch' : 'Sum of ranks', 'Was', 'Position'];
    return table(
      headers,
      rowsOut.map((r) => [
        String(r.pos),
        el('span', {}, wcaLink(r.wcaId, r.name), result.changes.has(r.wcaId) ? el('span', { class: 'live-new', title: 'Has results the WCA may not have published yet', text: ' •' }) : null),
        isKinch ? r.value.toFixed(2) : String(r.value),
        isKinch ? r.prevValue.toFixed(2) : String(r.prevValue),
        change(r.prevPos - r.pos),
      ])
    );
  }

  function eventsView() {
    const picker = el(
      'div',
      { class: 'live-controls' },
      el(
        'select',
        { id: 'live-event', 'aria-label': 'Event' },
        result.events.map((e) => el('option', { value: e.id, text: e.name, selected: e.id === state.eventId ? true : null }))
      ),
      ['single', 'average'].map((t) => el('button', { type: 'button', class: `csv-btn live-type${state.type === t ? ' active' : ''}`, 'data-type': t, text: t === 'single' ? 'Single' : 'Average' }))
    );
    const ev = eventsById.get(state.eventId);
    let body;
    if (state.type === 'average' && state.eventId === '333mbf') body = el('p', { class: 'live-note', text: 'Multi-Blind has no average.' });
    else {
      const rowsOut = eventRows(result, state.eventId, state.type, nameOf);
      body = rowsOut.length
        ? table(
            ['#', 'Name', 'Result', 'Was', 'Position'],
            rowsOut.map((r) => [
              String(r.rank),
              wcaLink(r.wcaId, r.name),
              fmt(state.eventId, state.type, r.value),
              r.prevValue && r.prevValue !== r.value ? fmt(state.eventId, state.type, r.prevValue) : '',
              r.prevRank == null ? el('span', { class: 'live-move move-up', text: 'new' }) : change(r.prevRank - r.rank),
            ])
          )
        : el('p', { class: 'live-note', text: `Nobody has a ${ev ? ev.name : ''} ${state.type}.` });
    }
    return el('div', {}, picker, body);
  }

  function draw() {
    for (const b of document.querySelectorAll('#live-tabs [data-tab]')) b.classList.toggle('active', b.dataset.tab === state.tab);
    content.replaceChildren(state.tab === 'activity' ? activityView() : state.tab === 'events' ? eventsView() : overallView(state.tab));
    if (state.tab === 'events') {
      content.querySelector('#live-event').addEventListener('change', (e) => {
        state.eventId = e.target.value;
        draw();
      });
      for (const b of content.querySelectorAll('.live-type')) {
        b.addEventListener('click', () => {
          state.type = b.dataset.type;
          draw();
        });
      }
    }
  }
  for (const b of document.querySelectorAll('#live-tabs [data-tab]')) {
    b.addEventListener('click', () => {
      state.tab = b.dataset.tab;
      draw();
    });
  }
  draw();
}
