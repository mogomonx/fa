// List-style views of one competition, worked out only from its own results.
import { eventIcon } from './icons.js';
import { formatResultLike, roundLabelFallback } from './format.js';

const SINGLE_MAIN = new Set(['333bf', '444bf', '555bf', '333mbf']);
const SUB = [3, 5, 6, 7, 8, 10, 12, 15, 20, 30, 45, 60, 90, 120, 180, 300];
const pick = { event: '', a: '', b: '', round: '' };

const table = (head, rows) => (rows.length
  ? `<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  : '<p class="empty-note">No results yet.</p>');
const main = (e) => (SINGLE_MAIN.has(e.id) || !e.average.length ? e.single : e.average);

function records(built, who) {
  const best = (list) => (list.length
    ? `<strong>${list[0].display}</strong> ${list.filter((r) => r.rank === 1).map((r) => who(r.wcaId)).join(', ')}` : '—');
  return table(['Event', 'Single', 'Average'], built.events.map((e) => [eventIcon(e.id, e.name), best(e.single), best(e.average)]));
}

function rankings(built, who, type) {
  const e = built.events.find((x) => x.id === pick.event) || built.events[0];
  pick.event = e.id;
  const list = e[type];
  const picker = built.events.map((x) => `<button type="button" class="event-btn${x.id === e.id ? ' active' : ''}" data-event="${x.id}" title="${x.name}">${eventIcon(x.id, x.name, { title: false })}</button>`).join('');
  let clubs = '';
  if (!['333fm', '333mbf'].includes(e.id) && list.length) {
    // The first three round-number barriers anyone got under.
    clubs = SUB.filter((s) => list[0].value < s * 100).slice(0, 3)
      .map((s) => `sub-${s}: ${list.filter((r) => r.value < s * 100).length}`).join(' · ');
  }
  return `<div class="event-picker">${picker}</div><p class="board-note">${clubs}</p>${table(['#', 'Name', 'Result'], list.map((r) => [r.rank, who(r.wcaId), r.display]))}`;
}

function medals(built, who) {
  const count = new Map();
  for (const e of built.events) {
    for (const r of main(e)) {
      if (r.rank > 3) break;
      if (!count.has(r.wcaId)) count.set(r.wcaId, [0, 0, 0]);
      count.get(r.wcaId)[r.rank - 1]++;
    }
  }
  const rows = [...count].sort(([, a], [, b]) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
  return `<p class="board-note">Top 3 by best result across all rounds, so not the official podiums.</p>${table(['Name', '1st', '2nd', '3rd'], rows.map(([id, c]) => [who(id), ...c]))}`;
}

function h2h(built, who, people) {
  const sorted = [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
  pick.a ||= sorted[0].wcaId;
  pick.b ||= (sorted[1] || sorted[0]).wcaId;
  const select = (side) => `<select data-side="${side}">${sorted.map((p) => `<option value="${p.wcaId}"${p.wcaId === pick[side] ? ' selected' : ''}>${p.name.replace(/[&<>]/g, '')}</option>`).join('')}</select>`;
  const wins = [0, 0];
  const rows = [];
  for (const e of built.events) {
    const a = main(e).find((r) => r.wcaId === pick.a);
    const b = main(e).find((r) => r.wcaId === pick.b);
    if (!a && !b) continue;
    const av = a ? a.value : Infinity;
    const bv = b ? b.value : Infinity;
    if (av < bv) wins[0]++;
    if (bv < av) wins[1]++;
    const show = (r, won) => (r ? (won ? `<strong>${r.display}</strong>` : r.display) : '—');
    rows.push([eventIcon(e.id, e.name), show(a, av < bv), show(b, bv < av)]);
  }
  return `<div class="panel-controls">${select('a')} vs ${select('b')}</div><p class="board-note">${wins[0]} – ${wins[1]}</p>${table(['Event', who(pick.a), who(pick.b)], rows)}`;
}

// Earlier rounds have lower numbers.
const ORDER = { h: 1, 0: 1, d: 1, 1: 1, e: 2, 2: 2, g: 3, 3: 3, c: 4, b: 4, f: 4 };

function results(built, who, entries) {
  const e = built.events.find((x) => x.id === pick.event) || built.events[0];
  pick.event = e.id;
  const mine = entries.filter((r) => r.eventId === e.id);
  const rounds = [...new Set(mine.map((r) => String(r.round)))].sort((a, b) => ORDER[a] - ORDER[b]);
  if (!rounds.includes(pick.round)) pick.round = rounds[rounds.length - 1];
  const rows = mine.filter((r) => String(r.round) === pick.round);
  // The official place where there is one, otherwise by average and then single.
  const key = (v) => (v > 0 ? v : Infinity);
  const order = (a, b) => (a.pos && b.pos ? a.pos - b.pos : 0)
    || (SINGLE_MAIN.has(e.id) ? 0 : key(a.average) - key(b.average) || 0) || key(a.single) - key(b.single) || 0;
  rows.sort(order);
  const picker = built.events.map((x) => `<button type="button" class="event-btn${x.id === e.id ? ' active' : ''}" data-event="${x.id}" title="${x.name}">${eventIcon(x.id, x.name, { title: false })}</button>`).join('');
  const buttons = rounds.map((r) => `<button type="button" class="toggle-btn${r === pick.round ? ' active' : ''}" data-round="${r}">${mine.find((m) => String(m.round) === r).roundName || roundLabelFallback(r)}</button>`).join('');
  const body = rows.map((r, i) => [
    r.pos || i + 1, who(r.wcaId),
    (r.attempts || []).filter((v) => v !== 0).map((v) => formatResultLike(v, e, false)).join('&ensp;'),
    formatResultLike(r.single, e, false), `<strong>${formatResultLike(r.average, e, true)}</strong>`,
  ]);
  return `<div class="event-picker">${picker}</div><div class="panel-controls"><div class="toggle">${buttons}</div></div>${table(['#', 'Name', 'Solves', 'Best', 'Average'], body)}`;
}

export const EXTRAS = { records, rankings, results, medals, h2h };

// Event buttons and name dropdowns inside the board.
export function bindExtras(board, redraw) {
  board.addEventListener('click', (e) => {
    const button = e.target.closest('[data-event]');
    if (button) { pick.event = button.dataset.event; redraw(); }
    const round = e.target.closest('[data-round]');
    if (round) { pick.round = round.dataset.round; redraw(); }
  });
  board.addEventListener('change', (e) => {
    if (e.target.dataset.side) { pick[e.target.dataset.side] = e.target.value; redraw(); }
  });
}
