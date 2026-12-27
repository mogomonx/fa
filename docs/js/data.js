// Which data files this page has, and fetching the rest when something needs them.
// Only rankings.json is downloaded up front. Every other file is fetched the first time
// a tab or profile uses it. main.js supplies the loader; it puts the result in `store`.

let loader = null;
const loaded = new Set();
const pending = new Map();

// Everything a profile page reads.
export const PROFILE_DATA = ['individual', 'historical', 'fullResults', 'rolling', 'upcoming'];
export const ALL_DATA = [...PROFILE_DATA, 'streaks'];

export function setLoader(fn) {
  loader = fn;
}

// For data that is already in the store (country pages and instant lists).
export function markLoaded(keys) {
  for (const key of keys) loaded.add(key);
}

export function hasData(keys) {
  return keys.every((key) => loaded.has(key));
}

function one(key) {
  if (loaded.has(key)) return Promise.resolve();
  if (!pending.has(key)) {
    pending.set(
      key,
      Promise.resolve()
        .then(() => loader(key))
        .then(() => {
          loaded.add(key);
        })
        .finally(() => pending.delete(key)) // a failed load can be tried again
    );
  }
  return pending.get(key);
}

export function ensureData(keys) {
  return Promise.all(keys.map(one));
}
