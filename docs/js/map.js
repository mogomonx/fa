// The map on the world page: world -> continent -> country, zooming rather than loading.
// Outlines are in map-data.json (scripts/make-map.mjs); which continent a country is in, and
// who has competitors, come from the rankings index, so they follow the WCA.

// Countries with state rankings. Their page offers both.
const WITH_STATES = { au: 'states.html' };
const SVG = 'http://www.w3.org/2000/svg';
const ZOOM_MS = 650;

export async function createMap({ box, bar, index, regionName, open }) {
  const res = await fetch('map-data.json');
  if (!res.ok) throw new Error(`map-data.json: HTTP ${res.status}`);
  const data = await res.json();
  const continentOf = index.continents || {};
  const countries = new Map(data.countries.map((c) => [c.c, c]));

  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'world-map');
  svg.setAttribute('role', 'group');
  svg.setAttribute('aria-label', 'Map of the world');
  box.replaceChildren(svg);

  const add = (parent, name, attrs) => {
    const node = document.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    parent.appendChild(node);
    return node;
  };

  // One group per continent, so the whole continent lights up together in the world view.
  const groups = new Map();
  const groupFor = (name) => {
    if (!groups.has(name)) groups.set(name, add(svg, 'g', { 'data-continent': name }));
    return groups.get(name);
  };
  const dots = [];
  for (const country of data.countries) {
    const continent = continentOf[country.c] || '';
    const group = groupFor(continent);
    const classes = [index.regions[country.c] ? 'has-results' : '', WITH_STATES[country.c] ? 'has-states' : ''].join(' ').trim();
    const shape = add(group, 'path', { d: country.d, 'data-country': country.c, class: classes });
    add(shape, 'title', {}).textContent = regionName(country.c);
    // Very small countries also get a dot that can be tapped.
    const [x, y, w, h] = country.box;
    if (index.regions[country.c] && Math.max(w, h) < 6) {
      dots.push(add(group, 'circle', { cx: x + w / 2, cy: y + h / 2, 'data-country': country.c, class: classes }));
      add(dots[dots.length - 1], 'title', {}).textContent = regionName(country.c);
    }
  }

  let view = [...data.world];
  let frame = null;
  let current = { continent: null, country: null };

  const setView = (v) => {
    view = v;
    svg.setAttribute('viewBox', v.join(' '));
    for (const dot of dots) dot.setAttribute('r', v[2] * 0.006);
  };

  // Keeps the box's middle and widens one side so it matches the map's own shape.
  const framed = ([x, y, w, h], pad) => {
    const shape = svg.clientWidth && svg.clientHeight ? svg.clientWidth / svg.clientHeight : data.world[2] / data.world[3];
    const width = Math.max(w * pad, h * pad * shape, 40);
    return [x + w / 2 - width / 2, y + h / 2 - width / shape / 2, width, width / shape];
  };

  function zoomTo(target) {
    cancelAnimationFrame(frame);
    const from = [...view];
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (still || box.offsetParent === null) {
      setView(target);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let start = null;
      const step = (now) => {
        start ??= now;
        const t = Math.min(1, (now - start) / ZOOM_MS);
        const e = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
        // The width changes by a steady ratio, which reads as an even zoom.
        const width = from[2] * (target[2] / from[2]) ** e;
        const k = Math.abs(target[2] - from[2]) < 1 ? e : (width - from[2]) / (target[2] - from[2]);
        setView(from.map((v, i) => v + (target[i] - v) * k));
        if (t < 1) frame = requestAnimationFrame(step);
        else resolve();
      };
      frame = requestAnimationFrame(step);
    });
  }

  function drawBar() {
    const { continent, country } = current;
    const button = (label, action, primary) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = primary ? 'csv-btn map-go' : 'csv-btn';
      b.textContent = label;
      b.addEventListener('click', action);
      return b;
    };
    const parts = [];
    if (continent) {
      parts.push(button('← Zoom out', () => { location.hash = country ? `#map/${continent}` : '#map'; }));
    }
    const title = document.createElement('strong');
    title.textContent = country ? regionName(country) : continent ? regionName(continent) : 'World';
    parts.push(title);
    parts.push(button(country ? `Go to ${regionName(country)} rankings` : 'Go', () => open(country || continent || 'world'), true));
    if (country && WITH_STATES[country]) {
      parts.push(button('State rankings', () => { location.href = WITH_STATES[country]; }, true));
    }
    // The same choices as a list, for places too small to tap.
    const select = document.createElement('select');
    select.setAttribute('aria-label', continent ? 'Choose a country' : 'Choose a continent');
    const names = continent
      ? Object.keys(continentOf).filter((c) => continentOf[c] === continent && index.regions[c])
      : Object.keys(data.continents).filter((c) => index.regions[c]);
    select.add(new Option(continent ? 'Choose a country…' : 'Choose a continent…', ''));
    for (const code of names.sort((a, b) => regionName(a).localeCompare(regionName(b)))) select.add(new Option(regionName(code), code));
    select.addEventListener('change', () => select.value && pick(continent ? { continent, country: select.value } : { continent: select.value }));
    parts.push(select);
    bar.replaceChildren(...parts);
  }

  // Choosing a country zooms to it, then opens it (or offers a choice where it has states).
  async function pick({ continent, country }) {
    if (!country) {
      location.hash = `#map/${continent}`;
    } else if (WITH_STATES[country]) {
      location.hash = `#map/${continent}/${country}`;
    } else {
      const shape = countries.get(country);
      if (shape) await zoomTo(framed(shape.box, 1.4));
      open(country);
    }
  }

  svg.addEventListener('click', (e) => {
    const target = e.target.closest('[data-country]');
    if (!target) return;
    const country = target.dataset.country;
    const continent = continentOf[country];
    if (!continent || !data.continents[continent]) return;
    if (continent !== current.continent) pick({ continent });
    else if (index.regions[country]) pick({ continent, country });
  });

  setView(view);

  return {
    // Zooms to what the address says. `continent` and `country` may be missing.
    show(continent, country) {
      const known = data.continents[continent] ? continent : null;
      const shape = known && continentOf[country] === known ? countries.get(country) : null;
      current = { continent: known, country: shape ? country : null };
      svg.dataset.level = shape ? 'country' : known ? 'continent' : 'world';
      for (const [name, group] of groups) group.classList.toggle('away', !!known && name !== known);
      for (const path of svg.querySelectorAll('[data-country]')) {
        path.classList.toggle('chosen', path.dataset.country === current.country);
      }
      drawBar();
      zoomTo(shape ? framed(shape.box, 1.8) : known ? framed(data.continents[known], 1.05) : framed(data.world, 1));
    },
  };
}
