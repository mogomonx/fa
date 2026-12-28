// One person's full results, read from the shared files the build makes for everyone
// (scripts/build-world-profiles.py): pages/people/<shard>.json.gz on R2.
import { fetchPage } from './country-pages.js';

const SHARDS = 4096; // KEEP IN SYNC with build-world-profiles.py

// FNV-1a, the same as shard_of() in build-world-profiles.py.
export function shardOf(wcaId) {
  let h = 2166136261;
  for (let i = 0; i < wcaId.length; i++) h = Math.imul(h ^ wcaId.charCodeAt(i), 16777619) >>> 0;
  return h % SHARDS;
}

// Turns a person's compact rows into the same entries full-results.json holds.
// `name` is the name the page shows for them; without one, the official name is used.
export function entriesFor(shard, wcaId, name) {
  const person = shard.people[wcaId];
  if (!person) return [];
  const [officialName, , , rows] = person;
  return rows.map(([event, competitionId, round, pos, single, average, attempts]) => {
    const [competitionName, date] = shard.competitions[competitionId] || [competitionId, null];
    const [roundName, roundRank] = shard.rounds[round] || [null, null];
    return {
      wcaId, name: name || officialName, eventId: shard.events[event],
      competitionId, competitionName, date, round, roundName, roundRank, pos, single, average, attempts,
    };
  });
}

const cache = new Map();

// The whole shared file holding this person (their official ranks are in it too).
export function loadShard(wcaId) {
  const n = shardOf(wcaId);
  if (!cache.has(n)) {
    const request = fetchPage('people', String(n)); // fetches pages/people/<n>.json.gz
    request.catch(() => cache.delete(n)); // a failed load can be tried again
    cache.set(n, request);
  }
  return cache.get(n);
}

export async function loadPerson(wcaId, name) {
  return entriesFor(await loadShard(wcaId), wcaId, name);
}
