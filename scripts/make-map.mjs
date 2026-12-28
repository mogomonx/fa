// Makes docs/map-data.json, the country outlines for the world page's map. Run once, by hand,
// only when the map needs to change:
//
//   npm i --no-save world-atlas@2.0.2 topojson-client@3.1.0 d3-geo@3.1.1 i18n-iso-countries@7.14.0
//   node scripts/make-map.mjs
//
// Outlines: Natural Earth (public domain), through the world-atlas package.
import fs from 'fs';
import { createRequire } from 'module';
import { feature } from 'topojson-client';
import { geoNaturalEarth1, geoPath, geoArea } from 'd3-geo';

const require = createRequire(import.meta.url);
const atlas = require('world-atlas/countries-50m.json');
const iso = require('i18n-iso-countries');

// Areas on the map with no ISO number of their own.
const BY_NAME = { Kosovo: 'xk', Somaliland: 'so', 'N. Cyprus': 'cy' };
// Countries framed on their main land only, so far-off parts don't shrink the zoom.
const MAIN_ONLY = new Set(['us', 'fr', 'nl', 'no', 'es', 'pt', 'ec', 'cl', 'za', 'au']);
// What each continent view frames: [west, south, east, north].
const CONTINENTS = {
  africa: [-19, -36, 52, 38],
  asia: [34, -11, 147, 56],
  europe: [-25, 34, 50, 72],
  'north-america': [-168, 7, -52, 75],
  oceania: [110, -48, 180, 0],
  'south-america': [-83, -56, -34, 13],
};

const projection = geoNaturalEarth1().rotate([-11, 0]).fitWidth(2000, { type: 'Sphere' });
const path = geoPath(projection).digits(1);

const grow = (box, [[x0, y0], [x1, y1]]) =>
  box ? [Math.min(box[0], x0), Math.min(box[1], y0), Math.max(box[2], x1), Math.max(box[3], y1)] : [x0, y0, x1, y1];
const asBox = ([x0, y0, x1, y1]) => [x0, y0, x1 - x0, y1 - y0].map((n) => Math.round(n * 100) / 100);

const countries = new Map();
for (const f of feature(atlas, atlas.objects.countries).features) {
  const code = f.id ? iso.numericToAlpha2(f.id)?.toLowerCase() : BY_NAME[f.properties.name];
  if (!code || code === 'aq') continue;
  const d = path(f);
  if (!d) continue;
  const parts = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  const shapes = parts.map((c) => ({ type: 'Polygon', coordinates: c })).map((g) => ({ g, area: geoArea(g) }));
  const country = countries.get(code) || { d: '', shapes: [] };
  country.d += d;
  country.shapes.push(...shapes);
  countries.set(code, country);
}

const out = [...countries].sort(([a], [b]) => a.localeCompare(b)).map(([code, { d, shapes }]) => {
  const largest = Math.max(...shapes.map((s) => s.area));
  let box = null;
  for (const s of shapes) {
    if (s.area === largest || (!MAIN_ONLY.has(code) && s.area >= largest * 0.15)) box = grow(box, path.bounds(s.g));
  }
  return { c: code, d, box: asBox(box) };
});

const continents = {};
for (const [name, [w, s, e, n]] of Object.entries(CONTINENTS)) {
  let box = null;
  for (let i = 0; i <= 20; i++) {
    for (let j = 0; j <= 20; j++) {
      const p = projection([w + ((e - w) * i) / 20, s + ((n - s) * j) / 20]);
      box = grow(box, [p, p]);
    }
  }
  continents[name] = asBox(box);
}

const [[x0, y0], [x1, y1]] = path.bounds({ type: 'Sphere' });
// The world view leaves Antarctica's empty strip off the bottom.
const world = asBox([x0, y0, x1, Math.min(y1, projection([11, -58])[1])]);
// State outlines, for countries with state rankings (also Natural Earth).
const ADMIN1 = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_50m_admin_1_states_provinces.geojson';
const STATE_CODES = { au: ['nsw', 'vic', 'qld', 'wa', 'sa', 'tas', 'act', 'nt'] };
const admin1 = await (await fetch(ADMIN1)).json();
const states = {};
for (const [country, codes] of Object.entries(STATE_CODES)) {
  states[country] = codes.map((code) => {
    const f = admin1.features.find((s) => s.properties.iso_3166_2 === `${country.toUpperCase()}-${code.toUpperCase()}`);
    if (!f) throw new Error(`No outline for ${country}-${code}`);
    // The ACT is drawn last so it sits on top of New South Wales.
    return { c: code, name: f.properties.name, d: path(f), box: asBox(grow(null, path.bounds(f))) };
  }).sort((a, b) => (a.c === 'act') - (b.c === 'act'));
}

fs.writeFileSync('docs/map-data.json', JSON.stringify({ world, continents, countries: out, states }));
console.log(`${out.length} countries, ${(fs.statSync('docs/map-data.json').size / 1024).toFixed(0)} KB`);
