#!/usr/bin/env node
'use strict';

/*
 * WCA Live -> Discord pings.
 *
 * Started by .github/workflows/live-bot.yml (every 15 minutes by Supabase pg_cron, or by hand).
 * The feeds are defined in live-feeds.json:
 *   - "group":   PRs and records of the people on one or more lists (FA), at competitions in progress
 *   - "records": NR / CR / WR from all of WCA Live, filtered to some countries (Oceania)
 * What has already been announced is kept in the Supabase table live_pings (supabase/live-bot.sql).
 *
 * Environment:
 *   SUPABASE_URL, SUPABASE_SERVICE_KEY   repository secrets (already used by the other workflows)
 *   DISCORD_WEBHOOKS                     JSON: {"fa": "<webhook url>", "oceania": "<webhook url>"}
 *   DRY_RUN=true (or --dry-run)          print what would be posted; send nothing, save nothing
 *   MAX_AGE_MINUTES=1440                 manual testing: look back this far and ignore what was already saved
 *                                        (a real run then posts old results again; a dry run only prints them)
 *   MAX_POSTS=3                          manual testing: post at most this many messages per feed
 *   TEST_MESSAGE=true                    only send a sample message to each feed's channel, then stop
 *   LIVE_COMPETITION_IDS="11886,11900"   extra WCA Live competition ids to check (optional)
 *
 * Rules that keep it quiet and safe:
 *   - A result is only announced if it was entered in the last maxAgeMinutes (default 180). Older tagged
 *     results are saved silently, so the first run, or a run after downtime, never floods the channel.
 *   - Group feeds only announce a result that beats what was already announced for that person, event and
 *     single/average at that competition, whatever the tag means exactly.
 *   - Group feeds (groupStats: true) add "3rd in FA" and the change in Sum of Ranks and Kinch position, worked out
 *     with the site's own docs/js/rankings-core.js so the numbers agree with the site.
 *   - Group feeds mark an FA record ("FaR", groupRecords: true): a result better than the best official result of
 *     everyone on the list (WCA API) and than anything already announced for the list at that competition.
 *   - Nothing is saved as announced unless Discord accepted the message, so a failure is retried next run.
 */

const fs = require('fs');
const path = require('path');

const LIVE_API = 'https://live.worldcubeassociation.org/api';
const DRY_RUN = process.argv.includes('--dry-run') || String(process.env.DRY_RUN || '').toLowerCase() === 'true';
const FEEDS_FILE = process.env.FEEDS_FILE || path.join(__dirname, '..', 'live-feeds.json');
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const POST_DELAY_MS = Number(process.env.POST_DELAY_MS !== undefined ? process.env.POST_DELAY_MS : 700);
const DEFAULT_MAX_AGE_MINUTES = 180;
const DEFAULT_MAX_POSTS = 40;
// Manual testing only (the 15-minute schedule never sets these): look further back than maxAgeMinutes, and cap the posts.
const MAX_AGE_OVERRIDE = Number(process.env.MAX_AGE_MINUTES) || 0;
const MAX_POSTS_OVERRIDE = Number(process.env.MAX_POSTS) || 0;
const TEST_MESSAGE = String(process.env.TEST_MESSAGE || '').toLowerCase() === 'true';
const RANKINGS_CORE = process.env.RANKINGS_CORE || path.join(__dirname, '..', 'docs', 'js', 'rankings-core.js');
const ROUND_BATCH = 8;
const COMPETITION_LIMIT = 300;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const detailCache = new Map();

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

// Retries network errors, 429 and 5xx; returns any other response (including 4xx) to the caller.
async function request(url, options, label) {
  let lastError = new Error(`${label}: failed`);
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, options);
      if (res.status === 429 || res.status >= 500) {
        lastError = new Error(`${label}: HTTP ${res.status}`);
        const wait = Math.min(Number(res.headers.get('retry-after')) || attempt * 3, 30);
        await sleep(wait * 1000);
        continue;
      }
      return res;
    } catch (e) {
      lastError = new Error(`${label}: ${e.message}`);
      await sleep(attempt * 3000);
    }
  }
  throw lastError;
}

// GraphQL errors come back as JSON (often with HTTP 400), so parse and return them instead of throwing.
async function live(query) {
  const res = await request(
    LIVE_API,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) },
    'WCA Live'
  );
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`WCA Live: HTTP ${res.status}, not JSON: ${text.slice(0, 120)}`);
  }
}

