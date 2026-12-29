import { liveMark } from '../live-overlay.js';
import { store } from '../store.js';
import { formatDate, flagEmoji } from '../format.js';
import { nameLink, renderTable } from '../ui.js';
import { eventIcon } from '../icons.js';
import { showProfile } from './profile.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Where each holder set the record, e.g. "Comp A – Final". Ties list each distinct place.
function achievedAt(holders, eventId, type) {
  if (!store.individual) return '…'; // still on its way
  const places = [];
  for (const h of holders) {
    const b = store.individual.breakdowns?.[h.wcaId]?.[eventId]?.[type];
    if (!b) continue;
    const text = [b.competitionName, b.round].filter(Boolean).join(' \u2013 ');
    if (text && !places.includes(text)) places.push(text);
  }
  return places.length ? `<span class="solves-cell">${places.map(esc).join('<br>')}</span>` : '—';
}

export function renderFaRecords() {
  const container = document.getElementById('fa-records-table');
  const table = document.createElement('table');
  table.innerHTML = `<thead><tr>
    <th>Event</th>
    <th>Single record</th>
    <th>Held by</th>
    <th>Achieved at</th>
    <th>Average record</th>
    <th>Held by</th>
    <th>Achieved at</th>
  </tr></thead>`;
  const tbody = document.createElement('tbody');

  for (const event of store.rankings.events) {
    const singleHolders = (event.single || []).filter((r) => r.rank === 1);
    const averageHolders = event.hasAverage ? (event.average || []).filter((r) => r.rank === 1) : [];

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${eventIcon(event.id, event.name)}</td>
      <td>${singleHolders[0] ? singleHolders[0].display + liveMark(singleHolders[0].live) : '—'}</td>
      <td>${singleHolders.map((h) => nameLink(h.wcaId, h.name)).join(', ') || '—'}</td>
      <td>${achievedAt(singleHolders, event.id, 'single')}</td>
      <td>${event.hasAverage ? (averageHolders[0] ? averageHolders[0].display + liveMark(averageHolders[0].live) : '—') : 'N/A'}</td>
      <td>${event.hasAverage ? (averageHolders.map((h) => nameLink(h.wcaId, h.name)).join(', ') || '—') : 'N/A'}</td>
      <td>${event.hasAverage ? achievedAt(averageHolders, event.id, 'average') : 'N/A'}</td>
    `;
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  container.innerHTML = '';
  container.appendChild(table);
}

// Older data says "PR1 Single"; it now shows as a bold "PR Single". PR2/PR3 stay.
function badgeHtml(b) {
  const text = String(b).replace(/^PR1\b/, 'PR');
  return text.startsWith('PR') ? `<strong class="pr-badge">${esc(text)}</strong>` : esc(text);
}

export function renderRecentActivity() {
  const container = document.getElementById('recent-activity-table');
  const note = document.getElementById('recent-activity-note');
  const data = store.recentActivity;
  if (!data) {
    container.innerHTML = '<p class="empty-note">No data yet (needs the full build to have run).</p>';
    return;
  }
  // PRs first, then PR2/PR3 and podiums, each by first name.
  const group = (r) => (r.badges.some((b) => /^PR1?(?!\d)/.test(b)) ? 0 : 1);
  const items = [...(data.items || [])].sort((a, b) => group(a) - group(b) || a.name.localeCompare(b.name) || (b.date || '').localeCompare(a.date || ''));
  note.textContent = `PRs (including PR2 and PR3) and podium finishes in the last ${data.windowDays || 14} days.`;
  if (items.length === 0) {
    container.innerHTML = '<p class="empty-note">Nothing in the last two weeks.</p>';
    return;
  }
  renderTable(container, items, [
    { key: 'date', label: 'Date', value: (r) => formatDate(r.date) },
    { key: 'name', label: 'Name', value: (r) => nameLink(r.wcaId, r.name) },
    {
      key: 'event',
      label: 'Event',
      value: (r) => {
        const ev = store.rankings.events.find((e) => e.id === r.eventId || e.name === r.eventName);
        return eventIcon(ev?.id, r.eventName);
      },
    },
    { key: 'badges', label: 'Achievement', value: (r) => r.badges.map(badgeHtml).join(', ') + (r.live ? liveMark({ isNew: true }) : '') },
    { key: 'comp', label: 'Competition', value: (r) => esc([r.competitionName, r.round].filter(Boolean).join(' \u2013 ')) },
  ]);
}

export function setupProfileSearch() {
  const input = document.getElementById('profile-search');
  const results = document.getElementById('profile-search-results');

  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    results.innerHTML = '';
    if (q.length === 0) return;
    const matches = Array.from(store.people.entries())
      .filter(([, p]) => p.name.toLowerCase().includes(q))
      .slice(0, 8);
    matches.forEach(([wcaId, p]) => {
      const a = document.createElement('a');
      a.href = '#';
      a.className = 'search-result-item';
      a.textContent = `${flagEmoji(p.countryIso2) ? flagEmoji(p.countryIso2) + ' ' : ''}${p.name}`;
      a.addEventListener('click', (e) => {
        e.preventDefault();
        input.value = '';
        results.innerHTML = '';
        showProfile(wcaId);
      });
      results.appendChild(a);
    });
  });
}
