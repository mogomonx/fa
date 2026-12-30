// Sessions, import/export, averages, personal best history, graph and target.
import { value, format, parseTime, average } from './timer.js';

export const SIZES = [3, 5, 12, 25, 50, 100, 200, 500, 1000];
const label = (n) => (n === 1 ? 'single' : n === 3 ? 'mo3' : `ao${n}`);
export const keyOf = (ev, n) => (n === 1 ? ev : `${ev}|${n}`);

// The average of the last n at every point (null until there are n solves).
export function rolling(list, n) {
  if (n === 1) return list.map(value);
  return list.map((_, i) => (i + 1 < n ? null : average(list.slice(i + 1 - n, i + 1), n)));
}

// Adds solves as a session, reusing an empty first session and skipping ones already saved.
export function addSession(data, ev, name, solves) {
  data.solves ||= {};
  const count = (data.count ||= {})[ev] || 1;
  const id = (x) => `${x.d}|${x.t}`;
  const have = new Set();
  for (let i = 1; i <= count; i++) (data.solves[keyOf(ev, i)] || []).forEach((x) => have.add(id(x)));
  const fresh = solves.filter((x) => !have.has(id(x)));
  if (!fresh.length) return 0;
  const n = count === 1 && !data.solves[ev]?.length ? 1 : count + 1;
  data.count[ev] = n;
  data.solves[keyOf(ev, n)] = fresh;
  if (name) (data.names ||= {})[keyOf(ev, n)] = String(name);
  return fresh.length;
}

export function removeSession(data, ev, n) {
  const count = (data.count ||= {})[ev] || 1;
  data.solves ||= {};
  data.names ||= {};
  for (let i = n; i <= count; i++) for (const map of [data.solves, data.names]) {
    const after = i < count ? map[keyOf(ev, i + 1)] : undefined;
    if (after === undefined) delete map[keyOf(ev, i)];
    else map[keyOf(ev, i)] = after;
  }
  data.count[ev] = Math.max(1, count - 1);
  (data.current ||= {})[ev] = Math.min(n, data.count[ev]);
}

const CS_TYPES = { '': '333', '333': '333', '222so': '222', '444wca': '444', '555wca': '555', '666wca': '666', '777wca': '777', '333oh': '333oh', pyrso: 'pyram', skbso: 'skewb', mgmp: 'minx', sqrs: 'sq1', clkwca: 'clock', '333ni': '333bf', '444bld': '444bf', '555bld': '555bf', '333fm': '333fm', r3ni: '333mbf' };

// Reads a backup from this timer or a csTimer export. Returns how many solves were added.
export function importText(data, text, fallback, known) {
  const file = JSON.parse(text);
  let added = 0;
  if (file.solves) {
    for (const [key, list] of Object.entries(file.solves)) {
      const ev = key.split('|')[0];
      if (known.includes(ev) && Array.isArray(list)) added += addSession(data, ev, file.names?.[key], list);
    }
    return added;
  }
  const info = JSON.parse(file.properties?.sessionData || '{}');
  for (const [key, list] of Object.entries(file)) {
    const id = key.match(/^session(\d+)$/)?.[1];
    if (!id || !Array.isArray(list) || !list.length) continue;
    const type = info[id]?.opt?.scrType || '';
    const ev = CS_TYPES[type] || fallback;
    added += addSession(data, ev, `csTimer ${info[id]?.name ?? id}`, list.map(([time, s, c, when]) => ({
      t: time[1], p: time[0] === -1 ? 'DNF' : time[0] > 0 ? '+2' : '', s: s || '', c: c || '',
      d: new Date((when || 0) * 1000).toISOString(),
    })));
  }
  return added;
}

export function setupExtras({ data, event, session, known, save, draw, idle }) {
  const $ = (id) => document.getElementById(id);
  const say = (text) => { $('warning').textContent = text; };
  const key = () => keyOf(event(), session());
  const target = () => (data.targets ||= {})[key()] || null;

  $('rename').addEventListener('click', () => {
    if (!idle()) return;
    const name = prompt('Session name', (data.names ||= {})[key()] || `Session ${session()}`);
    if (name === null) return;
    data.names[key()] = name.trim();
    save(); draw();
  });
  $('delete-session').addEventListener('click', () => {
    if (!idle() || !confirm('Delete this session and all its times? Export a backup first if unsure.')) return;
    removeSession(data, event(), session());
    save(); draw();
  });
  $('export').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    a.download = `tile-timer-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('import').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file || !idle()) return;
    try {
      const added = importText(data, await file.text(), event(), known);
      save(); draw();
      say(`Added ${added} solves. Check the event and session menus.`);
    } catch { say('That file could not be read. Use a timer backup or a csTimer export.'); }
    e.target.value = '';
  });
  $('target').addEventListener('change', () => {
    (data.targets ||= {})[key()] = parseTime($('target').value);
    save(); draw();
  });
  $('pb-size').append(...[1, 5, 12, 50, 100].map((n) => new Option(label(n), n)));
  $('pb-size').addEventListener('change', () => { $('pb-size').blur(); draw(); });

  return function render(list) {
    const goal = target() === null ? null : Math.floor(target() / 10);
    $('target').value = goal === null ? '' : format(goal);
    const under = list.filter((x) => goal !== null && value(x) < goal).length;
    $('stats').textContent = `Solves ${list.length}${goal === null ? '' : ` | Under target ${under}`}`;

    const rows = [1, ...SIZES].filter((n) => list.length >= n).map((n) => {
      const all = rolling(list, n);
      const best = Math.min(...all.filter((v) => v !== null));
      const tr = document.createElement('tr');
      for (const text of [label(n), format(all.at(-1)), format(best)]) tr.insertCell().textContent = text;
      return tr;
    });
    $('averages').replaceChildren(...rows);

    const size = Number($('pb-size').value) || 1;
    let record = Infinity;
    const history = [];
    rolling(list, size).forEach((v, i) => {
      if (v === null || v >= record) return;
      record = v;
      const li = document.createElement('li');
      li.textContent = `${format(v)} (solve ${i + 1}, ${new Date(list[i].d).toLocaleDateString()})`;
      history.push(li);
    });
    $('pbs').replaceChildren(...history.reverse());

    // Graph of the last 200 solves: dots are singles, lines are ao5 and ao12.
    const from = Math.max(0, list.length - 200);
    const lines = [1, 5, 12].map((n) => rolling(list, n).slice(from));
    const finite = lines.flat().concat(goal).filter((v) => Number.isFinite(v) && v !== null);
    const lo = Math.min(...finite);
    const span = Math.max(...finite) - lo || 1;
    const x = (i) => (lines[0].length > 1 ? (i / (lines[0].length - 1)) * 590 + 5 : 300);
    const y = (v) => 195 - ((v - lo) / span) * 190;
    const points = (l) => l.map((v, i) => (Number.isFinite(v) && v !== null ? `${x(i)},${y(v)}` : '')).join(' ');
    $('graph').innerHTML = !finite.length ? '' : lines[0].map((v, i) => (Number.isFinite(v) ? `<circle cx="${x(i)}" cy="${y(v)}" r="2.5" fill="var(--text-dim)"/>` : '')).join('')
      + `<polyline points="${points(lines[1])}" fill="none" stroke="var(--accent)" stroke-width="2"/>`
      + `<polyline points="${points(lines[2])}" fill="none" stroke="var(--gold)" stroke-width="2"/>`
      + (goal === null ? '' : `<line x1="0" x2="600" y1="${y(goal)}" y2="${y(goal)}" stroke="var(--text)" stroke-dasharray="6 6"/>`);
  };
}
