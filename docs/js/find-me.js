// "Find me" on the world page: who is signed in, and which saved page of a table they are on.
import { loadShard } from './person-shards.js';
import { kinch } from './region-records.js';

let mine = null;
// The signed-in person's WCA ID, or null. Login code is loaded on demand so the page works without it.
export function myWcaId() {
  mine ||= (async () => {
    try {
      const { supabase } = await import('./auth.js');
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return null;
      const { data } = await supabase.from('profiles').select('wca_id').eq('id', session.user.id).maybeSingle();
      return data?.wca_id ?? null;
    } catch {
      return null;
    }
  })();
  return mine;
}

// The page (from 1) of a rankings, Sum of Ranks or Kinch table that lists this person, or null.
// Pages are sorted by (result, total or score, then WCA ID), so only a few need loading.
export async function findPage({ wcaId, view, index, continents, load, folder, path }) {
  const shard = await loadShard(wcaId);
  const person = shard.people[wcaId];
  if (!person) return null;
  const [, iso2, bests] = person;
  const region = view.region;
  const country = iso2?.toLowerCase();
  const rankAt = region === 'world' ? 2 : continents.has(region) ? 3 : 4; // WR, CR or NR
  if (rankAt === 3 && index.continents?.[country] !== region) return null;
  if (rankAt === 4 && country !== region) return null;
  const of = (id) => bests[shard.events.indexOf(id)];
  const i = view.type === 'average' ? 1 : 0;

  let key; // lower comes first
  let keyOf;
  if (view.view === 'rank') {
    key = of(view.event)?.[i];
    keyOf = (row) => [row[4], row[1]];
  } else if (view.view === 'sor') {
    key = index.events.reduce((sum, id) => {
      const count = index.regions[region]?.[id]?.[i] ?? 0;
      return sum + (of(id)?.[i] > 0 ? of(id)[rankAt + i * 3] : count + 1);
    }, 0);
    keyOf = (row) => [row[3], row[0]];
  } else {
    const records = (await load('rank', 'records'))[region];
    const me = Object.fromEntries(index.events.map((id) => [id, [of(id)?.[0], of(id)?.[1]]]));
    const table = kinch([{ code: 'record', bests: records }, { code: 'me', bests: me }], index.events);
    const sum = table.rows.find((r) => r.code === 'me').scores.reduce((a, b) => a + b, 0);
    key = -Math.round((sum / index.events.length) * 100) / 100;
    keyOf = (row) => [-row[3], row[0]];
  }
  if (key === undefined || key === null || (view.view === 'rank' && key <= 0)) return null;

  const first = await load(folder, `${path}/1`);
  const pages = Math.ceil(first.total / index.pageSize);
  let low = 1;
  let high = pages;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const [k, id] = keyOf((await load(folder, `${path}/${mid}`)).rows[0]);
    if (k < key || (k === key && id <= wcaId)) low = mid;
    else high = mid - 1;
  }
  // Check the neighbours too, in case a total or score differs slightly from the build's.
  const idAt = view.view === 'rank' ? 1 : 0;
  for (const n of [low, low - 1, low + 1, low - 2, low + 2]) {
    if (n < 1 || n > pages) continue;
    if ((await load(folder, `${path}/${n}`)).rows.some((row) => row[idAt] === wcaId)) return n;
  }
  return null;
}
