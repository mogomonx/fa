// Name search for the world page. The index is made by scripts/build-world-search.py;
// fold(), words() and bucketOf() MUST match it.
const BUCKETS = 512;
// Letters that have no separate accent to remove.
const PLAIN = { ł: 'l', ø: 'o', đ: 'd', ð: 'd', ħ: 'h', ı: 'i', ß: 'ss', æ: 'ae', œ: 'oe', þ: 'th' };

export const fold = (text) =>
  text.toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '').normalize('NFC').replace(/[łøđðħıßæœþ]/g, (c) => PLAIN[c]);

export const words = (text) => fold(text).match(/[\p{L}\p{N}]+/gu) || [];

export function bucketOf(key) {
  let h = 2166136261;
  for (const ch of key) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  return h % BUCKETS;
}

// Which file to fetch for what has been typed (null until a word has two characters).
export function searchKey(query) {
  const longest = words(query).sort((a, b) => b.length - a.length)[0];
  const chars = Array.from(longest || '');
  if (chars.length < 2) return null;
  const key = chars.slice(0, 2).join('');
  return { key, bucket: bucketOf(key) };
}

// People whose name has a word starting with every typed word. Names that begin with
// what was typed come first; otherwise the file's order (best world rank) is kept.
export function matches(entries, query, limit = 20) {
  const wanted = words(query);
  const whole = wanted.join(' ');
  const first = [];
  const rest = [];
  for (const entry of entries) {
    const have = words(entry[1]);
    if (!wanted.every((w) => have.some((h) => h.startsWith(w)))) continue;
    (have.join(' ').startsWith(whole) ? first : rest).push(entry);
    if (first.length >= limit) break;
  }
  return first.concat(rest).slice(0, limit);
}
