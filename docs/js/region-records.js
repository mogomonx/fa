// Ranks regions (countries, continents or states) against each other using only their records.
// records = [{ code, bests: { eventId: [single, average] } }]. No imports, no DOM.
// Kinch follows rankings-core.js: blindfolded and FMC take the better of single and average,
// Multi-Blind uses (solved - missed) + fraction of the hour left.

const BEST_OF = new Set(['333bf', '444bf', '555bf', '333fm']);

function mbldScore(value) {
  const s = String(value).padStart(10, '0');
  const old = s[0] === '1';
  const solved = old ? 99 - Number(s.slice(1, 3)) : 99 - Number(s.slice(1, 3)) + Number(s.slice(8, 10));
  const missed = old ? Number(s.slice(3, 5)) - solved : Number(s.slice(8, 10));
  const seconds = Number(old ? s.slice(5, 10) : s.slice(3, 8));
  return solved - missed + (seconds === 99999 ? 0 : Math.max(0, (3600 - seconds) / 3600));
}

const valueOf = (r, id, i) => (r.bests[id]?.[i] > 0 ? r.bests[id][i] : null);

// { code: place } for one event; equal records share a place, no record ties after the last.
export function eventPlaces(records, id, i) {
  const have = records.filter((r) => valueOf(r, id, i)).sort((a, b) => valueOf(a, id, i) - valueOf(b, id, i));
  const places = new Map();
  have.forEach((r, n) => {
    const same = n && valueOf(have[n - 1], id, i) === valueOf(r, id, i);
    places.set(r.code, same ? places.get(have[n - 1].code) : n + 1);
  });
  return {
    have: have.map((r) => ({ code: r.code, value: valueOf(r, id, i), place: places.get(r.code) })),
    place: (code) => places.get(code) ?? have.length + 1,
    has: (code) => places.has(code),
  };
}

export function sumOfRanks(records, events, i) {
  const boards = events
    .filter((id) => !(i === 1 && id === '333mbf'))
    .map((id) => ({ id, board: eventPlaces(records, id, i) }))
    .filter((b) => b.board.have.length);
  const rows = records.map((r) => {
    const cells = boards.map((b) => ({ place: b.board.place(r.code), none: !b.board.has(r.code) }));
    return { code: r.code, total: cells.reduce((sum, c) => sum + c.place, 0), cells };
  }).sort((a, b) => a.total - b.total);
  return { events: boards.map((b) => b.id), rows };
}

export function kinch(records, events) {
  const used = [];
  const columns = [];
  for (const id of events) {
    const scoresFor = (i) => {
      const values = records.map((r) => valueOf(r, id, i));
      if (id === '333mbf') {
        const raw = values.map((v) => (v ? mbldScore(v) : 0));
        const top = Math.max(...raw);
        return raw.map((s) => (top > 0 && s > 0 ? (s / top) * 100 : 0));
      }
      const best = Math.min(...values.filter(Boolean));
      return values.map((v) => (v ? (best / v) * 100 : 0));
    };
    if (!records.some((r) => valueOf(r, id, 0) || valueOf(r, id, 1))) continue;
    let scores = scoresFor(id === '333mbf' ? 0 : 1);
    if (BEST_OF.has(id)) {
      const single = scoresFor(0);
      scores = scores.map((s, n) => Math.max(s, single[n]));
    }
    used.push(id);
    columns.push(scores);
  }
  const rows = records.map((r, n) => {
    const scores = columns.map((c) => c[n]);
    return { code: r.code, score: scores.reduce((a, b) => a + b, 0) / (scores.length || 1), scores };
  }).sort((a, b) => b.score - a.score);
  return { events: used, rows };
}
