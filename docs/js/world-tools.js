// World page tools: Head-to-Head, Chasing and PR What-If. Everything comes from the saved files:
// person shards for bests and official ranks, 1000-row rank pages for who is where.
import { loadShard } from './person-shards.js';
import { searchKey, matches } from './search-core.js';
import { kinch } from './region-records.js';
import { eventIcon } from './icons.js';
import { formatResultLike, flagEmoji } from './format.js';
import { SINGLE_ONLY_EVENTS } from './rankings-core.js';

const picked = { h2h: [], chasing: [], whatif: [] };
const KINDS = ['single', 'average'];

async function person(wcaId) {
  const shard = await loadShard(wcaId);
  const found = shard.people[wcaId];
  if (!found) return null;
  const [name, iso2, bests] = found;
  return { wcaId, name, iso2, of: (id) => bests[shard.events.indexOf(id)] };
}

// What the person typed, as a stored value (centiseconds; moves for FMC singles), or null.
export function parseValue(text, event, kind) {
  const m = String(text).trim().match(/^(?:(\d+):)?(\d+(?:\.\d{1,2})?)$/);
  if (!m) return null;
  if (event === '333fm') return kind === 'single' ? (/^\d+$/.test(m[2]) ? Number(m[2]) : null) : Math.round(Number(m[2]) * 100);
  return Math.round((Number(m[1] || 0) * 60 + Number(m[2])) * 100) || null;
}

// Where a result would place in a region: everyone strictly better, plus one.
async function placeFor(ctx, region, event, i, value) {
  const count = ctx.index.regions[region]?.[event]?.[i] ?? 0;
  if (!count) return 1;
  const size = ctx.index.pageSize;
  const page = (n) => ctx.load('rank', `${region}/${event}-${KINDS[i]}/${n}`);
  let low = 1;
  let high = Math.ceil(count / size);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if ((await page(mid)).rows[0][4] < value) low = mid;
    else high = mid - 1;
  }
  return (low - 1) * size + (await page(low)).rows.filter((r) => r[4] < value).length + 1;
}

