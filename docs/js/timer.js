// Practice timer. Solves are saved in this browser only (localStorage).
// Scrambles come from cubing.js (random-state where the WCA uses it). If it cannot load,
// the random-move scrambles below are used instead and the page says so.
import { setupExtras, rolling } from './timer-stats.js';
import { orient, clock, sq1 } from './timer-events.js';
import { cubeSvg } from './timer-draw.js';
import { setupLayout } from './timer-layout.js';

const KEY = 'fa-timer-v1';
const EVENTS = { '333': '3x3', '222': '2x2', '444': '4x4', '555': '5x5', '666': '6x6', '777': '7x7', '333oh': '3x3 one-handed', pyram: 'Pyraminx', skewb: 'Skewb', minx: 'Megaminx', fto: 'FTO', sq1: 'Square-1', clock: 'Clock', '333bf': '3x3 blindfolded', '444bf': '4x4 blindfolded', '555bf': '5x5 blindfolded', '333fm': 'Fewest moves', '333mbf': 'Multi-blind' };
const SIZE = { '222': 2, '333': 3, '333oh': 3, '444': 4, '555': 5, '666': 6, '777': 7, '333bf': 3, '444bf': 4, '555bf': 5, '333fm': 3, '333mbf': 3 };
let fmc = false; // Fewest Moves results are move counts, stored as moves x 1000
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
  if (event === 'clock') return clock();
  if (event === 'sq1') return sq1();
  const wide = ['', 'Rw', 'Rw2', "Rw'", 'Fw', "Fw'"];
  const top = ['', 'Uw', 'Uw2', "Uw'"];
  if (event === '333bf' || event === '333mbf') return `${scramble('333')} ${orient(wide, top)}`.trim();
  if (event === '444bf') return `${scramble('444')} ${orient(['', 'x', "x'", 'x2', 'z', "z'"], ['', 'y', "y'", 'y2'])}`.trim();
  if (event === '555bf') return `${scramble('555')} ${orient(wide.map((m) => m && `3${m}`), top.map((m) => m && `3${m}`))}`.trim();
  if (event === '333fm') {
    let middle;
    // The middle must not merge with the R' U' F padding on either side.
    do middle = scramble('333').split(' '); while (/^[FB]/.test(middle[0]) || /^[RL]/.test(middle.at(-1)));
    return `R' U' F ${middle.join(' ')} R' U' F`;
  }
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
  if (event === 'fto') {
    const axis = { U: 0, D: 0, F: 1, B: 1, R: 2, BL: 2, L: 3, BR: 3 };
    return moves(Object.keys(axis), (f) => axis[f], 30, ['', "'"]).join(' ');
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
  if (fmc) return cs % 100 ? (cs / 100).toFixed(2) : String(cs / 100);
  const m = Math.floor(cs / 6000);
  const s = ((cs % 6000) / 100).toFixed(2);
  return m ? `${m}:${s.padStart(5, '0')}` : s;
}

// Average of the last n. Averages of 5 or more drop the best and worst.
export function average(solves, n) {
  if (solves.length < n) return null;
  let v = solves.slice(-n).map(value).sort((a, b) => a - b);
  const trim = n >= 5 ? Math.ceil(n * 0.05) : 0; // best and worst 5%
  v = v.slice(trim, n - trim);
  return v.includes(Infinity) ? Infinity : Math.round(v.reduce((a, b) => a + b, 0) / v.length);
}

// "12.34", "1:02.34" or digits only ("1234" is 12.34). Returns milliseconds, or null.
export function parseTime(text) {
  let s = text.trim();
  if (fmc) return /^\d+$/.test(s) && Number(s) > 0 ? Number(s) * 1000 : null;
  if (/^\d+$/.test(s)) {
    const d = s.padStart(3, '0');
    const min = d.slice(0, -4);
    s = `${min ? `${min}:` : ''}${d.slice(-4, -2)}.${d.slice(-2)}`;
  }
  const m = s.match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  const ms = m ? Math.round(((Number(m[1]) || 0) * 60 + Number(m[2])) * 1000) : 0;
  return ms > 0 ? ms : null;
}

