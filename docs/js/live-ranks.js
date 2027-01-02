// Live NR / CR / WR for the person on a profile.
// Rank = official rank of the result + everyone whose live result has newly moved ahead of it.
// Only live results from the competitions already read are counted (see live-au.js).
import { queryParquet } from './db.js';

// Only Oceania is listed: live results are read for AU and NZ. Elsewhere a new result's CR stays blank.
export const OCEANIA = ['AU', 'NZ', 'FJ', 'KI', 'MH', 'FM', 'NR', 'PW', 'PG', 'WS', 'SB', 'TO', 'TV', 'VU'];

const SAFE_ID = /^[0-9]{4}[A-Z]{4}[0-9]{2}$/;
const SAFE_EVENT = /^[a-z0-9]+$/;
const list = (values) => values.map((v) => `'${v}'`).join(',');

// Each person's best live value for one event and type.
function liveBests(rows, eventId, type) {
  const out = new Map();
  for (const r of rows) {
    if (r.event_id !== eventId || r.type !== type || !(r.value > 0) || !SAFE_ID.test(r.wca_id)) continue;
    if (!out.has(r.wca_id) || r.value < out.get(r.wca_id)) out.set(r.wca_id, r.value);
  }
  return out;
}

// items: [{ eventId, type, value, ranks }] where ranks is null for a result newer than the export.
// country: the person's ISO2 code. Returns Map("event|type" -> { world, continent, country }).
export async function liveRanks({ wcaId, country, rows, items }, query = queryParquet) {
  const out = new Map();
  if (!SAFE_ID.test(wcaId)) return out;
  // The person's own official places, for anything the page's file is missing.
  const own = new Map();
  const needed = items.filter((i) => !(i.ranks?.world > 0));
  for (const kind of ['single', 'average']) {
    if (!needed.some((i) => i.type === kind)) continue;
    for (const r of await query(
      `SELECT event_id, best, world_rank, continent_rank, country_rank FROM ranks_${kind}.parquet WHERE wca_id = '${wcaId}'`,
    )) own.set(`${r.event_id}|${kind}`, r);
  }
  if (!country) country = (await query(`SELECT country_iso2 FROM persons.parquet WHERE wca_id = '${wcaId}'`))[0]?.country_iso2;
  const oceania = OCEANIA.includes(country);
  for (const { eventId, type, value, ranks } of items) {
    if (!SAFE_EVENT.test(eventId) || !/^[A-Z]{2}$/.test(country || '')) continue;
    const kind = type === 'single' ? 'single' : 'average';
    const value_ = Math.trunc(value);
    try {

    // People who have gone ahead since the export: live result better than ours, official one not.
    const ahead = [...liveBests(rows, eventId, type)].filter(([id, v]) => id !== wcaId && v < value_);
    const official = new Map();
    if (ahead.length) {
      const found = await query(
        `SELECT p.wca_id, p.best, c.country_iso2 FROM ranks_${kind}.parquet p
         LEFT JOIN persons.parquet c ON c.wca_id = p.wca_id
         WHERE p.event_id = '${eventId}' AND p.wca_id IN (${list(ahead.map(([id]) => id))})`,
      );
      for (const r of found) official.set(r.wca_id, r);
      // People with no official result in this event still need their country.
      const missing = ahead.map(([id]) => id).filter((id) => !official.has(id));
      if (missing.length) {
        for (const r of await query(`SELECT wca_id, country_iso2 FROM persons.parquet WHERE wca_id IN (${list(missing)})`)) {
          official.set(r.wca_id, { ...r, best: null });
        }
      }
    }
    const moved = ahead
      .map(([id]) => official.get(id))
      .filter((o) => o && !(o.best > 0 && o.best < value_));
    const gained = {
      world: moved.length,
      continent: moved.filter((o) => OCEANIA.includes(o.country_iso2)).length,
      country: moved.filter((o) => o.country_iso2 === country).length,
    };

    // The official rank this result would have.
    let base = ranks?.world > 0 ? ranks : null;
    const mine = own.get(`${eventId}|${type}`);
    if (!base && mine && mine.best === value_) base = { world: mine.world_rank, continent: mine.continent_rank, country: mine.country_rank };
    if (!base) {
      const count = async (file, where) =>
        Number((await query(`SELECT count(*) AS n FROM ${file} WHERE event_id = '${eventId}' AND best < ${value_}${where}`))[0].n) + 1;
      base = {
        world: await count(`ranks_${kind}_by_event.parquet`, ''),
        continent: oceania ? await count(`ranks_${kind}_by_country.parquet`, ` AND country_iso2 IN (${list(OCEANIA)})`) : null,
        country: await count(`ranks_${kind}_by_country.parquet`, ` AND country_iso2 = '${country}'`),
      };
    }
    // World and continent come only from official figures: live results are read for one country,
    // so a count of who is ahead elsewhere would be badly wrong.
    const official_ = ranks?.world > 0 || mine?.best === value_;
    const add = (k) => (base[k] > 0 ? base[k] + gained[k] : null);
    out.set(`${eventId}|${type}`, {
      world: official_ ? base.world : null,
      continent: official_ ? base.continent : null,
      country: add('country'),
    });
    } catch (err) {
      console.warn(`Live rank unavailable for ${eventId} ${type}:`, err);
    }
  }
  return out;
}
