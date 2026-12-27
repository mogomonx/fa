import { store, state } from './store.js';
import { eventIcon } from './icons.js';
import { ensureData } from './data.js';

// ---------- Escaping ----------

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

// Turns text into something safe to put inside HTML (text or a quoted attribute).
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC_MAP[c]);

// ---------- Big tables: draw the first rows, reveal the rest on demand ----------
// Scopes with thousands of people (country pages) would build tens of thousands of rows
// at once. renderTable and renderDetailedTable draw PAGE_ROWS rows and add a
// "Show more / Show all" bar under the table. Every other list keeps drawing everything.
// To page state lists too, change pageSize() (e.g. return 250 for kind 'state').
// CSV export calls container.__showAll() first, so an export always has every row.
const PAGE_ROWS = 250;

function pageSize() {
  return store.listKind === 'country' ? PAGE_ROWS : Infinity;
}

// draw(to) must draw the rows not yet drawn, up to index `to` (exclusive).
// container.__position marks tables whose first column is numbered by addPositionColumn().
// rows.fullLength (prepared country pages) means only the first rows are here: asking for
// more fetches everyone, which redraws the table, and then reveals what was asked for.
function paginate(container, rows, draw) {
  const limit = pageSize();
  const total = rows.length;
  const full = Math.max(total, rows.fullLength || 0);
  let shown = Math.min(total, limit);
  draw(shown);
  container.__loadFull = full > total ? () => ensureData(['fullRankings']) : null;
  if (full <= shown) return;

  const bar = document.createElement('div');
  bar.className = 'more-bar';
  const note = document.createElement('span');
  note.className = 'board-note';
  const moreBtn = document.createElement('button');
  moreBtn.type = 'button';
  moreBtn.className = 'csv-btn';
  moreBtn.textContent = `Show ${limit} more`;
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = 'csv-btn';
  allBtn.textContent = 'Show all';
  bar.append(note, moreBtn, allBtn);

  const sync = () => {
    if (shown >= full) bar.remove();
    else note.textContent = `Showing ${shown.toLocaleString()} of ${full.toLocaleString()}`;
  };
  const reveal = (to) => {
    to = Math.min(total, to);
    if (to <= shown) return;
    shown = to;
    draw(shown);
    if (container.__position) addPositionColumn(container.id);
    sync();
  };
  const ask = (to) => {
    if (!container.__loadFull) {
      reveal(to);
      return;
    }
    note.textContent = 'Loading everyone…';
    container.__loadFull()
      .then(() => container.__reveal?.(to))
      .catch((err) => {
        console.warn('Could not load the rest:', err);
        note.textContent = 'Could not load the rest. Try again.';
      });
  };

  moreBtn.addEventListener('click', () => ask(shown + limit));
  allBtn.addEventListener('click', () => ask(Infinity));
  container.__reveal = reveal;
  container.__showAll = () => reveal(total);
  container.appendChild(bar);
  sync();
}

// ---------- Links & table helpers ----------

// Both arguments are plain text and are escaped here. Callers must NOT escape
// them first (that would show "&amp;" on screen).
export function nameLink(wcaId, name) {
  return `<a href="#" class="name-link" data-wcaid="${esc(wcaId)}">${esc(name)}</a>`;
}

export function medalRowClass(rank) {
  if (rank === 1) return 'rank-1';
  if (rank === 2) return 'rank-2';
  if (rank === 3) return 'rank-3';
  return '';
}

export function renderTable(container, rows, columns) {
  container.__position = false;
  container.__showAll = null;
  container.__reveal = null;
  container.__loadFull = null;
  if (!rows || rows.length === 0) {
    container.innerHTML = '<p class="empty-note">No results yet.</p>';
    return;
  }
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  thead.innerHTML = `<tr>${columns.map((c) => `<th>${c.label}</th>`).join('')}</tr>`;
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);

  const wrap = document.createElement('div');
  wrap.className = 'scroll-table';
  wrap.appendChild(table);
  container.innerHTML = '';
  container.appendChild(wrap);

  let drawn = 0;
  paginate(container, rows, (to) => {
    const frag = document.createDocumentFragment();
    for (; drawn < to; drawn++) {
      const row = rows[drawn];
      const tr = document.createElement('tr');
      if (row.rank) tr.className = medalRowClass(row.rank);
      tr.innerHTML = columns
        .map((c) => `<td class="${c.key === 'rank' ? 'rank-cell' : ''}">${c.value(row)}</td>`)
        .join('');
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
  });
}