function start() {
  const $ = (id) => document.getElementById(id);
  let data = {};
  let canSave = true;
  try { data = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { canSave = false; }

  let event = EVENTS[data.event] ? data.event : '333';
  let scrambles = [];
  let at = 0;
  let picked = null; // the solve being edited; null means the latest
  let inspectFrom = 0;
  let inspectTick = 0;
  let penaltyNow = '';
  let splits = []; // ms from the start to the end of each finished phase
  let warned = 0; // the last inspection warning given, 8 or 12
  let phase = 'idle'; // idle, arming, inspecting, holding, ready, running, stopped
  let began = 0;
  let hold = 0;
  let frame = 0;

  const session = () => (data.current ||= {})[event] || 1;
  const sessions = () => (data.count ||= {})[event] || 1;
  const solves = () => ((data.solves ||= {})[session() === 1 ? event : `${event}|${session()}`] ||= []);
  const shown = (x) => format(value(x)) + (x.p === '+2' ? '+' : '');
  const selected = () => (solves().includes(picked) ? picked : solves().at(-1));
  const save = () => {
    if (!canSave) return;
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { canSave = false; }
    if (!canSave) $('warning').textContent = 'Could not save. These times will be lost when you close the page.';
  };

  function draw() {
    fmc = event === '333fm';
    $('pad').hidden = fmc;
    const manual = data.input === 'manual';
    $('hint').hidden = manual;
    $('typed').hidden = !manual && !fmc;
    $('plus2').hidden = fmc;
    $('cubes-label').hidden = event !== '333mbf';
    $('typed-time').placeholder = fmc ? 'Type your move count, e.g. 28' : 'Type a time, e.g. 1234';
    const list = solves();
    const last = list.at(-1);
    $('time').textContent = last ? shown(last) : '0.00';
    const sel = selected();
    const ao5 = rolling(list, 5);
    const ao12 = rolling(list, 12);
    const cell = (v) => (v === null || v === undefined ? '-' : format(v));
    $('quick').textContent = `ao5: ${cell(ao5.at(-1))}   ao12: ${cell(ao12.at(-1))}`;
    $('history').replaceChildren(...list.map((x, i) => {
      const li = document.createElement('li');
      li.value = i + 1;
      const b = document.createElement('button');
      b.type = 'button';
      b.append(...[shown(x) + (x.c ? ' *' : ''), cell(ao5[i]), cell(ao12[i])].map((t) => Object.assign(document.createElement('span'), { textContent: t })));
      b.title = x.s;
      b.setAttribute('aria-pressed', x === sel);
      b.addEventListener('click', () => { picked = x; b.blur(); draw(); });
      li.append(b);
      return li;
    }).reverse());
    const phases = sel?.ph?.map((ms, i) => format(Math.floor((ms - (sel.ph[i - 1] || 0)) / 10)));
    $('selected').textContent = sel ? `Solve ${list.indexOf(sel) + 1}: ${shown(sel)}. ${phases ? `${/bf$/.test(event) && phases.length === 2 ? `Memo ${phases[0]}, execution ${phases[1]}` : `Phases: ${phases.join(' + ')}`}. ` : ''}${sel.s}` : '';
    $('comment').value = sel?.c || '';
    $('comment').disabled = !sel;
    $('session').replaceChildren(...Array.from({ length: sessions() }, (_, i) => new Option(data.names?.[i ? `${event}|${i + 1}` : event] || `Session ${i + 1}`, i + 1)));
    $('session').value = session();
    render(list);
    for (const id of ['plus2', 'dnf', 'undo']) $(id).disabled = !sel;
  }

  const colour = (c) => { $('time').style.color = c; };
  const showScramble = () => {
    $('scramble').textContent = scrambles[at] || 'Making a scramble…';
    // Multi-blind lists several cubes, so there is no single drawing.
    $('drawing').innerHTML = SIZE[event] && event !== '333mbf' ? cubeSvg(SIZE[event], scrambles[at] || '') : '';
    $('prev').disabled = at === 0;
  };
  const render = setupExtras({ data, event: () => event, session, known: Object.keys(EVENTS), save: () => save(), draw, idle: () => phase === 'idle' });
  let library = null;
  let spare = null; // the next scramble, made early so there is no wait after a solve
  async function official(ev) {
    try {
      library ||= import('../vendor/cubing/scramble.js');
      const { randomScrambleForEvent } = await library;
      return (await randomScrambleForEvent(ev)).toString();
    } catch (error) {
      console.error('Official-style scramble failed', error);
      $('warning').textContent = 'Using random-move scrambles: the scramble library did not load.';
      return scramble(ev);
    }
  }
  async function make(ev, cubes) {
    if (ev !== '333mbf') return official(ev);
    const list = [];
    for (let i = 1; i <= cubes; i++) list.push(`${i}. ${await official('333bf')}`);
    return list.join('\n');
  }
  // An empty string in the list means that scramble is still being made.
  const next = async () => {
    if (at < scrambles.length - 1) { at++; showScramble(); return; }
    if (scrambles.length && !scrambles.at(-1)) return;
    const list = scrambles;
    const i = list.push('') - 1;
    at = i;
    showScramble();
    const ev = event;
    const cubes = Math.min(60, Math.max(2, Number($('cubes').value) || 2));
    const key = `${ev}|${cubes}`;
    const job = spare?.key === key ? spare.job : make(ev, cubes);
    spare = null;
    list[i] = await job;
    if (list !== scrambles) return; // the event changed while waiting
    if (at === i) showScramble();
    spare = { key, job: make(ev, cubes) };
  };
  const add = (t, p, ph) => {
    solves().push({ t, p, s: scrambles[at], d: new Date().toISOString(), ...(ph && { ph }) });
    picked = null;
    save(); draw(); next();
  };

  // WCA inspection: over 15 seconds is +2, over 17 is DNF.
  function inspectStep() {
    const s = (performance.now() - inspectFrom) / 1000;
    penaltyNow = s > 17 ? 'DNF' : s > 15 ? '+2' : '';
    const due = s >= 12 ? 12 : s >= 8 ? 8 : 0;
    if (due > warned) {
      warned = due;
      $('call').textContent = `${due} seconds`;
      $('call').style.color = due === 12 ? '#e5484d' : 'var(--gold)';
      if (data.voice && window.speechSynthesis) speechSynthesis.speak(new SpeechSynthesisUtterance(`${due} seconds`));
    }
    if (phase !== 'ready') $('time').textContent = penaltyNow || String(Math.ceil(15 - s));
    inspectTick = requestAnimationFrame(inspectStep);
  }
  function stopInspection() {
    cancelAnimationFrame(inspectTick);
    inspectFrom = 0;
    warned = 0;
    $('call').textContent = '';
  }

  // Memo and execution are the two phases of a blindfolded solve.
  const phaseName = (i) => (data.phases === 2 && /bf$/.test(event) ? ['Memo', 'Execution'][i] : `Phase ${i + 1} of ${data.phases}`);
  const focus = () => document.body.classList.toggle('focus', !!data.focus && !['idle', 'stopped'].includes(phase));

  function press() {
    if (fmc || (phase === 'idle' && (data.input === 'manual' || !scrambles[at]))) return;
    if (phase === 'running') {
      const elapsed = Math.round(performance.now() - began);
      const phases = data.phases || 1;
      if (splits.length < phases - 1) {
        splits.push(elapsed);
        $('call').style.color = '';
        $('call').textContent = phaseName(splits.length);
        return;
      }
      cancelAnimationFrame(frame);
      phase = 'stopped';
      $('call').textContent = '';
      add(elapsed, penaltyNow, phases > 1 ? [...splits, elapsed] : null);
      penaltyNow = '';
    } else if (phase === 'idle' && data.inspect && !event.endsWith('bf')) {
      phase = 'arming';
    } else if (phase === 'idle' || phase === 'inspecting') {
      phase = 'holding';
      colour('#e5484d');
      hold = setTimeout(() => { phase = 'ready'; colour('#3ba55c'); $('time').textContent = '0.00'; }, HOLD_MS);
    }
  }

  function release() {
    clearTimeout(hold);
    colour('');
    if (phase === 'arming') {
      phase = 'inspecting';
      inspectFrom = performance.now();
      inspectStep();
    } else if (phase === 'ready') {
      stopInspection();
      phase = 'running';
      began = performance.now();
      splits = [];
      if (data.phases > 1) $('call').textContent = phaseName(0);
      const tick = () => {
        $('time').textContent = data.hideTime ? 'Solving' : format(Math.floor((performance.now() - began) / 10));
        frame = requestAnimationFrame(tick);
      };
      tick();
    } else if (phase !== 'running') {
      phase = inspectFrom ? 'inspecting' : 'idle';
    }
  }

  for (const type of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'pointercancel']) {
    window.addEventListener(type, () => queueMicrotask(focus));
  }
  // Space starts; any key stops.
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && inspectFrom) { stopInspection(); clearTimeout(hold); phase = 'idle'; colour(''); draw(); return; }
    if (phase !== 'running' && (e.code !== 'Space' || e.target.closest?.('input, select, button'))) return;
    e.preventDefault();
    if (!e.repeat) press();
  });
  document.addEventListener('keyup', (e) => {
    if (phase === 'idle' || phase === 'inspecting') return;
    e.preventDefault();
    if (e.code === 'Space' || phase === 'stopped') release();
  });
  $('pad').addEventListener('pointerdown', (e) => { e.preventDefault(); press(); });
  for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => phase !== 'idle' && release());

  const idle = () => phase === 'idle';
  const penalty = (p) => () => {
    const sel = selected();
    if (!idle() || !sel) return;
    sel.p = sel.p === p ? '' : p;
    save(); draw();
  };
  $('plus2').addEventListener('click', penalty('+2'));
  $('dnf').addEventListener('click', penalty('DNF'));
  $('undo').addEventListener('click', () => {
    const sel = selected();
    if (!idle() || !sel || !confirm(`Delete ${shown(sel)}?`)) return;
    solves().splice(solves().indexOf(sel), 1);
    save(); draw();
  });
  $('comment').addEventListener('change', () => {
    const sel = selected();
    if (!sel) return;
    sel.c = $('comment').value.trim();
    save(); draw();
  });
  $('typed').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = parseTime($('typed-time').value);
    if (idle() && !scrambles[at]) return;
    if (!idle() || t === null) { $('warning').textContent = fmc ? 'Type a whole number of moves.' : 'Type a time like 12.34 or 1:02.34.'; return; }
    $('warning').textContent = '';
    $('typed-time').value = '';
    add(t, '');
  });
  $('prev').addEventListener('click', () => { if (idle() && at > 0) { at--; showScramble(); } });
  $('next').addEventListener('click', () => { if (idle()) next(); });
  // Shortcuts work only while the timer is idle and nothing is being typed.
  const KEYS = { 2: 'plus2', d: 'dnf', D: 'dnf', Delete: 'undo', Backspace: 'undo', ArrowRight: 'next', ArrowLeft: 'prev' };
  document.addEventListener('keydown', (e) => {
    const button = KEYS[e.key];
    if (!button || !idle() || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, select')) return;
    e.preventDefault();
    if (!$(button).hidden) $(button).click();
  });
  $('phases').append(...Array.from({ length: 10 }, (_, i) => new Option(i ? `${i + 1} phases` : 'No splits', i + 1)));
  $('phases').value = data.phases || 1;
  $('phases').addEventListener('change', () => { data.phases = Number($('phases').value); $('phases').blur(); save(); });
  $('voice').checked = !!data.voice;
  $('voice').addEventListener('change', () => { data.voice = $('voice').checked; $('voice').blur(); save(); });
  $('input').value = data.input || 'keyboard';
  $('input').addEventListener('change', () => { data.input = $('input').value; $('input').blur(); save(); draw(); });
  for (const [id, key] of [['focus', 'focus'], ['hide-time', 'hideTime']]) {
    $(id).checked = !!data[key];
    $(id).addEventListener('change', () => { data[key] = $(id).checked; $(id).blur(); save(); });
  }
  setupLayout();

  $('cubes').addEventListener('change', () => { scrambles = []; at = 0; next(); });
  $('inspect').checked = !!data.inspect;
  $('inspect').addEventListener('change', () => { data.inspect = $('inspect').checked; $('inspect').blur(); save(); });
  $('session').addEventListener('change', () => {
    if (idle()) (data.current ||= {})[event] = Number($('session').value);
    picked = null;
    $('session').blur();
    save(); draw();
  });
  $('new-session').addEventListener('click', () => {
    if (!idle()) return;
    (data.current ||= {})[event] = (data.count ||= {})[event] = sessions() + 1;
    picked = null;
    $('new-session').blur();
    save(); draw();
  });

  const select = $('event');
  select.append(...Object.entries(EVENTS).map(([id, name]) => new Option(name, id)));
  select.value = event;
  select.addEventListener('change', () => {
    event = data.event = select.value;
    select.blur(); // so space goes to the timer, not the menu
    scrambles = []; at = 0; picked = null;
    save(); draw(); next();
  });

  if (!canSave) $('warning').textContent = 'Saved times could not be read, so nothing will be saved this visit.';
  draw();
  next();
}

if (typeof document !== 'undefined') start();
