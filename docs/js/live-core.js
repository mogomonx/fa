// Pure logic for the live page (live.html): no DOM, no imports. The page (live-page.js) passes in what it loaded.
//   rankings: the list's built rankings.json (official bests as of the last build)
//   rows:     what the live bot saved in live_pings for the list (RPC live_pings_for_list)
//   core:     docs/js/rankings-core.js (computeRankings, activeEvents, formatResult)

export const EVENT_ORDER = ['333', '222', '444', '555', '666', '777', '333bf', '333fm', '333oh', 'clock', 'minx', 'pyram', 'skewb', 'sq1', '444bf', '555bf', '333mbf', 'fto'];
const eventIndex = (id) => {
  const i = EVENT_ORDER.indexOf(id);
  return i < 0 ? 999 : i;
};

// People of rankings.json in the shape rankings-core wants: Map(wcaId -> { wcaId, name, countryIso2, events: { id: { single, average } } }).
export function peopleFromRankings(rankings) {
  const people = new Map();
  for (const p of rankings.people || []) {
    people.set(p.wcaId, { wcaId: p.wcaId, name: p.name, countryIso2: p.countryIso2 || null, events: {} });
  }
  for (const ev of rankings.events || []) {
    for (const type of ['single', 'average']) {
      for (const row of ev[type] || []) {
        const p = people.get(row.wcaId);
        if (!p) continue;
        const rec = p.events[ev.id] || (p.events[ev.id] = { single: null, average: null });
        rec[type] = row.value;
      }
    }
  }
  return people;
}

// A copy of the people with the saved live results laid over their official bests (the better one wins).
// changes: Map(wcaId -> [{ eventId, type, from, to }]) for every best that got better.
export function overlayResults(people, rows) {
  const out = new Map();
  for (const [id, p] of people) out.set(id, { ...p, events: JSON.parse(JSON.stringify(p.events)) });
  const changes = new Map();
  for (const r of rows || []) {
    if (!(r.value > 0) || (r.type !== 'single' && r.type !== 'average') || String(r.result_id).startsWith('competition-count:')) continue;
    const p = out.get(r.wca_id);
    if (!p) continue;
    const rec = p.events[r.event_id] || (p.events[r.event_id] = { single: null, average: null });
    const current = rec[r.type];
    if (current > 0 && r.value >= current) continue;
    const list = changes.get(r.wca_id) || [];
    const known = list.find((c) => c.eventId === r.event_id && c.type === r.type);
    if (known) known.to = r.value;
    else list.push({ eventId: r.event_id, type: r.type, from: current > 0 ? current : null, to: r.value });
    changes.set(r.wca_id, list);
    rec[r.type] = r.value;
  }
  return { people: out, changes };
}

// Rankings before (official) and after (with the live results), both from the site's own ranking code.
export function provisionalRankings(core, rankings, rows) {
  const official = peopleFromRankings(rankings);
  const { people, changes } = overlayResults(official, rows);
  const events = core.activeEvents();
  return {
    before: core.computeRankings([...official.values()], events),
    after: core.computeRankings([...people.values()], events),
    changes,
    events,
  };
}

// Competition ranking: 1 + the number of rows strictly ahead.
function positions(list, valueOf, higherIsBetter) {
  const out = new Map();
  for (const row of list) {
    const ahead = list.filter((o) => (higherIsBetter ? valueOf(o) > valueOf(row) : valueOf(o) < valueOf(row))).length;
    out.set(row.wcaId, ahead + 1);
  }
  return out;
}

// kind: 'kinch' | 'sor-single' | 'sor-average'. Rows sorted by the new position:
// { wcaId, name, pos, prevPos, value, prevValue }; a positive pos change is a climb.
export function overallRows(result, kind, nameOf) {
  const pick = (r) =>
    kind === 'kinch'
      ? { list: r.kinch.overall, value: (x) => x.score, higher: true }
      : { list: r.sumOfRanks[kind === 'sor-single' ? 'single' : 'average'], value: (x) => x.total, higher: false };
  const b = pick(result.before);
  const a = pick(result.after);
  const prevPos = positions(b.list, b.value, b.higher);
  const prevValue = new Map(b.list.map((x) => [x.wcaId, b.value(x)]));
  const pos = positions(a.list, a.value, a.higher);
  return a.list
    .map((x) => ({ wcaId: x.wcaId, name: nameOf(x.wcaId), pos: pos.get(x.wcaId), prevPos: prevPos.get(x.wcaId), value: a.value(x), prevValue: prevValue.get(x.wcaId) }))
    .sort((x, y) => x.pos - y.pos || x.name.localeCompare(y.name));
}

// One event and type: { wcaId, name, rank, prevRank, value, prevValue } in the new order.
export function eventRows(result, eventId, type, nameOf) {
  const find = (r) => (r.events.find((e) => e.id === eventId) || {})[type] || [];
  const before = new Map(find(result.before).map((x) => [x.wcaId, x]));
  return find(result.after).map((x) => ({
    wcaId: x.wcaId,
    name: nameOf(x.wcaId),
    rank: x.rank,
    prevRank: before.has(x.wcaId) ? before.get(x.wcaId).rank : null,
    value: x.value,
    prevValue: before.has(x.wcaId) ? before.get(x.wcaId).value : null,
  }));
}

const firstName = (name) => String(name || '').split(' ')[0];

// The announced results (posted rows), grouped by competition (newest first), then by person (first name order), then by
// result: { competition, latest, people: [{ wcaId, name, items: [{ eventId, round, entries: [{ type, value, tag, far }], attempts, when }] }] }
export function groupActivity(rows, nameOf, days) {
  const since = days ? Date.now() - days * 86400000 : 0;
  const comps = new Map();
  for (const r of rows || []) {
    if (!r.posted || !r.wca_id || !(r.value > 0) || String(r.result_id).startsWith('competition-count:')) continue;
    const when = Date.parse(r.entered_at || r.created_at) || 0;
    if (when < since) continue;
    const key = r.competition_id || r.competition_name || '?';
    if (!comps.has(key)) comps.set(key, { competition: r.competition_name || `Competition ${r.competition_id}`, latest: 0, people: new Map() });
    const comp = comps.get(key);
    comp.latest = Math.max(comp.latest, when);
    if (!comp.people.has(r.wca_id)) comp.people.set(r.wca_id, { wcaId: r.wca_id, name: nameOf(r.wca_id), items: new Map() });
    const person = comp.people.get(r.wca_id);
    const itemKey = r.result_id;
    if (!person.items.has(itemKey)) {
      person.items.set(itemKey, { eventId: r.event_id, round: r.round_label || '', entries: [], attempts: Array.isArray(r.attempts) ? r.attempts : null, when });
    }
    person.items.get(itemKey).entries.push({ type: r.type, value: r.value, tag: r.tag, far: !!r.far });
  }
  return [...comps.values()]
    .sort((a, b) => b.latest - a.latest)
    .map((c) => ({
      competition: c.competition,
      latest: c.latest,
      people: [...c.people.values()]
        .map((p) => ({
          wcaId: p.wcaId,
          name: p.name,
          items: [...p.items.values()]
            .map((i) => ({ ...i, entries: i.entries.sort((x, y) => (x.type === 'average' ? 0 : 1) - (y.type === 'average' ? 0 : 1)) }))
            .sort((x, y) => eventIndex(x.eventId) - eventIndex(y.eventId) || x.when - y.when),
        }))
        .sort((x, y) => firstName(x.name).localeCompare(firstName(y.name)) || x.name.localeCompare(y.name)),
    }));
}
