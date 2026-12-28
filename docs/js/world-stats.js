// The Misc tables on the world page. The numbers are made by scripts/build-world-stats.py.
import { formatDate, formatResultLike, daysAgo } from './format.js';
import { eventIcon } from './icons.js';

export const STATS = {
  top100: { label: 'Top 100', note: 'Most results among the 100 best.', event: true, all: true, type: true },
  age: { label: 'Record Age', note: 'Current records, longest standing first.' },
  podiums: { label: 'Podiums & Wins', note: 'Finals only. Top 200.', event: true, all: true },
  subx: { label: 'Sub-X Clubs', note: 'People who have gone under each mark. The fastest 40 are named.', event: true, type: true },
  attendance: { label: 'Attendance', note: 'Most competitions. Top 200.' },
  consistency: { label: 'Consistency', note: 'Smallest standard deviation, 20 or more results. Top 200.', event: true, type: true },
};

export const statKey = (stat, event, type) =>
  STATS[stat].type ? `${event}/${type}` : STATS[stat].event ? event : 'all';

const table = (heads, rows) => rows.length
  ? `<div class="scroll-table"><table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
     <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  : '<p class="empty-note">Nothing to show.</p>';

// `person` turns (wcaId, name, iso2) into a link.
export function statHtml(stat, tables, event, type, person, esc) {
  const rows = tables[statKey(stat, event, type)] || [];
  const time = (v, ev = event, kind = type) => formatResultLike(v, { id: ev }, kind === 'average');
  const who = (r) => person(r[0], r[1], r[2]);

  if (stat === 'top100') return table(['#', 'Name', 'Results'], rows.map((r, i) => [i + 1, who(r), r[3]]));
  if (stat === 'age') {
    return table(['Event', 'Type', 'Holder', 'Result', 'Standing since', 'Competition'], rows.map((r) => [
      eventIcon(r[3], r[3]), r[4] === 'single' ? 'Single' : 'Average', who(r), time(r[5], r[3], r[4]),
      r[6] ? `${formatDate(r[6])} (${daysAgo(r[6])}d)` : '—', esc(r[7]),
    ]));
  }
  if (stat === 'podiums') return table(['#', 'Name', 'Wins', '2nd', '3rd', 'Podiums'], rows.map((r, i) => [i + 1, who(r), r[3], r[4], r[5], r[6]]));
  if (stat === 'attendance') return table(['#', 'Name', 'Competitions', 'Rounds', 'Solves'], rows.map((r, i) => [i + 1, who(r), r[3], r[4], r[5]]));
  if (stat === 'consistency') {
    return table(['#', 'Name', 'Results counted', 'Std. deviation'], rows.map((r, i) => [i + 1, who(r), r[3], time(r[4])]));
  }
  // Sub-X: the file lists the largest mark first.
  if (!rows.length) return '<p class="empty-note">Nobody yet.</p>';
  return rows.map(([mark, count, members]) => {
    const limit = mark < 60 ? mark : `${Math.floor(mark / 60)}:${String(mark % 60).padStart(2, '0')}`;
    return `<h3>Sub-${limit} <span class="dim">(${count.toLocaleString('en-AU')})</span></h3>
      <p>${members.map((m) => `${who(m)} <span class="dim">${time(m[3])}</span>`).join(' · ')}</p>`;
  }).join('');
}