// Numbers the first column 1, 2, 3 ... (and gives the top three their medal colours).
// Remembers it on the container, so rows revealed later by "Show more" are numbered too.
export function addPositionColumn(containerId) {
  const container = document.getElementById(containerId);
  if (container) container.__position = true;
  document.querySelectorAll(`#${containerId} tbody tr`).forEach((tr, i) => {
    const firstCell = tr.querySelector('td');
    if (firstCell) firstCell.textContent = i + 1;
    const cls = medalRowClass(i + 1);
    if (cls) tr.classList.add(cls);
  });
}

function eventColumnsFor(rows) {
  if (!rows || rows.length === 0) return [];
  const presentIds = Object.keys(rows[0].components);
  return store.rankings.events.filter((e) => presentIds.includes(e.id));
}

// Generic "detailed" (per-event breakdown) table, used by Sum of Ranks,
// Kinch, Top 100, and FAR counts -- anything shaped like
// {wcaId, name, total (or score), components: {eventId: ...}}.
export function renderDetailedTable(container, rows, totalKey, totalLabel, formatCell, formatTotal) {
  container.__position = false;
  container.__showAll = null;
  container.__reveal = null;
  container.__loadFull = null;
  if (!rows || rows.length === 0) {
    container.innerHTML = '<p class="empty-note">No results yet.</p>';
    return;
  }
  const eventCols = eventColumnsFor(rows);

  const table = document.createElement('table');
  const thead = document.createElement('thead');
  thead.innerHTML = `<tr>
    <th>#</th>
    <th class="name-header">Name</th>
    ${eventCols.map((e) => `<th>${eventIcon(e.id, e.name)}</th>`).join('')}
    <th>${totalLabel}</th>
  </tr>`;
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);

  container.innerHTML = '';
  container.appendChild(table);

  let drawn = 0;
  paginate(container, rows, (to) => {
    const frag = document.createDocumentFragment();
    for (; drawn < to; drawn++) {
      const row = rows[drawn];
      const tr = document.createElement('tr');
      const cls = medalRowClass(drawn + 1);
      if (cls) tr.className = cls;
      const cells = eventCols.map((e) => `<td>${formatCell(row.components[e.id])}</td>`).join('');
      tr.innerHTML = `<td class="rank-cell">${drawn + 1}</td><td class="name-cell">${nameLink(row.wcaId, row.name)}</td>${cells}<td><strong>${formatTotal(row[totalKey])}</strong></td>`;
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
  });
}

// ---------- Event pickers ----------

// Builds a row of event-icon buttons inside <div class="event-picker" id="...">.
// Add data-all="true" to the div for a leading "All" button (value '').
// Sets state[stateKey]; safe to call repeatedly (time travel keeps the selection).
export function populateEventSelect(pickerId, events, stateKey, onChange) {
  const picker = document.getElementById(pickerId);
  if (!picker || !events) return;
  const hasAll = picker.dataset.all === 'true';
  const ids = events.map((e) => e.id);
  let current = picker.dataset.value;
  if (current === undefined || !(ids.includes(current) || (hasAll && current === ''))) {
    current = hasAll ? '' : ids[0] || '';
  }
  picker.dataset.value = current;
  picker.innerHTML = '';

  const addBtn = (value, html, label) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'event-btn' + (value === current ? ' active' : '');
    b.title = label;
    b.setAttribute('aria-label', label);
    b.innerHTML = html;
    b.onclick = () => {
      picker.dataset.value = value;
      state[stateKey] = value;
      picker.querySelectorAll('.event-btn').forEach((x) => x.classList.toggle('active', x === b));
      onChange();
    };
    picker.appendChild(b);
  };
  if (hasAll) addBtn('', 'All', 'All events');
  events.forEach((e) => addBtn(e.id, eventIcon(e.id, e.name, { title: false }), e.name));
  state[stateKey] = current;
}

