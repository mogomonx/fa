// One person's full results, read from the shared files the build makes
// (scripts/build-person-shards.py): pages/<cc>/people/<shard>.json.gz on R2.
import { fetchPage } from './country-pages.js';

const SHARDS = 128; // KEEP IN SYNC with build-person-shards.py

// FNV-1a, the same as shard_of() in build-person-shards.py.
export function shardOf(wcaId) {
  let h = 2166136261;
  for (let i = 0; i < wcaId.length; i++) h = Math.imul(h ^ wcaId.charCodeAt(i), 16777619) >>> 0;
  return h % SHARDS;
}

// Turns a person's compact rows into the same entries full-results.json holds.
export function entriesFor(shard, wcaId, name) {
  return (shard.people[wcaId] || []).map(([eventId, competitionId, round, pos, single, average, attempts]) => {
    const [competitionName, date] = shard.competitions[competitionId] || [competitionId, null];
    const [roundName, roundRank] = shard.rounds[round] || [null, null];
    return { wcaId, name, eventId, competitionId, competitionName, date, round, roundName, roundRank, pos, single, average, attempts };
  });
}

const cache = new Map();

export async function loadPerson(countryIso2, wcaId, name) {
  const n = shardOf(wcaId);
  const key = `${countryIso2}/${n}`;
  if (!cache.has(key)) {
    const request = fetchPage(countryIso2, `people/${n}`);
    request.catch(() => cache.delete(key)); // a failed load can be tried again
    cache.set(key, request);
  }
  return entriesFor(await cache.get(key), wcaId, name);
}
