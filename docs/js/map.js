// The map on the world page: world -> continent -> country, zooming rather than loading.
// Outlines are in map-data.json (scripts/make-map.mjs); which continent a country is in, and
// who has competitors, come from the rankings index, so they follow the WCA.

// A state's rankings are an ordinary list page.
const stateUrl = (country, state) => `index.html?list=state-${country}-${state}`;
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
    const classes = [index.regions[country.c] ? 'has-results' : '', data.states?.[country.c] ? 'has-states' : ''].join(' ').trim();
    const shape = add(group, 'path', { d: country.d, 'data-country': country.c, class: classes });
    add(shape, 'title', {}).textContent = regionName(country.c);
    // Very small countries also get a dot that can be tapped.
    const [x, y, w, h] = country.box;
    if (index.regions[country.c] && Math.max(w, h) < 6) {
      dots.push(add(group, 'circle', { cx: x + w / 2, cy: y + h / 2, 'data-country': country.c, class: classes }));
      add(dots[dots.length - 1], 'title', {}).textContent = regionName(country.c);
    }
  }

  // State outlines sit above their country and only show once it has been zoomed into.
  const stateLayers = new Map();
  for (const [country, states] of Object.entries(data.states || {})) {
    const layer = add(svg, 'g', { class: 'states', display: 'none' });
    for (const s of states) {
      const shape = add(layer, 'path', { d: s.d, 'data-state': s.c, 'data-of': country, class: 'has-results' });
      add(shape, 'title', {}).textContent = s.name;
    }
    stateLayers.set(country, layer);
  }

  // A country's box can miss a far-off state (Tasmania), so take in the state boxes too.
  const boxOf = (code) => {
    const all = [countries.get(code).box, ...(data.states?.[code] || []).map((s) => s.box)];
    const x = Math.min(...all.map((b) => b[0]));
    const y = Math.min(...all.map((b) => b[1]));
    return [x, y, Math.max(...all.map((b) => b[0] + b[2])) - x, Math.max(...all.map((b) => b[1] + b[3])) - y];
  };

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
    // The same choices as a list, for places too small to tap.
    const states = country && data.states?.[country];
    if (states) {
      const pickState = document.createElement('select');
      pickState.setAttribute('aria-label', 'Choose a state');
      pickState.add(new Option('Choose a state…', ''));
      for (const s of states) pickState.add(new Option(s.name, s.c));
      pickState.addEventListener('change', () => pickState.value && openState(country, pickState.value));
      parts.push(pickState);
      const whole = document.createElement('a');
      whole.className = 'csv-btn';
      whole.href = `index.html?list=country-${country}`;
      whole.textContent = `All of ${regionName(country)}: records and stats`;
      parts.push(whole);
    }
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

  async function openState(country, code) {
    const state = data.states[country].find((s) => s.c === code);
    await zoomTo(framed(state.box, 1.3));
    location.href = stateUrl(country, code);
  }

  // Choosing a country zooms to it, then opens it (or offers a choice where it has states).
  async function pick({ continent, country }) {
    if (!country) {
      location.hash = `#map/${continent}`;
    } else if (data.states?.[country]) {
      location.hash = `#map/${continent}/${country}`;
    } else {
      const shape = countries.get(country);
      if (shape) await zoomTo(framed(shape.box, 1.4));
      open(country);
    }
  }

  svg.addEventListener('click', (e) => {
    const state = e.target.closest('[data-state]');
    if (state) {
      openState(state.dataset.of, state.dataset.state);
      return;
    }
    const target = e.target.closest('[data-country]');
    if (!target) return;
    const country = target.dataset.country;
    const continent = continentOf[country];
    if (!continent || !data.continents[continent]) return;
    if (continent !== current.continent) pick({ continent });
    else if (index.regions[country]) pick({ continent, country });
  });

  setView(view);
  // Coming back from a state page with the Back button, redraw where the address says.
  window.addEventListener('pageshow', (e) => e.persisted && current.country && setView(framed(boxOf(current.country), 1.1)));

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
      for (const [code, layer] of stateLayers) layer.setAttribute('display', code === current.country ? 'inline' : 'none');
      drawBar();
      zoomTo(shape ? framed(boxOf(country), data.states?.[country] ? 1.1 : 1.8) : known ? framed(data.continents[known], 1.05) : framed(data.world, 1));
    },
  };
}
