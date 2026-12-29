// The Misc tables on the world page. The numbers are made by scripts/build-world-stats.py.
import { formatDate, formatResultLike, daysAgo } from './format.js';
import { eventIcon } from './icons.js';

export const STATS = {
  top100: { label: 'Top 100', desc: 'who has the most results within the top 100, for one event or all of them.', event: true, all: true, type: true },
  age: { label: 'Record Age', desc: 'how long the current records have been standing.' },
  streaks: { label: 'PR Streaks', desc: 'competitions in a row with a PR in any event. Top 1,000.', key: 'all/all', mode: true },
  eventstreaks: { label: 'Event Streaks', desc: 'rounds in a row that were each a PR, in one event. Top 1,000.', file: 'streaks', event: true, type: true, mode: true },
  prcounting: { label: 'PR Counting', desc: 'best counting times, in events with an ao5 format. Top 1,000.', event: true, skip: ['333mbf', '333bf', '444bf', '555bf', '666', '777', '333fm'] },
  podiums: { label: 'Podiums & Wins', desc: 'who has won and placed the most. Finals only. Top 1,000.', event: true, all: true },
  subx: { label: 'Sub-X Clubs', desc: 'who has gone under each mark. The fastest 40 are named.', event: true, type: true },
  attendance: { label: 'Attendance', desc: 'who has been to the most competitions. Top 1,000.' },
  h2h: { label: 'Head-to-Head', desc: 'compare up to five people in the events they all have.', tool: true },
  chasing: { label: 'Chasing', desc: 'the person directly above you in each event, in the chosen region.', tool: true, type: true },
  whatif: { label: 'PR What-If', desc: 'try a result and see the national, continental and world rank it would get.', tool: true },
  consistency: { label: 'Consistency', desc: 'smallest standard deviation, 20 or more results. Top 1,000.', event: true, type: true },
};

export const statKey = (stat, event, type, mode) => {
  const s = STATS[stat];
  const key = s.key || (s.type ? `${event}/${type}` : s.event ? event : 'all');
  return s.mode ? `${mode}/${key}` : key;
};

const table = (heads, rows) => rows.length
  ? `<div class="scroll-table"><table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
     <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  : '<p class="empty-note">Nothing to show.</p>';

// `person` turns (wcaId, name, iso2) into a link.
export function statHtml(stat, tables, { event, type, mode }, person, esc) {
  const rows = tables[statKey(stat, event, type, mode)] || [];
  const time = (v, ev = event, kind = type) => formatResultLike(v, { id: ev }, kind === 'average');
  const who = (r) => person(r[0], r[1], r[2]);

  if (stat === 'top100') return table(['#', 'Name', 'Results'], rows.map((r, i) => [i + 1, who(r), r[3]]));
  if (stat === 'streaks' || stat === 'eventstreaks') {
    return table(['#', 'Name', stat === 'streaks' ? 'Competitions' : 'Rounds', 'From', 'To'],
      rows.map((r, i) => [i + 1, who(r), r[3], esc(r[4]), r[5] === null ? 'Current' : esc(r[5])]));
  }
  if (stat === 'prcounting') {
    const solves = (list) => list.map((v) => time(v, event, 'single')).join(', ');
    return table(['#', 'Name', 'PR counting', 'Solves', 'Competition'],
      rows.map((r, i) => [i + 1, who(r), time(r[3], event, 'single'), solves(r[4]), esc(r[5])]));
  }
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
