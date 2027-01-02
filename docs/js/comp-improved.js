// How much each Australian's national Kinch rose at one competition. Before = results from
// competitions that started earlier; after = before plus this one. Both use today's national records.
import { activeEvents, computeRankings } from './rankings-core.js';

const API = 'https://www.worldcubeassociation.org/api/v0';

async function get(path, tries = 4) {
  const res = await fetch(`${API}${path}`);
  if (res.ok) return res.json();
  if ((res.status === 429 || res.status >= 500) && tries > 1) {
    await new Promise((r) => setTimeout(r, 5000));
    return get(path, tries - 1);
  }
  throw new Error(`HTTP ${res.status}`);
}

function keepBest(events, eventId, single, average) {
  const best = (events[eventId] ||= {});
  if (single > 0 && !(best.single <= single)) best.single = single;
  if (average > 0 && !(best.average <= average)) best.average = average;
}

export async function mostImproved(comp, rows, onProgress) {
  const records = (await get('/records')).national_records?.Australia;
  if (!records) throw new Error('national records missing');
  const holder = { wcaId: 'NR', name: 'NR', events: records };

  const ids = [...new Set(rows.filter((r) => r.iso === 'AU' && r.wcaId).map((r) => r.wcaId))];
  const people = [];
  const found = [];
  let failed = 0;
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      try {
        const [results, comps] = await Promise.all([get(`/persons/${id}/results`), get(`/persons/${id}/competitions`)]);
        const earlier = new Set(comps.filter((c) => c.id !== comp.id && c.start_date < comp.start_date).map((c) => c.id));
        const before = {};
        for (const r of results) if (earlier.has(r.competition_id)) keepBest(before, r.event_id, r.best, r.average);
        const after = structuredClone(before);
        const mine = rows.filter((r) => r.wcaId === id);
        for (const r of mine) keepBest(after, r.eventId, r.single, r.average);
        people.push({ wcaId: `b:${id}`, name: id, events: before }, { wcaId: `a:${id}`, name: id, events: after });
        found.push({ wcaId: id, name: mine[0].name, first: !earlier.size });
      } catch {
        failed++;
      }
      onProgress(++done, ids.length);
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  const scores = new Map(computeRankings([holder, ...people], activeEvents()).kinch.overall.map((r) => [r.wcaId, r.score]));
  const list = found.map((p) => {
    const before = scores.get(`b:${p.wcaId}`);
    const after = scores.get(`a:${p.wcaId}`);
    return { ...p, before, after, change: after - before };
  });
  // First-timers start from zero, so they go underneath everyone who had a score to improve.
  list.sort((a, b) => a.first - b.first || b.change - a.change);
  return { list, failed };
}
