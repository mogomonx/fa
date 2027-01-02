// "Best ranks": the highest place each person has ever held, replaying results by date.
// No imports, no DOM. Places are 1 + the number of people strictly ahead.

// entries: [{ wcaId, eventId, date, single, average }]. Returns Map(wcaId -> { now, peak, date }).
export function peakRanks(entries, eventId, type, until = null) {
  const days = new Map();
  for (const e of entries) {
    if (e.eventId !== eventId || !e.date || !(e[type] > 0) || (until && e.date > until)) continue;
    if (!days.has(e.date)) days.set(e.date, []);
    days.get(e.date).push(e);
  }
  const values = []; // everyone's current best, sorted
  const current = new Map();
  const out = new Map();
  const below = (v) => {
    let lo = 0;
    let hi = values.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (values[m] < v) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  for (const date of [...days.keys()].sort()) {
    // The whole day goes in before anyone is placed. Only an improvement can raise a place.
    const improved = new Set();
    for (const e of days.get(date)) {
      const old = current.get(e.wcaId);
      const v = e[type];
      if (old <= v) continue;
      if (old !== undefined) values.splice(below(old), 1);
      values.splice(below(v), 0, v);
      current.set(e.wcaId, v);
      improved.add(e.wcaId);
    }
    for (const id of improved) {
      const place = below(current.get(id)) + 1;
      if (!out.has(id) || place < out.get(id).peak) out.set(id, { peak: place, date });
    }
  }
  for (const [id, row] of out) row.now = below(current.get(id)) + 1;
  return out;
}
