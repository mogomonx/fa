// Lays the Discord bot's saved WCA Live PRs over a group list's rankings, so positions and
// scores are current before the WCA publishes. Rows and leaderboard entries that changed get
// a `live` field: { isNew, move (places climbed), was (old result or score) }.
import * as core from './rankings-core.js';
import { peopleFromRankings, overlayResults } from './live-core.js';
import { esc } from './ui.js';

// Places are "1 + the number strictly ahead", the same before and after.
function places(list, value, higherIsBetter) {
  // Sorted once, so this stays quick for a whole country.
  const sorted = list.map(value).sort((a, b) => (higherIsBetter ? b - a : a - b));
  const first = new Map();
  sorted.forEach((v, i) => first.has(v) || first.set(v, i + 1));
  return new Map(list.map((row) => [row.wcaId, first.get(value(row))]));
}

export function markList(before, after, value, higherIsBetter, liveIds, format, title) {
  const oldPlace = places(before, value, higherIsBetter);
  const newPlace = places(after, value, higherIsBetter);
  const oldRow = new Map(before.map((r) => [r.wcaId, r]));
  for (const row of after) {
    const old = oldRow.get(row.wcaId);
    const move = old ? oldPlace.get(row.wcaId) - newPlace.get(row.wcaId) : 0;
    const isNew = liveIds.has(row.wcaId);
    // Also marks people who did not compete: their score or total can change because of others.
    const changed = Boolean(old) && format(old) !== format(row);
    if (!move && !isNew && !changed) continue;
    row.live = { title, isNew, move, was: changed ? format(old) : null };
  }
}

export function overlayRankings(rankings, rows) {
  const people = peopleFromRankings(rankings);
  // Keep the official world / continent / country ranks of everything that did not change.
  for (const ev of rankings.events) {
    for (const type of ['single', 'average']) {
      for (const r of ev[type] || []) {
        const rec = people.get(r.wcaId)?.events[ev.id];
        if (rec) rec[`${type}Ranks`] = r.officialRanks;
      }
    }
  }
  const { people: updated, changes } = overlayResults(people, rows);
  if (!changes.size) return null;
  for (const [wcaId, list] of changes) {
    for (const c of list) updated.get(wcaId).events[c.eventId][`${c.type}Ranks`] = null;
  }

  const events = core.activeEvents();
  const built = core.computeRankings([...updated.values()], events);
  const next = { ...rankings, events: built.events, sumOfRanks: built.sumOfRanks, kinch: built.kinch };

  for (const ev of next.events) {
    const oldEvent = rankings.events.find((e) => e.id === ev.id);
    for (const type of ['single', 'average']) {
      const liveIds = new Set([...changes].filter(([, l]) => l.some((c) => c.eventId === ev.id && c.type === type)).map(([id]) => id));
      markList(oldEvent?.[type] || [], ev[type], (r) => r.value, false, liveIds, (r) => r.display);
    }
  }
  const anyLive = new Set(changes.keys());
  markList(rankings.kinch.overall, next.kinch.overall, (r) => r.score, true, anyLive, (r) => r.score.toFixed(2));
  for (const type of ['single', 'average']) {
    markList(rankings.sumOfRanks[type], next.sumOfRanks[type], (r) => r.total, false, anyLive, (r) => String(r.total));
  }
  return { rankings: next, changes };
}

// Returns the same objects when there is nothing live (or it cannot be read).
export async function applyLiveResults(source, data) {
  try {
    const { data: rows, error } = await source.supabase.rpc('live_pings_for_list', { p_slug: source.list.slug, p_days: 21 });
    if (error || !rows?.length) return data;
    const result = overlayRankings(data.rankings, rows);
    if (!result) return data;
    const { rankings, changes } = result;

    const solvesFor = []; // added to individual-rankings.json when it arrives
    const items = [];
    for (const [wcaId, list] of changes) {
      for (const c of list) {
        const row = rows.find((r) => r.wca_id === wcaId && r.event_id === c.eventId && r.type === c.type && r.value === c.to);
        const event = rankings.events.find((e) => e.id === c.eventId);
        if (!row || !event) continue;
        const def = core.activeEvents().find((e) => e.id === c.eventId);
        const show = (v) => core.formatResult(v, def, c.type === 'average');
        solvesFor.push({
          wcaId,
          eventId: c.eventId,
          type: c.type,
          breakdown: {
            competitionName: row.competition_name,
            round: row.round_label,
            solves: Array.isArray(row.attempts) ? row.attempts.filter((v) => v !== 0).map((v) => ({ display: core.formatResult(v, def, false) || (v === -1 ? 'DNF' : 'DNS'), dropped: false })) : null,
          },
        });
        items.push({
          live: true,
          date: String(row.entered_at || row.created_at).slice(0, 10),
          wcaId,
          name: rankings.people.find((p) => p.wcaId === wcaId)?.name || wcaId,
          eventId: c.eventId,
          eventName: event.name,
          badges: [`PR ${c.type === 'single' ? 'Single' : 'Average'} ${show(c.to)}${c.from ? ` (was ${show(c.from)})` : ''}`],
          competitionName: row.competition_name,
          round: row.round_label,
        });
      }
    }
    items.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
    const patchIndividual = (individual) => {
      if (!individual) return individual;
      const breakdowns = { ...(individual.breakdowns || {}) };
      for (const { wcaId, eventId, type, breakdown } of solvesFor) {
        const person = (breakdowns[wcaId] = { ...breakdowns[wcaId] });
        person[eventId] = { ...person[eventId], [type]: breakdown };
      }
      return { ...individual, breakdowns };
    };
    return {
      rankings,
      rows,
      patchIndividual,
      recentActivity: { windowDays: 14, ...data.recentActivity, items: [...items, ...(data.recentActivity?.items || [])] },
    };
  } catch (err) {
    console.warn('Live results unavailable:', err);
    return data;
  }
}

// The small marker: a dot for an unverified result, plus places moved and the old value.
export function liveMark(live) {
  if (!live) return '';
  const title = live.title || 'Live result, not yet verified by WCA';
  const dot = live.isNew ? `<span class="live-dot" title="${title}"></span>` : '';
  const move = live.move ? `<span class="live-move ${live.move > 0 ? 'up' : 'down'}">${live.move > 0 ? '▲' : '▼'}${Math.abs(live.move)}</span>` : '';
  const was = live.was ? `<span class="live-was">was ${esc(live.was)}</span>` : '';
  return dot + move + was;
}