// ---------- Toggles, tabs, subtabs ----------

export function setupToggle(id, attr, onChange) {
  const el = document.getElementById(id);
  if (!el) return;
  el.querySelectorAll('.toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      el.querySelectorAll('.toggle-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      onChange(btn.dataset[attr]);
    });
  });
}

// ---------- Side menu ----------

export function closeSideMenu() {
  document.body.classList.remove('menu-open');
  const toggle = document.getElementById('menu-toggle');
  if (toggle) {
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'Open menu');
  }
}

export function setupSideMenu() {
  const toggle = document.getElementById('menu-toggle');
  const backdrop = document.getElementById('menu-backdrop');
  if (!toggle) return;
  toggle.addEventListener('click', () => {
    const open = document.body.classList.toggle('menu-open');
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  });
  if (backdrop) backdrop.addEventListener('click', closeSideMenu);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSideMenu();
  });
}

// Shows a top-level panel. Optional `subtab` jumps to a subtab inside it
// (e.g. showPanel('misc', 'history')). Every button with a matching
// data-tab (side menu + header buttons) gets highlighted.
export function showPanel(tabName, subtab) {
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
  if (subtab) {
    const subBtn = document.querySelector(`#tab-${tabName} .subtab-btn[data-subtab="${subtab}"]`);
    if (subBtn) subBtn.click();
  }
  closeSideMenu();
}

export function setupTabs() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => showPanel(btn.dataset.tab));
  });
}

export function setupSubtabs(containerId) {
  const container = document.getElementById(containerId);
  container.querySelectorAll('.subtab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      container.querySelectorAll('.subtab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const parentSection = container.closest('.tab-panel');
      parentSection.querySelectorAll(':scope > .subtab-panel').forEach((p) => p.classList.remove('active'));
      const panel = document.getElementById(`subtab-${btn.dataset.subtab}`);
      if (panel) panel.classList.add('active');
    });
  });
}

export function setupHomeLinks() {
  document.querySelectorAll('.home-link[data-tab]').forEach((link) => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      showPanel(link.dataset.tab, link.dataset.subtab);
    });
  });
}

// ---------- CSV export ----------

// Spreadsheet programs run a cell that starts with = @ (or + / - followed by a
// letter) as a formula, so a hostile name could do things on the reader's
// computer. A leading apostrophe makes the cell plain text. Plain numbers
// such as "+1.23" or "-2:05.11" are left alone.
function csvCell(text) {
  let t = String(text).trim();
  if (/^[=@\t\r]/.test(t) || /^[+-][^\d.]/.test(t)) t = `'${t}`;
  return `"${t.replace(/"/g, '""')}"`;
}

function tableContainerToCsv(containerId) {
  // A paged table only has its first rows on screen: draw the rest before reading it.
  const container = document.getElementById(containerId);
  if (container && typeof container.__showAll === 'function') container.__showAll();
  const table = document.querySelector(`#${containerId} table`);
  if (!table) return null;
  return Array.from(table.querySelectorAll('tr'))
    .map((tr) =>
      Array.from(tr.children)
        .map((td) => csvCell(td.textContent))
        .join(',')
    )
    .join('\n');
}

export function downloadCsv(containerId, filename) {
  // A cut table has to fetch everyone first, or the export would stop at the top rows.
  const loadFull = document.getElementById(containerId)?.__loadFull;
  if (loadFull) {
    loadFull()
      .then(() => downloadCsv(containerId, filename))
      .catch((err) => console.warn('Could not load the rest for the export:', err));
    return;
  }
  const csv = tableContainerToCsv(containerId);
  if (!csv) return;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function setupCsvButtons() {
  document.querySelectorAll('.csv-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      downloadCsv(btn.dataset.container, btn.dataset.filename || 'export.csv');
    });
  });
}