async function sb(method, pathAndQuery, body, extraHeaders) {
  if (!SUPABASE_URL || !SERVICE_KEY) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY are required');
  const headers = { apikey: SERVICE_KEY, 'content-type': 'application/json', ...(extraHeaders || {}) };
  if (SERVICE_KEY.startsWith('eyJ')) headers.authorization = `Bearer ${SERVICE_KEY}`;
  const label = `Supabase ${method} ${pathAndQuery.split('?')[0]}`;
  const res = await request(
    SUPABASE_URL + pathAndQuery,
    { method, headers, body: body === undefined ? undefined : JSON.stringify(body) },
    label
  );
  const text = await res.text();
  if (!res.ok) throw new Error(`${label}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

async function postDiscord(url, payload) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      await sleep(attempt * 2000);
      continue;
    }
    if (res.ok) return true;
    if (res.status === 429) {
      const info = await res.json().catch(() => ({}));
      await sleep((Number(info.retry_after) || 1) * 1000 + 250);
      continue;
    }
    if (res.status >= 500) {
      await sleep(attempt * 2000);
      continue;
    }
    const text = await res.text().catch(() => '');
    console.error(`Discord rejected the message (HTTP ${res.status}): ${text.slice(0, 200)}`);
    return false;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const pad2 = (n) => String(n).padStart(2, '0');
const MEAN_EVENTS = new Set(['333bf', '444bf', '555bf', '666', '777', '333fm']);

function formatCentiseconds(cs) {
  const total = Math.round(cs);
  const cc = pad2(total % 100);
  const secs = Math.floor(total / 100);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}:${pad2(m)}:${pad2(s)}.${cc}`;
  if (m > 0) return `${m}:${pad2(s)}.${cc}`;
  return `${s}.${cc}`;
}

// WCA encoding 0DDTTTTTMM: DD = 99 - (solved - missed), TTTTT = seconds, MM = missed.
function formatMultiBlind(v) {
  const missed = v % 100;
  const seconds = Math.floor(v / 100) % 100000;
  const dd = Math.floor(v / 10000000) % 100;
  const solved = 99 - dd + missed;
  const attempted = solved + missed;
  const time = seconds === 99999 ? '?' : `${Math.floor(seconds / 60)}:${pad2(seconds % 60)}`;
  return `${solved}/${attempted} ${time}`;
}

function formatValue(eventId, type, v) {
  if (v === -1) return 'DNF';
  if (v === -2) return 'DNS';
  if (eventId === '333mbf') return formatMultiBlind(v);
  if (eventId === '333fm') return type === 'average' ? (v / 100).toFixed(2) : String(v);
  return formatCentiseconds(v);
}

// The solves of a round, WCA style: in a five-solve round the best and the worst are in brackets.
// Attempts with result 0 were not done (or not entered yet) and are left out.
function formatAttempts(eventId, attempts) {
  const values = (attempts || []).map((a) => (a && typeof a.result === 'number' ? a.result : 0)).filter((v) => v !== 0);
  if (!values.length) return '';
  const shown = values.map((v) => formatValue(eventId, 'single', v));
  if (values.length === 5) {
    const valid = values.map((v, i) => [v, i]).filter(([v]) => v > 0);
    const bestIdx = valid.length ? valid.reduce((a, b) => (b[0] < a[0] ? b : a))[1] : -1;
    const dnfIdx = values.findIndex((v) => v < 0);
    const worstIdx = dnfIdx >= 0 ? dnfIdx : valid.length ? valid.reduce((a, b) => (b[0] >= a[0] ? b : a))[1] : -1;
    if (bestIdx >= 0) shown[bestIdx] = `(${shown[bestIdx]})`;
    if (worstIdx >= 0 && worstIdx !== bestIdx) shown[worstIdx] = `(${shown[worstIdx]})`;
  }
  return shown.join(' ');
}

function typeLabel(eventId, type) {
  if (type === 'single') return 'Single';
  return MEAN_EVENTS.has(eventId) ? 'Mean' : 'Average';
}

// Names are typed by strangers: no mentions, no accidental markdown.
function escapeMd(text) {
  return String(text == null ? '' : text)
    .replace(/@/g, '@\u200b')
    .replace(/([\\*_~`|>])/g, '\\$1');
}

function flagEmoji(iso2) {
  if (!iso2 || !/^[A-Za-z]{2}$/.test(iso2)) return '';
  return String.fromCodePoint(...[...iso2.toUpperCase()].map((ch) => 127397 + ch.charCodeAt(0)));
}

function tagText(labels, tag) {
  const label = (labels && labels[tag]) || tag;
  return tag === 'PR' ? label : `**${label}**`;
}

function ordinal(n) {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
}

// Positions only ever improve after a PR; a move up from 5th to 4th is "+1 ... | ⬆️ 1".
function changeText(label, from, to) {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  const d = from - to;
  if (d === 0) return `no change in ${label}`;
  return `${d > 0 ? '+' : '-'}${Math.abs(d)} change in ${label} | ${d > 0 ? '⬆️' : '⬇️'} ${Math.abs(d)}`;
}

function statsLines(g) {
  const st = g.stats;
  if (!st) return '';
  const lines = [];
  const places = g.entries.filter((e) => Number.isFinite(st.eventRank[e.type])).map((e) => `${ordinal(st.eventRank[e.type])} in FA (${e.type})`);
  if (places.length) lines.push(places.join(' · '));
  for (const e of g.entries) {
    const sor = st.sor[e.type];
    const text = sor && changeText(`SoR ${e.type}`, sor.from, sor.to);
    if (text) lines.push(text);
  }
  const kinch = changeText('Kinch', st.kinch.from, st.kinch.to);
  if (kinch) lines.push(kinch);
  return lines.length ? `\n${lines.join('\n')}` : '';
}

// " · **FaR**; was 32.10 by Gemma Tolhurst" (nothing when it is not an FA record)
function farNote(eventId, type, far, nameOf) {
  if (!far) return '';
  const previous = far.previous
    ? `${far.tie ? ' with' : '; was'} ${formatValue(eventId, type, far.previous.value)} by ${escapeMd(nameOf(far.previous.wcaId))}`
    : '';
  return ` · **${far.tie ? 'ties FaR' : 'FaR'}**${previous}`;
}

function groupMessage(feed, competitionName, g, nameOf = (id) => id) {
  const parts = g.entries.map(
    (e) =>
      `**${formatValue(g.round.eventId, e.type, e.value)}** ${typeLabel(g.round.eventId, e.type)} ` +
      `(${tagText(feed.labels, e.tag)}${farNote(g.round.eventId, e.type, e.far, nameOf)})`
  );
  const discordId = feed.discordIds && feed.discordIds[g.wcaId];
  const mention = discordId ? ` <@${discordId}>` : '';
  const title = competitionName ? `*${escapeMd(competitionName)}*\n` : '';
  const solves = formatAttempts(g.round.eventId, g.attempts);
  const solvesLine = solves ? `\nSolves: ${solves}` : '';
  return `${title}**${escapeMd(g.name)}**${mention} · ${escapeMd(g.round.eventName)} (${escapeMd(g.round.name)}): ${parts.join(' + ')}${solvesLine}${statsLines(g)}`.slice(0, 1900);
}

// One message per result: a single and an average set in the same round come together.
function recordMessage(feed, items) {
  const first = items[0];
  const res = first.result;
  const person = res.person || {};
  const ce = res.round.competitionEvent;
  const title = ce.competition && ce.competition.name ? `*${escapeMd(ce.competition.name)}*\n` : '';
  const flag = flagEmoji(person.country && person.country.iso2);
  const who = `${flag} **${escapeMd(person.name)}**`.trim();
  const parts = [...items]
    .sort((a, b) => (a.type === 'single' ? 0 : 1) - (b.type === 'single' ? 0 : 1))
    .map(
      (it) =>
        `**${formatValue(ce.event.id, it.type, it.attemptResult)}** ${typeLabel(ce.event.id, it.type)} (${tagText(feed.labels, it.tag)})`
    );
  const solves = formatAttempts(ce.event.id, res.attempts);
  const solvesLine = solves ? `\nSolves: ${solves}` : '';
  return `${title}${who} · ${escapeMd(ce.event.name)} (${escapeMd(res.round.name)}): ${parts.join(' + ')}${solvesLine}`.slice(0, 1900);
}

// ---------------------------------------------------------------------------
// The "already announced" table (live_pings)
// ---------------------------------------------------------------------------

const keyOf = (resultId, type, value) => `${resultId}|${type}|${value}`;

async function loadPings(feedId, extraFilter) {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await sb(
      'GET',
      `/rest/v1/live_pings?feed=eq.${encodeURIComponent(feedId)}${extraFilter}` +
        `&select=result_id,type,value,wca_id,event_id&order=result_id,type,value&limit=1000&offset=${offset}`
    );
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

// A real run must never post without knowing what was announced; a dry run just carries on.
async function loadPingsSafe(feedId, extraFilter) {
  // A look-back is for seeing past results again, so what was saved is ignored.
  if (MAX_AGE_OVERRIDE) return [];
  try {
    return await loadPings(feedId, extraFilter);
  } catch (e) {
    if (!DRY_RUN) throw e;
    console.warn(`[${feedId}] could not read live_pings (${e.message}); dry run continues with an empty table`);
    return [];
  }
}

async function savePings(rows) {
  if (DRY_RUN || !rows.length) return;
  for (let i = 0; i < rows.length; i += 200) {
    await sb('POST', '/rest/v1/live_pings?on_conflict=feed,result_id,type,value', rows.slice(i, i + 200), {
      Prefer: 'resolution=ignore-duplicates,return=minimal',
    });
  }
}

async function deliver(ctx, text, mentionIds) {
  // Optional role ping ("mentionRoleId" in live-feeds.json): the role is put in front of every message.
  const content = ctx.roleId ? `<@&${ctx.roleId}> ${text}` : text;
  if (DRY_RUN) {
    console.log(`[dry run] would post to ${ctx.feedId}:\n${content}\n`);
    return true;
  }
  const allowed = { parse: [] };
  if (mentionIds.length) allowed.users = mentionIds;
  if (ctx.roleId) allowed.roles = [ctx.roleId];
  const ok = await postDiscord(ctx.webhook, { content, allowed_mentions: allowed });
  if (POST_DELAY_MS > 0) await sleep(POST_DELAY_MS);
  return ok;
}

// ---------------------------------------------------------------------------
// WCA Live lookups
// ---------------------------------------------------------------------------

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// Competition dates are local dates, so look one day either side of today (UTC).
async function findCompetitions() {
  const found = new Map();
  const from = isoDay(Date.now() - 6 * 86400000);
  const r = await live(`{ competitions(from:"${from}", limit:${COMPETITION_LIMIT}) { id name wcaId startDate endDate } }`);
  if (!r.data || !r.data.competitions) {
    throw new Error(`competition list failed: ${JSON.stringify(r.errors || r).slice(0, 200)}`);
  }
  const list = r.data.competitions;
  if (list.length >= COMPETITION_LIMIT) {
    console.warn(`The competition list hit its limit of ${COMPETITION_LIMIT}; a running competition could be missing. Use LIVE_COMPETITION_IDS.`);
  }
  const earliestEnd = isoDay(Date.now() - 86400000);
  const latestStart = isoDay(Date.now() + 86400000);
  for (const c of list) {
    if (c.startDate <= latestStart && c.endDate >= earliestEnd) found.set(String(c.id), c);
  }
  for (const id of (process.env.LIVE_COMPETITION_IDS || '').split(',').map((s) => s.trim())) {
    if (/^[0-9]+$/.test(id) && !found.has(id)) found.set(id, { id, name: null });
  }
  return [...found.values()];
}

async function loadCompetition(id) {
  if (detailCache.has(id)) return detailCache.get(id);
  const r = await live(
    `{ competition(id:"${id}") { id name wcaId competitors { wcaId name } competitionEvents { event { id name } rounds { id name number } } } }`
  );
  const c = r.data && r.data.competition;
  let detail = null;
  if (c) {
    const rounds = [];
    for (const ce of c.competitionEvents || []) {
      const sorted = [...(ce.rounds || [])].sort((a, b) => (a.number || 0) - (b.number || 0));
      for (const rd of sorted) {
        rounds.push({ id: String(rd.id), name: rd.name, eventId: ce.event.id, eventName: ce.event.name });
      }
    }
    detail = { id: String(c.id), name: c.name, competitors: c.competitors || [], rounds };
  } else {
    console.warn(`Could not read competition ${id}: ${JSON.stringify(r.errors || r).slice(0, 200)}`);
  }
  detailCache.set(id, detail);
  return detail;
}

// Rounds are fetched several at a time (GraphQL aliases) to keep the number of requests low.
async function loadRoundResults(rounds) {
  const out = new Map();
  for (let i = 0; i < rounds.length; i += ROUND_BATCH) {
    const chunk = rounds.slice(i, i + ROUND_BATCH);
    const body = chunk
      .map(
        (rd, j) =>
          `r${j}: round(id:"${rd.id}") { id results { id enteredAt best average singleRecordTag averageRecordTag attempts { result } person { wcaId name } } }`
      )
      .join(' ');
    const r = await live(`{ ${body} }`);
    if (r.errors) console.warn(`Round query reported errors: ${JSON.stringify(r.errors).slice(0, 200)}`);
    chunk.forEach((rd, j) => {
      const round = r.data && r.data[`r${j}`];
      if (round) out.set(rd.id, round.results || []);
    });
    await sleep(250);
  }
  return out;
}

async function loadMembers(slugs) {
  const members = new Map(); // WCA ID -> name typed by the list owner (or null)
  for (const slug of slugs) {
    const lists = await sb('GET', `/rest/v1/lists?slug=eq.${encodeURIComponent(slug)}&select=id`);
    if (!lists.length) {
      console.warn(`List "${slug}" not found`);
      continue;
    }
    const rows = await sb(
      'GET',
      `/rest/v1/list_members?list_id=eq.${lists[0].id}&select=wca_id,display_name&order=wca_id&limit=1000`
    );
    for (const row of rows) members.set(String(row.wca_id).toUpperCase(), row.display_name || null);
  }
  return members;
}

// A made-up ping built with the real formatting, for checking the channel and how Discord shows it.
function sampleMessage(feed) {
  const attempts = [1300, 1100, 1250, 1200, 1400].map((result) => ({ result }));
  if (feed.type === 'records') {
    return recordMessage(feed, [
      {
        tag: 'NR',
        type: 'average',
        attemptResult: 1250,
        result: {
          id: 'sample',
          attempts,
          person: { name: 'Example Person', country: { iso2: 'NZ' } },
          round: { name: 'Final', competitionEvent: { competition: { name: 'Example Open 2026' }, event: { id: '333', name: '3x3x3 Cube' } } },
        },
      },
    ]);
  }
  const far = feed.groupRecords !== false ? { previous: { value: 1290, wcaId: 'EXAMPLE2' } } : null;
  const g = {
    round: { eventId: '333', eventName: '3x3x3 Cube', name: 'Final' },
    wcaId: 'EXAMPLE1',
    name: 'Example Person',
    attempts,
    entries: [{ type: 'average', value: 1250, tag: 'PR', far }],
    stats:
      feed.groupStats !== false
        ? { eventRank: { average: 3 }, sor: { average: { from: 5, to: 4 } }, kinch: { from: 4, to: 2 } }
        : null,
  };
  return groupMessage(feed, 'Example Open 2026', g, (id) => (id === 'EXAMPLE2' ? 'Another Person' : id));
}

// The site's own ranking code (docs/js/rankings-core.js, plain ES module without imports), so the numbers agree with it.
let rankingsCore;
async function loadRankingsCore() {
  if (rankingsCore !== undefined) return rankingsCore;
  try {
    const source = fs.readFileSync(RANKINGS_CORE, 'utf8');
    rankingsCore = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  } catch (e) {
    console.warn(`Could not load the site's ranking code (${e.message}); the rank and Sum of Ranks / Kinch lines are left out`);
    rankingsCore = null;
  }
  return rankingsCore;
}

// Competition ranking: 1 + the number of people strictly ahead.
function positionsOf(rows, key, higherIsBetter) {
  const out = new Map();
  for (const row of rows) {
    const ahead = rows.filter((o) => (higherIsBetter ? o[key] > row[key] : o[key] < row[key])).length;
    out.set(row.wcaId, ahead + 1);
  }
  return out;
}

function snapshotOf(ranking) {
  const eventRank = new Map();
  for (const ev of ranking.events) {
    for (const type of ['single', 'average']) {
      for (const row of ev[type]) eventRank.set(`${ev.id}|${type}|${row.wcaId}`, row.rank);
    }
  }
  return {
    eventRank,
    sor: {
      single: positionsOf(ranking.sumOfRanks.single, 'total', false),
      average: positionsOf(ranking.sumOfRanks.average, 'total', false),
    },
    kinch: positionsOf(ranking.kinch.overall, 'score', true),
  };
}

function applyResult(state, wcaId, eventId, type, value) {
  if (!state.has(wcaId)) state.set(wcaId, {});
  const events = state.get(wcaId);
  if (!events[eventId]) events[eventId] = { single: null, average: null };
  const current = events[eventId][type];
  if (!(current > 0) || value < current) events[eventId][type] = value;
}

// Official bests of everyone on the list from the WCA API (as of the last results upload, so they do not
// include a competition that is still running). If anyone cannot be read, `complete` is false and no FaR is claimed.
async function loadOfficialBests(wcaIds) {
  const bests = new Map(); // "eventId|type" -> { value, wcaId }
  const names = new Map();
  const people = new Map(); // wcaId -> { eventId: { single, average } }
  let complete = true;
  for (const wcaId of wcaIds) {
    try {
      const res = await request(
        `https://www.worldcubeassociation.org/api/v0/persons/${encodeURIComponent(wcaId)}`,
        { headers: { accept: 'application/json', 'user-agent': 'fa-live-bot' } },
        `WCA API ${wcaId}`
      );
      if (!res.ok) {
        complete = false;
        console.warn(`WCA API: could not read ${wcaId} (HTTP ${res.status})`);
        continue;
      }
      const data = await res.json();
      if (data.person && data.person.name) names.set(wcaId, data.person.name);
      const own = {};
      people.set(wcaId, own);
      for (const [eventId, rec] of Object.entries(data.personal_records || {})) {
        own[eventId] = {
          single: (rec && rec.single && rec.single.best) || null,
          average: (rec && rec.average && rec.average.best) || null,
        };
        for (const type of ['single', 'average']) {
          const value = rec && rec[type] && rec[type].best;
          if (!(value > 0)) continue;
          const key = `${eventId}|${type}`;
          const current = bests.get(key);
          if (!current || value < current.value) bests.set(key, { value, wcaId });
        }
      }
    } catch (e) {
      complete = false;
      console.warn(`WCA API: could not read ${wcaId} (${e.message})`);
    }
    await sleep(400);
  }
  return { bests, names, people, complete };
}

// ---------------------------------------------------------------------------
// Feeds
// ---------------------------------------------------------------------------

async function runGroupFeed(feed, ctx) {
  const maxAgeMs = (MAX_AGE_OVERRIDE || feed.maxAgeMinutes || DEFAULT_MAX_AGE_MINUTES) * 60000;
  const maxPosts = MAX_POSTS_OVERRIDE || feed.maxPostsPerRun || DEFAULT_MAX_POSTS;
  const tags = new Set(feed.tags || ['PR', 'NR', 'CR', 'WR']);
  const wantFar = feed.groupRecords !== false;
  const wantStats = feed.groupStats !== false;
  let official = null; // official bests of the list, read once per run and only when something is to be posted
  let saved = null; // what was seen for this feed at any competition in the last 3 weeks (the WCA API lags a week)
  const getSaved = async () =>
    saved ||
    (saved = await loadPingsSafe(feed.id, `&created_at=gte.${encodeURIComponent(new Date(Date.now() - 21 * 86400000).toISOString())}`));

  const members = await loadMembers(feed.lists || []);
  console.log(`[${feed.id}] tracking ${members.size} people`);
  if (!members.size) return;

  const competitions = await findCompetitions();
  if (!competitions.length) {
    console.log(`[${feed.id}] no competition in progress`);
    return;
  }

  let posted = 0;
  let silent = 0;
  let held = 0;
  for (const comp of competitions) {
    const detail = await loadCompetition(String(comp.id));
    if (!detail) continue;
    const trackedIds = new Set(
      detail.competitors.filter((c) => c.wcaId && members.has(c.wcaId.toUpperCase())).map((c) => c.wcaId.toUpperCase())
    );
    if (!trackedIds.size) {
      console.log(`[${feed.id}] ${detail.name}: nobody from the list`);
      continue;
    }
    console.log(`[${feed.id}] ${detail.name}: ${trackedIds.size} from the list, ${detail.rounds.length} rounds`);

    const existing = await loadPingsSafe(feed.id, `&competition_id=eq.${detail.id}`);
    const seen = new Set(existing.map((r) => keyOf(r.result_id, r.type, r.value)));
    const best = new Map();
    for (const r of existing) {
      if (!r.wca_id) continue;
      const k = `${r.wca_id}|${r.event_id}|${r.type}`;
      if (!best.has(k) || r.value < best.get(k)) best.set(k, r.value);
    }

    const resultsByRound = await loadRoundResults(detail.rounds);
    const silentRows = [];
    const candidates = [];
    for (const round of detail.rounds) {
      for (const res of resultsByRound.get(round.id) || []) {
        const wcaId = res.person && res.person.wcaId ? res.person.wcaId.toUpperCase() : null;
        if (!wcaId || !trackedIds.has(wcaId)) continue;
        for (const type of ['single', 'average']) {
          const value = type === 'single' ? res.best : res.average;
          const tag = type === 'single' ? res.singleRecordTag : res.averageRecordTag;
          if (!tag || !tags.has(tag) || !(value > 0)) continue;
          const key = keyOf(res.id, type, value);
          if (seen.has(key)) continue;
          seen.add(key);

          const bestKey = `${wcaId}|${round.eventId}|${type}`;
          const previous = best.get(bestKey);
          const improves = previous === undefined || value < previous;
          if (improves) best.set(bestKey, value);
          const entered = Date.parse(res.enteredAt);
          const recent = Number.isNaN(entered) || Date.now() - entered <= maxAgeMs;

          const row = {
            feed: feed.id,
            result_id: String(res.id),
            type,
            value,
            wca_id: wcaId,
            event_id: round.eventId,
            round_id: round.id,
            competition_id: detail.id,
            tag,
            posted: false,
          };
          if (!(improves && recent)) silentRows.push(row);
          candidates.push({
            round,
            wcaId,
            name: members.get(wcaId) || (res.person && res.person.name) || wcaId,
            attempts: res.attempts,
            type,
            value,
            tag,
            row,
            post: improves && recent,
            enteredMs: Number.isNaN(entered) ? 0 : entered,
            far: null,
          });
        }
      }
    }

    // FaR: better than the best of everyone on the list. Judged in the order the results were entered, starting
    // from the official bests (WCA API) and what was already saved for this competition.
    const needOfficial = (wantFar || wantStats) && candidates.some((c) => c.post);
    if (needOfficial) official = official || (await loadOfficialBests([...members.keys()]));
    if (needOfficial && !official.complete) {
      console.warn(`[${feed.id}] could not read everyone's official bests, so this run leaves out FaR and the rank lines`);
    }
    if (wantFar && needOfficial) {
      if (official.complete) {
        const groupBest = new Map(official.bests);
        for (const r of await getSaved()) {
          if (!r.wca_id) continue;
          const k = `${r.event_id}|${r.type}`;
          const cur = groupBest.get(k);
          if (!cur || r.value < cur.value) groupBest.set(k, { value: r.value, wcaId: r.wca_id });
        }
        for (const c of [...candidates].sort((a, b) => a.enteredMs - b.enteredMs)) {
          const k = `${c.round.eventId}|${c.type}`;
          const cur = groupBest.get(k);
          if (c.post) {
            if (!cur || c.value < cur.value) c.far = { previous: cur || null };
            else if (c.value === cur.value && cur.wcaId !== c.wcaId) c.far = { tie: true, previous: cur };
          }
          if (!cur || c.value < cur.value) groupBest.set(k, { value: c.value, wcaId: c.wcaId });
        }
      }
    }

    // Rank in the list and the change in Sum of Ranks / Kinch position, with the site's own ranking code.
    // Judged in the order the results were entered: official bests + everything seen lately + this run's results.
    if (wantStats && needOfficial && official.complete) {
      const core = await loadRankingsCore();
      if (core) {
        const events = core.activeEvents();
        const state = new Map();
        for (const [id, evs] of official.people) state.set(id, JSON.parse(JSON.stringify(evs)));
        for (const r of await getSaved()) {
          if (r.wca_id && members.has(r.wca_id)) applyResult(state, r.wca_id, r.event_id, r.type, r.value);
        }
        const peopleNow = () => [...members.keys()].map((id) => ({ wcaId: id, name: id, countryIso2: null, events: state.get(id) || {} }));
        const resultGroups = new Map();
        for (const c of candidates) {
          const k = `${c.round.id}|${c.wcaId}`;
          if (!resultGroups.has(k)) resultGroups.set(k, { wcaId: c.wcaId, at: c.enteredMs, items: [] });
          const rg = resultGroups.get(k);
          rg.at = Math.min(rg.at, c.enteredMs);
          rg.items.push(c);
        }
        for (const rg of [...resultGroups.values()].sort((a, b) => a.at - b.at)) {
          const toPost = rg.items.filter((c) => c.post);
          const before = toPost.length ? snapshotOf(core.computeRankings(peopleNow(), events)) : null;
          for (const c of rg.items) applyResult(state, c.wcaId, c.round.eventId, c.type, c.value);
          if (!toPost.length) continue;
          const after = snapshotOf(core.computeRankings(peopleNow(), events));
          const stats = { eventRank: {}, sor: {}, kinch: { from: before.kinch.get(rg.wcaId), to: after.kinch.get(rg.wcaId) } };
          for (const c of toPost) {
            stats.eventRank[c.type] = after.eventRank.get(`${c.round.eventId}|${c.type}|${rg.wcaId}`);
            stats.sor[c.type] = { from: before.sor[c.type].get(rg.wcaId), to: after.sor[c.type].get(rg.wcaId) };
            c.stats = stats;
          }
        }
      }
    }

    const competitorNames = new Map(detail.competitors.filter((c) => c.wcaId).map((c) => [c.wcaId.toUpperCase(), c.name]));
    const nameOf = (id) => members.get(id) || (official && official.names.get(id)) || competitorNames.get(id) || id;

    const groups = new Map();
    for (const c of candidates) {
      if (!c.post) continue;
      const gkey = `${c.round.id}|${c.wcaId}`;
      if (!groups.has(gkey)) {
        groups.set(gkey, { round: c.round, wcaId: c.wcaId, name: c.name, attempts: c.attempts, at: c.enteredMs, entries: [], rows: [] });
      }
      const g = groups.get(gkey);
      g.at = Math.min(g.at, c.enteredMs);
      g.entries.push({ type: c.type, value: c.value, tag: c.tag, far: c.far });
      if (c.stats) g.stats = c.stats;
      g.rows.push({ ...c.row, posted: true });
    }

    await savePings(silentRows);
    silent += silentRows.length;
    for (const g of [...groups.values()].sort((a, b) => a.at - b.at)) {
      if (posted >= maxPosts) {
        held++;
        continue;
      }
      const discordId = feed.discordIds && feed.discordIds[g.wcaId];
      const ok = await deliver(ctx, groupMessage(feed, detail.name, g, nameOf), discordId ? [String(discordId)] : []);
      if (ok) {
        posted++;
        await savePings(g.rows);
      } else {
        console.error(`[${feed.id}] could not post for ${g.wcaId}; it will be retried next run`);
      }
    }
  }
  console.log(
    `[${feed.id}] ${DRY_RUN ? 'would post' : 'posted'} ${posted}, ${DRY_RUN ? 'would save' : 'saved'} ${silent} silently, held back ${held}`
  );
}

const recordsQuery = (withCompetition) =>
  `{ recentRecords { tag type attemptResult result { id enteredAt attempts { result } person { wcaId name country { iso2 } } ` +
  `round { id name competitionEvent { ${withCompetition ? 'competition { name } ' : ''}event { id name } } } } } }`;

async function runRecordsFeed(feed, ctx) {
  const maxAgeMs = (MAX_AGE_OVERRIDE || feed.maxAgeMinutes || DEFAULT_MAX_AGE_MINUTES) * 60000;
  const maxPosts = MAX_POSTS_OVERRIDE || feed.maxPostsPerRun || DEFAULT_MAX_POSTS;
  const tags = new Set(feed.tags || ['NR', 'CR', 'WR']);
  const countries = new Set((feed.countries || []).map((c) => c.toUpperCase()));
  const worldwideTags = new Set(feed.worldwideTags || []); // these tags are announced whatever the person's country

  let r = await live(recordsQuery(true));
  if (!r.data) {
    console.warn(`[${feed.id}] the competition name is not available on records; continuing without it`);
    r = await live(recordsQuery(false));
  }
  if (!r.data || !r.data.recentRecords) throw new Error(`recentRecords failed: ${JSON.stringify(r.errors || r).slice(0, 200)}`);

  const wanted = r.data.recentRecords.filter((item) => {
    const person = item.result && item.result.person;
    if (!person || !tags.has(item.tag)) return false;
    if (countries.size && !worldwideTags.has(item.tag) && !(person.country && countries.has(person.country.iso2.toUpperCase()))) {
      return false;
    }
    return item.attemptResult > 0;
  });
  console.log(`[${feed.id}] ${wanted.length} matching records in WCA Live's recent list`);

  const since = encodeURIComponent(new Date(Date.now() - 45 * 86400000).toISOString());
  const existing = await loadPingsSafe(feed.id, `&created_at=gte.${since}`);
  const seen = new Set(existing.map((row) => keyOf(row.result_id, row.type, row.value)));

  wanted.sort((a, b) => Date.parse(a.result.enteredAt) - Date.parse(b.result.enteredAt));
  let posted = 0;
  let silent = 0;
  let held = 0;
  const silentRows = [];
  const toPost = new Map(); // result id -> { items, rows }
  for (const item of wanted) {
    const res = item.result;
    const key = keyOf(res.id, item.type, item.attemptResult);
    if (seen.has(key)) continue;
    seen.add(key);
    const entered = Date.parse(res.enteredAt);
    const recent = Number.isNaN(entered) || Date.now() - entered <= maxAgeMs;
    const row = {
      feed: feed.id,
      result_id: String(res.id),
      type: item.type,
      value: item.attemptResult,
      wca_id: res.person.wcaId || null,
      event_id: res.round.competitionEvent.event.id,
      round_id: String(res.round.id),
      competition_id: null,
      tag: item.tag,
      posted: false,
    };
    if (recent) {
      if (!toPost.has(String(res.id))) toPost.set(String(res.id), { items: [], rows: [] });
      const entry = toPost.get(String(res.id));
      entry.items.push(item);
      entry.rows.push({ ...row, posted: true });
    } else {
      silentRows.push(row);
    }
  }

  await savePings(silentRows);
  silent = silentRows.length;
  for (const entry of toPost.values()) {
    if (posted >= maxPosts) {
      held++;
      continue;
    }
    const ok = await deliver(ctx, recordMessage(feed, entry.items), []);
    if (ok) {
      posted++;
      await savePings(entry.rows);
    } else {
      console.error(`[${feed.id}] could not post a record; it will be retried next run`);
    }
  }
  console.log(
    `[${feed.id}] ${DRY_RUN ? 'would post' : 'posted'} ${posted}, ${DRY_RUN ? 'would save' : 'saved'} ${silent} silently, held back ${held}`
  );
}

// ---------------------------------------------------------------------------

async function main() {
  const config = JSON.parse(fs.readFileSync(FEEDS_FILE, 'utf8'));
  let webhooks = {};
  try {
    webhooks = JSON.parse(process.env.DISCORD_WEBHOOKS || '{}');
  } catch (e) {
    throw new Error('DISCORD_WEBHOOKS is not valid JSON');
  }
  console.log(`Live bot${DRY_RUN ? ' (DRY RUN: nothing is sent or saved)' : ''}`);

  let failed = false;
  for (const feed of config.feeds || []) {
    if (feed.enabled === false) continue;
    const webhook = webhooks[feed.id];
    if (!DRY_RUN) {
      if (!webhook) {
        console.warn(`[${feed.id}] no webhook for this feed in DISCORD_WEBHOOKS: skipped`);
        continue;
      }
      if (!/^https:\/\/(canary\.|ptb\.)?discord(app)?\.com\/api\/webhooks\//.test(webhook)) {
        console.error(`[${feed.id}] the webhook is not a Discord webhook address: skipped`);
        failed = true;
        continue;
      }
    }
    let roleId = null;
    if (feed.mentionRoleId !== undefined && feed.mentionRoleId !== '') {
      if (typeof feed.mentionRoleId === 'number') {
        console.warn(`[${feed.id}] mentionRoleId is a bare number, which loses its last digits: put the id in quotes. No role will be pinged`);
      } else if (/^[0-9]{5,25}$/.test(String(feed.mentionRoleId))) {
        roleId = String(feed.mentionRoleId);
      } else {
        console.warn(`[${feed.id}] mentionRoleId must be the numeric role id in quotes: no role will be pinged`);
      }
    }
    if (roleId) console.log(`[${feed.id}] pinging role ${roleId}`);
    const ctx = { feedId: feed.id, webhook, roleId };
    try {
      if (TEST_MESSAGE) {
        const text = `✅ Live bot test for the **${feed.id}** feed. A real ping looks like this:\n${sampleMessage(feed)}`;
        const ok = await deliver(ctx, text, []);
        console.log(`[${feed.id}] test message ${DRY_RUN ? 'printed' : ok ? 'sent' : 'FAILED'}`);
        if (!ok) failed = true;
        continue;
      }
      if (feed.type === 'group') await runGroupFeed(feed, ctx);
      else if (feed.type === 'records') await runRecordsFeed(feed, ctx);
      else console.warn(`[${feed.id}] unknown feed type "${feed.type}"`);
    } catch (e) {
      failed = true;
      console.error(`[${feed.id}] failed: ${e.message}`);
    }
  }
  if (failed) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}

module.exports = { main, formatValue, formatMultiBlind, formatAttempts, escapeMd };
