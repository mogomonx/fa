// Draws the scrambled state of an NxN cube as an unfolded net (white top, green front).
const FACES = { // normal, right, up, colour, column, row
  U: [[0, 1, 0], [1, 0, 0], [0, 0, -1], '#fff', 1, 0],
  L: [[-1, 0, 0], [0, 0, 1], [0, 1, 0], '#ff8c00', 0, 1],
  F: [[0, 0, 1], [1, 0, 0], [0, 1, 0], '#00a651', 1, 1],
  R: [[1, 0, 0], [0, 0, -1], [0, 1, 0], '#d22', 2, 1],
  B: [[0, 0, -1], [-1, 0, 0], [0, 1, 0], '#06c', 3, 1],
  D: [[0, -1, 0], [1, 0, 0], [0, 0, 1], '#ffd500', 1, 2],
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function stickers(size, scramble) {
  const all = [];
  for (const [n, r, u, colour] of Object.values(FACES)) {
    for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) {
      const p = n.map((v, k) => v * size + r[k] * (2 * i - size + 1) + u[k] * (2 * j - size + 1));
      all.push({ p, n, colour });
    }
  }
  for (const move of scramble.split(/\s+/)) {
    // x, y and z turn the whole cube the same way as R, U and F.
    const whole = move.replace(/^[xyz]/, (a) => `${size}${{ x: 'R', y: 'U', z: 'F' }[a]}w`);
    const m = whole.match(/^(\d)?([ULFRBD])(w)?(2'|['2])?$/);
    if (!m) continue;
    const k = FACES[m[2]][0];
    const width = m[3] ? Number(m[1] || 2) : 1;
    const layer = all.filter((s) => dot(s.p, k) >= size - 2 * width + 1);
    const turns = m[4]?.startsWith('2') ? 2 : m[4] === "'" ? 3 : 1;
    const rotate = (v) => { const c = cross(k, v); return k.map((x, i) => x * dot(k, v) - c[i]); };
    for (let t = 0; t < turns; t++) for (const s of layer) { s.p = rotate(s.p); s.n = rotate(s.n); }
  }
  return all;
}

export function cubeSvg(size, scramble) {
  const cell = 30 / size;
  const squares = stickers(size, scramble).map((s) => {
    const [, r, u, , col, row] = Object.values(FACES).find((f) => dot(f[0], s.n) === 1);
    const x = col * 31 + ((dot(s.p, r) + size - 1) / 2) * cell;
    const y = row * 31 + ((size - 1 - dot(s.p, u)) / 2) * cell;
    return `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${s.colour}" stroke="#000" stroke-width="${cell / 12}"/>`;
  });
  return `<svg viewBox="-1 -1 125 94" role="img" aria-label="Scrambled cube" style="width:100%;max-width:22rem">${squares.join('')}</svg>`;
}