const tableHtml = (heads, rows) => `<div class="scroll-table"><table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
  <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const icon = (ctx, id) => eventIcon(id, ctx.eventName(id));
const show = (v, id, i) => (v > 0 ? formatResultLike(v, { id }, i === 1) : '—');
const nameHtml = (p, esc) => `${flagEmoji(p.iso2) || ''} <a class="name-link" href="#person/${esc(p.wcaId)}">${esc(p.name)}</a>`;

async function h2h(ctx, out, people) {
  if (people.length < 2) { out.innerHTML = '<p class="empty-note">Pick at least two people (up to five).</p>'; return; }
  const wins = people.map(() => 0);
  const rows = [];
  for (const id of ctx.index.events) {
    for (const i of [0, 1]) {
      if (i && SINGLE_ONLY_EVENTS.has(id)) continue;
      const values = people.map((p) => p.of(id)?.[i]);
      if (!values.every((v) => v > 0)) continue;
      const best = Math.min(...values);
      values.forEach((v, n) => { if (v === best) wins[n]++; });
      rows.push([icon(ctx, id), i ? 'Average' : 'Single', ...values.map((v) => (v === best ? `<strong>${show(v, id, i)}</strong>` : show(v, id, i)))]);
    }
  }
  out.innerHTML = rows.length
    ? tableHtml(['Event', 'Type', ...people.map((p) => nameHtml(p, ctx.esc))], [...rows, ['', 'Wins', ...wins]])
    : '<p class="empty-note">They have no events in common.</p>';
}

async function chasing(ctx, out, [me]) {
  if (!me) { out.innerHTML = '<p class="empty-note">Pick a person.</p>'; return; }
  const { view, index } = ctx;
  const country = me.iso2?.toLowerCase();
  const inRegion = view.region === 'world' || view.region === country || index.continents?.[country] === view.region;
  if (!inRegion) { out.innerHTML = `<p class="empty-note">${ctx.esc(me.name)} is not ranked in this region. Change the region above.</p>`; return; }
  const rankAt = view.region === 'world' ? 2 : view.region === country ? 4 : 3; // WR, NR or CR
  const i = view.type === 'average' ? 1 : 0;
  const rows = await Promise.all(index.events.filter((id) => !(i && SINGLE_ONLY_EVENTS.has(id))).map(async (id) => {
    const best = me.of(id);
    const value = best?.[i];
    if (!(value > 0)) return null;
    const rank = best[rankAt + i * 3];
    if (!(rank > 1)) return [icon(ctx, id), show(value, id, i), rank ?? '—', rank === 1 ? 'Nobody: first place' : '—', '', ''];
    const page = await ctx.load('rank', `${view.region}/${id}-${KINDS[i]}/${Math.ceil((rank - 1) / index.pageSize)}`);
    const above = page.rows[(rank - 2) % index.pageSize];
    if (!above) return null;
    const [, wcaId, name, iso2, theirs] = above;
    const gap = id === '333mbf' ? '' : id === '333fm' && !i ? value - theirs : ((value - theirs) / 100).toFixed(2);
    return [icon(ctx, id), show(value, id, i), rank, nameHtml({ wcaId, name, iso2 }, ctx.esc), show(theirs, id, i), gap];
  }));
  const found = rows.filter(Boolean);
  out.innerHTML = found.length
    ? tableHtml(['Event', 'Result', 'Rank', 'Person above', 'Their result', 'Gap'], found)
    : '<p class="empty-note">No results to chase with.</p>';
}

const edits = {}; // wcaId -> { "event/i": value }

async function whatif(ctx, out, [me]) {
  if (!me) { out.innerHTML = '<p class="empty-note">Pick a person.</p>'; return; }
  const { index } = ctx;
  const mine = (edits[me.wcaId] ||= {});
  const country = me.iso2?.toLowerCase();
  const regions = [['NR', country], ['CR', index.continents?.[country]], ['WR', 'world']].filter(([, r]) => r);
  const options = index.events.map((id) => `<option value="${ctx.esc(id)}">${ctx.esc(ctx.eventName(id))}</option>`).join('');
  out.innerHTML = `<div class="world-bar"><select id="wi-event">${options.replace(/<option value="333mbf">.*?<\/option>/, '')}</select>
      <select id="wi-kind"><option value="0">Single</option><option value="1">Average</option></select>
      <input type="text" id="wi-value" class="csv-btn" placeholder="e.g. 9.50 or 1:02.00"><button type="button" class="csv-btn" id="wi-add">Add</button>
      <button type="button" class="csv-btn" id="wi-clear">Clear</button></div><p class="board-note" id="wi-note"></p><div id="wi-table"></div>`;
  const byId = (id) => out.querySelector(`#${id}`);

  const draw = async () => {
    const keys = Object.keys(mine);
    if (!keys.length) { byId('wi-table').innerHTML = '<p class="empty-note">Add a result to see where it would put you.</p>'; return; }
    const rows = await Promise.all(keys.map(async (key) => {
      const [id, n] = key.split('/');
      const i = Number(n);
      const now = me.of(id)?.[i];
      const cells = await Promise.all(regions.map(async ([label, region]) => {
        const rank = me.of(id)?.[{ WR: 2, CR: 3, NR: 4 }[label] + i * 3];
        const next = await placeFor(ctx, region, id, i, mine[key]);
        return `${now > 0 ? rank ?? '—' : '—'} → <strong>${next}</strong>`;
      }));
      return [icon(ctx, id), i ? 'Average' : 'Single', `${show(now, id, i)} → <strong>${show(mine[key], id, i)}</strong>`, ...cells];
    }));
    // Kinch in each region, before and after.
    const records = await ctx.load('rank', 'records');
    const bests = Object.fromEntries(index.events.map((id) => [id, [me.of(id)?.[0], me.of(id)?.[1]]]));
    const after = structuredClone(bests);
    for (const key of keys) {
      const [id, n] = key.split('/');
      after[id][Number(n)] = mine[key];
    }
    const score = (region, b) => {
      // A result better than the record becomes the record.
      const record = structuredClone(records[region] || {});
      for (const id of index.events) {
        record[id] ||= [null, null];
        for (const i of [0, 1]) {
          const v = b[id][i];
          if (v > 0 && id !== '333mbf' && !(record[id][i] > 0 && record[id][i] <= v)) record[id][i] = v;
        }
      }
      const table = kinch([{ code: 'record', bests: record }, { code: 'me', bests: b }], index.events);
      return (table.rows.find((r) => r.code === 'me').scores.reduce((a, c) => a + c, 0) / index.events.length).toFixed(2);
    };
    byId('wi-table').innerHTML = tableHtml(['Event', 'Type', 'Result', ...regions.map(([label]) => label)], rows) +
      `<p class="board-note">Kinch: ${regions.map(([label, r]) => `${{ NR: 'national', CR: 'continental', WR: 'world' }[label]} ${score(r, bests)} → <strong>${score(r, after)}</strong>`).join(' · ')}</p>`;
  };

  byId('wi-add').addEventListener('click', () => {
    const id = byId('wi-event').value;
    const i = Number(byId('wi-kind').value);
    const value = parseValue(byId('wi-value').value, id, KINDS[i]);
    byId('wi-note').textContent = value ? '' : 'Type a result like 9.50, 1:02.00, or a move count for FMC.';
    if (!value) return;
    mine[`${id}/${i}`] = value;
    draw().catch(() => { byId('wi-note').textContent = 'Could not work that out.'; });
  });
  byId('wi-clear').addEventListener('click', () => { for (const k of Object.keys(mine)) delete mine[k]; draw(); });
  await draw();
}

