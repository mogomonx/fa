// Practice timer. Solves are saved in this browser only (localStorage).
// Scrambles are random moves, NOT the official random-state scrambles used at competitions.
const KEY = 'fa-timer-v1';
const EVENTS = { '333': '3x3', '222': '2x2', '444': '4x4', '555': '5x5', '666': '6x6', '777': '7x7', '333oh': '3x3 one-handed', pyram: 'Pyraminx', skewb: 'Skewb', minx: 'Megaminx' };
const HOLD_MS = 300;

const pick = (a) => a[Math.floor(Math.random() * a.length)];

// Random moves where no face repeats without a different axis in between.
function moves(faces, axisOf, length, suffixes) {
  const out = [];
  let axis = null;
  let used = [];
  while (out.length < length) {
    const face = pick(faces);
    if (axisOf(face) === axis && used.includes(face)) continue;
    if (axisOf(face) !== axis) used = [];
    axis = axisOf(face);
    used.push(face);
    out.push(face + pick(suffixes));
  }
  return out;
}

export function scramble(event) {
  const cube = { '222': [2, 9], '333': [3, 20], '333oh': [3, 20], '444': [4, 44], '555': [5, 60], '666': [6, 80], '777': [7, 100] }[event];
  if (cube) {
    const [size, length] = cube;
    let faces = size === 2 ? ['R', 'U', 'F'] : ['R', 'L', 'U', 'D', 'F', 'B'];
    if (size >= 4) faces = faces.concat(size === 4 ? ['Rw', 'Uw', 'Fw'] : faces.map((f) => `${f}w`));
    if (size >= 6) faces = faces.concat((size === 6 ? ['R', 'U', 'F'] : ['R', 'L', 'U', 'D', 'F', 'B']).map((f) => `3${f}w`));
    const axisOf = (f) => ({ R: 0, L: 0, U: 1, D: 1, F: 2, B: 2 })[f.replace(/[3w]/g, '')];
    return moves(faces, axisOf, length, ['', "'", '2']).join(' ');
  }
  if (event === 'minx') {
    return Array.from({ length: 7 }, () => {
      const line = Array.from({ length: 10 }, (_, i) => (i % 2 ? 'D' : 'R') + pick(['++', '--']));
      return `${line.join(' ')} ${pick(['U', "U'"])}`;
    }).join('\n');
  }
  const corners = event === 'skewb' ? ['R', 'L', 'U', 'B'] : ['U', 'L', 'R', 'B'];
  const main = moves(corners, (f) => f, event === 'skewb' ? 9 : 9, ['', "'"]);
  if (event === 'pyram') for (const tip of ['l', 'r', 'b', 'u']) {
    const turn = pick([null, '', "'"]);
    if (turn !== null) main.push(tip + turn);
  }
  return main.join(' ');
}

// A solve is { t: milliseconds, p: '' | '+2' | 'DNF', s: scramble, d: date }.
export const value = (x) => (x.p === 'DNF' ? Infinity : Math.floor(x.t / 10) + (x.p === '+2' ? 200 : 0));

export function format(cs) {
  if (cs === null) return '-';
  if (cs === Infinity) return 'DNF';
  const m = Math.floor(cs / 6000);
  const s = ((cs % 6000) / 100).toFixed(2);
  return m ? `${m}:${s.padStart(5, '0')}` : s;
}

// Average of the last n. Averages of 5 or more drop the best and worst.
export function average(solves, n) {
  if (solves.length < n) return null;
  let v = solves.slice(-n).map(value).sort((a, b) => a - b);
  if (n >= 5) v = v.slice(1, -1);
  return v.includes(Infinity) ? Infinity : Math.round(v.reduce((a, b) => a + b, 0) / v.length);
}

function start() {
  const $ = (id) => document.getElementById(id);
  let data = {};
  let canSave = true;
  try { data = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { canSave = false; }

  let event = EVENTS[data.event] ? data.event : '333';
  let current = '';
  let phase = 'idle'; // idle, holding, ready, running, stopped
  let began = 0;
  let hold = 0;
  let frame = 0;

  const solves = () => ((data.solves ||= {})[event] ||= []);
  const save = () => {
    if (!canSave) return;
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { canSave = false; }
    if (!canSave) $('warning').textContent = 'Could not save. These times will be lost when you close the page.';
  };

  function draw() {
    const list = solves();
    const last = list.at(-1);
    $('time').textContent = last ? format(value(last)) + (last.p === '+2' ? '+' : '') : '0.00';
    const best = list.length ? format(Math.min(...list.map(value))) : '-';
    $('stats').textContent = `Solves ${list.length} | Best ${best} | mo3 ${format(average(list, 3))} | ao5 ${format(average(list, 5))} | ao12 ${format(average(list, 12))}`;
    $('history').replaceChildren(...list.map((x, i) => {
      const li = document.createElement('li');
      li.value = i + 1;
      li.textContent = format(value(x)) + (x.p === '+2' ? '+' : '');
      li.title = x.s;
      return li;
    }).reverse());
    for (const id of ['plus2', 'dnf', 'undo']) $(id).disabled = !last;
  }

  const next = () => { current = scramble(event); $('scramble').textContent = current; };
  const colour = (c) => { $('time').style.color = c; };

  function press() {
    if (phase === 'running') {
      cancelAnimationFrame(frame);
      solves().push({ t: Math.round(performance.now() - began), p: '', s: current, d: new Date().toISOString() });
      phase = 'stopped';
      save(); draw(); next();
    } else if (phase === 'idle') {
      phase = 'holding';
      colour('#e5484d');
      hold = setTimeout(() => { phase = 'ready'; colour('#3ba55c'); $('time').textContent = '0.00'; }, HOLD_MS);
    }
  }

  function release() {
    clearTimeout(hold);
    colour('');
    if (phase === 'ready') {
      phase = 'running';
      began = performance.now();
      const tick = () => {
        $('time').textContent = format(Math.floor((performance.now() - began) / 10));
        frame = requestAnimationFrame(tick);
      };
      tick();
    } else if (phase !== 'running') {
      phase = 'idle';
    }
  }

  // Space starts; any key stops.
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' && phase !== 'running') return;
    e.preventDefault();
    if (!e.repeat) press();
  });
  document.addEventListener('keyup', (e) => {
    if (phase === 'idle') return;
    e.preventDefault();
    if (e.code === 'Space' || phase === 'stopped') release();
  });
  $('pad').addEventListener('pointerdown', (e) => { e.preventDefault(); press(); });
  for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => phase !== 'idle' && release());

  const idle = () => phase === 'idle';
  const penalty = (p) => () => {
    const last = solves().at(-1);
    if (!idle() || !last) return;
    last.p = last.p === p ? '' : p;
    save(); draw();
  };
  $('plus2').addEventListener('click', penalty('+2'));
  $('dnf').addEventListener('click', penalty('DNF'));
  $('undo').addEventListener('click', () => {
    if (!idle() || !confirm('Delete the last solve?')) return;
    solves().pop();
    save(); draw();
  });

  const select = $('event');
  select.append(...Object.entries(EVENTS).map(([id, name]) => new Option(name, id)));
  select.value = event;
  select.addEventListener('change', () => {
    event = data.event = select.value;
    select.blur(); // so space goes to the timer, not the menu
    save(); next(); draw();
  });

  if (!canSave) $('warning').textContent = 'Saved times could not be read, so nothing will be saved this visit.';
  next();
  draw();
}

if (typeof document !== 'undefined') start();
