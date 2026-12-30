// Scrambles for the blindfolded events, Fewest Moves, Clock and Square-1.
// Clock is random-state (every dial is random). The rest are random moves.
const rand = (n) => Math.floor(Math.random() * n);
const pick = (a) => a[rand(a.length)];

// Random wide turns that leave the cube in a random orientation.
export const orient = (a, b) => [pick(a), pick(b)].filter(Boolean).join(' ');

export function clock() {
  const dial = (pin) => { const v = rand(12) - 5; return `${pin}${Math.abs(v)}${v < 0 ? '-' : '+'}`; };
  return [...['UR', 'DR', 'DL', 'UL', 'U', 'R', 'D', 'L', 'ALL'].map(dial), 'y2',
    ...['U', 'R', 'D', 'L', 'ALL'].map(dial)].join(' ');
}

// Square-1 as 24 wedges; a corner fills two with the same letter.
// Top is 0 to 11, bottom is 12 to 23. A slash is only allowed if it cuts no corner.
export function sq1(length = 12) {
  let s = [...'011233455677998bbaddcffe'];
  const turn = (layer, n) => layer.map((_, i) => layer[(i + n + 12) % 12]);
  const sliceable = (l) => l[0] !== l[11] && l[5] !== l[6];
  const out = [];
  while (out.length < length) {
    const x = rand(12) - 5;
    const y = rand(12) - 5;
    const top = turn(s.slice(0, 12), x);
    const bottom = turn(s.slice(12), y);
    if ((out.length && !x && !y) || !sliceable(top) || !sliceable(bottom)) continue;
    s = [...top.slice(0, 6), ...bottom.slice(0, 6), ...top.slice(6), ...bottom.slice(6)];
    out.push(`(${x},${y})`);
  }
  return `${out.join(' / ')} /`;
}