const TOOLS = { h2h, chasing, whatif };

// Draws a tool: a person search, the chosen people, then the tool's own output.
export async function drawTool(stat, box, ctx) {
  const list = picked[stat];
  const max = stat === 'h2h' ? 5 : 1;
  if (!list.length && ctx.me) list.push(ctx.me);
  box.innerHTML = `<input type="text" class="csv-btn" data-find placeholder="Add a person by name or WCA ID..." autocomplete="off">
    <div class="search-results" data-found></div><p data-chips></p><div data-out></div>`;
  const q = (s) => box.querySelector(s);
  let asked = 0;
  const update = async () => {
    const mine = ++asked;
    const out = q('[data-out]');
    out.innerHTML = '<p class="empty-note">Loading…</p>';
    try {
      const people = (await Promise.all(list.map(person))).filter(Boolean);
      if (mine !== asked) return;
      q('[data-chips]').innerHTML = people.map((p) => `<button type="button" class="csv-btn" data-drop="${ctx.esc(p.wcaId)}">${ctx.esc(p.name)} ✕</button>`).join(' ');
      await TOOLS[stat](ctx, out, people);
    } catch (err) {
      console.error(err);
      if (mine === asked) out.innerHTML = '<p class="empty-note">Could not load this. Please try again.</p>';
    }
  };
  q('[data-find]').addEventListener('input', async (e) => {
    const query = e.target.value.trim();
    const wanted = searchKey(query);
    let found = [];
    if (/^\d{4}[a-z]{4}\d{2}$/i.test(query)) found = [[query.toUpperCase(), query.toUpperCase()]];
    else if (wanted) found = matches((await ctx.load('search', String(wanted.bucket)))[wanted.key] || [], query);
    if (e.target.value.trim() !== query) return;
    q('[data-found]').innerHTML = found.map(([id, name]) => `<button type="button" class="search-result-item" data-add="${ctx.esc(id)}">${ctx.esc(name)} <span class="dim">${ctx.esc(id)}</span></button>`).join('');
  });
  box.onclick = (e) => {
    const add = e.target.closest('[data-add]')?.dataset.add;
    const drop = e.target.closest('[data-drop]')?.dataset.drop;
    if (add) {
      if (!list.includes(add)) list.push(add);
      if (list.length > max) list.splice(0, list.length - max);
      q('[data-find]').value = '';
      q('[data-found]').innerHTML = '';
    } else if (drop) list.splice(list.indexOf(drop), 1);
    else return;
    update();
  };
  await update();
}
