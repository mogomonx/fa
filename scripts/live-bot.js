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
 * Every ping is a Discord embed:
 *   - top card:    avatar + name, "2x2 PR SINGLE: 2.00", the solves (best green, worst red), "Achieved at: flag competition round"
 *   - bottom card: (group feeds only) "5th in FA", then SOR / KINCH / PR INCREASE rows, each with a value change and a position change
 *                  (PR INCREASE also shows the improvement in percent, for example "+0.35 (4.2%)")
 * The coloured parts are Discord "ansi" code blocks. Optional feed settings in live-feeds.json:
 *   "colors": false         plain code blocks, no colours (if a phone does not show them)
 *   "embedColor": "#RRGGBB" the stripe on the left of the embeds (default: green for PRs, gold for records)
 *   "avatars": false        do not look up WCA avatars
 *   "groupName": "FA"       how the group is called in "5th in FA" (default: the list slug in capitals)
 *   "recordLabel": "FaR"    how a group record is called (default: FaR for a short name, "<name> record" otherwise)
 *
 * Quiet messages (no ping) of a group feed:
 *   - round overviews:  when a round has finished, the group members ranked by place in the round (a result that is a member's
 *                       2nd or 3rd best ever shows as PR2 / PR3), with a footer such as "4 PRs · 1 NR · 2 PR2s · 5 advancing"
 *   - weekend overview: Monday morning (pings the role), a header with the tally of PRs / NRs / FaRs / podiums, every member's PRs and podiums per
 *                       competition (with a line for whoever got the most PRs there) and the next upcoming competitions
 *   - weekly movers:   in the weekend overview, who climbed or dropped most in Sum of Ranks (single, average) and Kinch compared
 *                       with the snapshot of the Monday before (table ranking_snapshots; "weeklyMovers": false in
 *                       weekendOverview switches it off)
 *   - upcoming preview: 8am the day before a competition starts, the competition with its events and who is going
 *                       (competitions that start on the same day share one post)
 *
 * More on group feeds:
 *   - corrections:  when WCA Live later makes an announced result slower (or a DNF), the original Discord message is edited
 *                   ("Corrected · was 7.00"), not posted again (needs the message_id column of live_pings)
 *   - milestones:   a quiet "🎉 50th competition" message when a member is at a competition-count milestone (MILESTONES below),
 *                   counted from their WCA results plus the competition they are at
 *   - PR streaks:   "🔥 PR streak: 5 competitions in a row" on a member's first PR message of a competition, from their WCA
 *                   results (competitions in the order the WCA recorded them; a tied PR counts)
 *   Settings in the feed: "corrections": false, "milestones": false or { "list": [10, 25, ...] }, "streaks": false.
 *
 * Watchdog: problems go to a private admin channel (the "admin" key in DISCORD_WEBHOOKS; without it they only go to the log):
 *   - a round that WCA Live would not let the bot read, a competition with an unfinished round of group members where no new
 *     result has come in for hours (silentHours, default 3, only between dayStart 8 and dayEnd 20 local time), a failed run or
 *     step, Discord refusing a message, upcoming.json unreadable, WCA history unreadable for the weekend overview.
 *   Each problem is sent once (remembered in live_pings as "watchdog:<kind>:<key>"). Settings in the feed: "watchdog": false, or
 *   { "enabled": true, "silentHours": 3, "timezone": "Australia/Brisbane", "dayStart": 8, "dayEnd": 20 }.
 *
 * Environment:
 *   SUPABASE_URL, SUPABASE_SERVICE_KEY   repository secrets (already used by the other workflows)
 *   DISCORD_WEBHOOKS                     JSON: {"fa": "<webhook url>", "oceania": "<webhook url>"}
 *   DRY_RUN=true (or --dry-run)          print what would be posted; send nothing, save nothing
 *   MAX_AGE_MINUTES=1440                 manual testing: look back this far and ignore what was already saved
 *                                        (a real run then posts old results again; a dry run only prints them)
 *   MAX_POSTS=3                          manual testing: post at most this many messages per feed
 *   TEST_MESSAGE=true                    only send a sample message to each feed's channel (and a test alert to the admin
 *                                        channel), then stop
 *   UPCOMING_PREVIEW=true                manual testing: only the upcoming preview, now, for the next competition day
 *                                        (nothing is saved or checked, so it never blocks the real preview)
 *   LIVE_COMPETITION_IDS="11886,11900"   extra WCA Live competition ids to check (optional)
 *
 * Rules that keep it quiet and safe:
 *   - A result is only announced if it was entered in the last maxAgeMinutes (default 180). Older tagged
 *     results are saved silently, so the first run, or a run after downtime, never floods the channel.
 *   - Group feeds only announce a result that beats what was already announced for that person, event and
 *     single/average at that competition, whatever the tag means exactly.
 *   - Group feeds (groupStats: true) add "3rd in FA" and the SoR / Kinch / PR increase rows, worked out
 *     with the site's own docs/js/rankings-core.js so the numbers agree with the site.
 *   - Group feeds mark an FA record ("FaR", groupRecords: true): a result better than the best official result of
 *     everyone on the list (WCA API) and than anything already announced for the list at that competition.
 *   - Nothing is saved as announced unless Discord accepted the message, so a failure is retried next run.
 *   - An enabled feed without a webhook in DISCORD_WEBHOOKS makes the run fail (red in the Actions tab).
 */

const fs = require('fs');
const path = require('path');

const LIVE_API = 'https://live.worldcubeassociation.org/api';
const WCA_API = 'https://www.worldcubeassociation.org/api/v0';
const DRY_RUN = process.argv.includes('--dry-run') || String(process.env.DRY_RUN || '').toLowerCase() === 'true';
const FEEDS_FILE = process.env.FEEDS_FILE || path.join(__dirname, '..', 'live-feeds.json');
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const POST_DELAY_MS = Number(process.env.POST_DELAY_MS !== undefined ? process.env.POST_DELAY_MS : 700);
const DEFAULT_MAX_AGE_MINUTES = 180;
const DEFAULT_MAX_POSTS = 40;
// Manual testing only (the 15-minute schedule never sets these): look further back than maxAgeMinutes, and cap the posts.
const MAX_AGE_OVERRIDE = Number(process.env.MAX_AGE_MINUTES) || 0;
// Catch-up: like MAX_AGE_MINUTES it looks further back, but what was already announced is still remembered, so only
// results that were missed (for example during an outage) are posted, never repeats.
const CATCH_UP = Number(process.env.CATCH_UP_MINUTES) || 0;
const WINDOW_OVERRIDE = MAX_AGE_OVERRIDE || CATCH_UP;
const MAX_POSTS_OVERRIDE = Number(process.env.MAX_POSTS) || 0;
const TEST_MESSAGE = String(process.env.TEST_MESSAGE || '').toLowerCase() === 'true';
// Manual testing: run only the weekend overview now (for the most recent Friday-Sunday), whatever the day and time.
const FORCE_WEEKEND = String(process.env.WEEKEND_OVERVIEW || '').toLowerCase() === 'true';
// Manual testing: run only the upcoming preview now, for the next competition day, whatever the day and time.
const FORCE_PREVIEW = String(process.env.UPCOMING_PREVIEW || '').toLowerCase() === 'true';
// Manual testing: only the round overviews (no PR messages, no weekend overview). With MAX_AGE_MINUTES it looks further back.
const OVERVIEWS_ONLY = String(process.env.OVERVIEWS_ONLY || '').toLowerCase() === 'true';
// Manual testing: run only this feed id (not case sensitive).
const ONLY_FEED = String(process.env.ONLY_FEED || '').trim().toLowerCase();
const RANKINGS_CORE = process.env.RANKINGS_CORE || path.join(__dirname, '..', 'docs', 'js', 'rankings-core.js');
const ROUND_BATCH = 8;
// Competition-count milestones: a message when a member is at their 10th, 25th, ... competition.
const MILESTONES = [10, 25, 50, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1000];
const COMPETITION_LIMIT = 300;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const detailCache = new Map();
const personCache = new Map();
const competitionCountryCache = new Map();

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

// Public WCA API read that never throws: null when anything goes wrong (the ping is then sent without that detail).
async function fetchJson(url, label) {
  try {
    const res = await request(url, { headers: { accept: 'application/json', 'user-agent': 'fa-live-bot' } }, label);
    if (!res.ok) {
      console.warn(`${label}: HTTP ${res.status}`);
      return null;
    }
    return await res.json();
  } catch (e) {
    console.warn(`${label}: ${e.message}`);
    return null;
  }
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

// Returns the id of the posted message (the webhook is called with wait=true), or true when Discord gave none, or false.
async function postDiscord(url, payload) {
  const target = url + (url.includes('?') ? '&' : '?') + 'wait=true';
  for (let attempt = 1; attempt <= 5; attempt++) {
    let res;
    try {
      res = await fetch(target, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      await sleep(attempt * 2000);
      continue;
    }
    if (res.ok) {
      const info = await res.json().catch(() => null);
      return info && info.id ? String(info.id) : true;
    }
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

// Reads (GET, returns the message) or edits (PATCH, returns true) a message the webhook posted. null when it is gone or fails.
async function discordMessage(webhook, id, method, payload) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    let res;
    try {
      res = await fetch(`${webhook}/messages/${encodeURIComponent(id)}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: payload ? JSON.stringify(payload) : undefined,
      });
    } catch (e) {
      await sleep(attempt * 2000);
      continue;
    }
    if (res.ok) return method === 'GET' ? await res.json().catch(() => null) : true;
    if (res.status === 429) {
      const info = await res.json().catch(() => ({}));
      await sleep((Number(info.retry_after) || 1) * 1000 + 250);
      continue;
    }
    if (res.status >= 500) {
      await sleep(attempt * 2000);
      continue;
    }
    console.warn(`Discord ${method} of message ${id} failed (HTTP ${res.status})`);
    return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Formatting: values
// ---------------------------------------------------------------------------

const pad2 = (n) => String(n).padStart(2, '0');
const MEAN_EVENTS = new Set(['333bf', '444bf', '555bf', '666', '777', '333fm']);

const EVENT_SHORT = {
  '333': '3x3',
  '222': '2x2',
  '444': '4x4',
  '555': '5x5',
  '666': '6x6',
  '777': '7x7',
  '333bf': '3BLD',
  '333fm': 'FMC',
  '333oh': 'OH',
  clock: 'Clock',
  minx: 'Megaminx',
  pyram: 'Pyraminx',
  skewb: 'Skewb',
  sq1: 'Square-1',
  '444bf': '4BLD',
  '555bf': '5BLD',
  '333mbf': 'MBLD',
  fto: 'FTO',
};
const shortEvent = (eventId, eventName) => EVENT_SHORT[eventId] || eventName || eventId;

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
// Returns [{ text, kind }] with kind 'best', 'worst' or null (for the colours).
function solveParts(eventId, attempts) {
  const values = (attempts || []).map((a) => (a && typeof a.result === 'number' ? a.result : 0)).filter((v) => v !== 0);
  if (!values.length) return [];
  const parts = values.map((v) => ({ text: formatValue(eventId, 'single', v), kind: null }));
  if (values.length === 5) {
    const valid = values.map((v, i) => [v, i]).filter(([v]) => v > 0);
    const bestIdx = valid.length ? valid.reduce((a, b) => (b[0] < a[0] ? b : a))[1] : -1;
    const dnfIdx = values.findIndex((v) => v < 0);
    // The first of equal solves is the one in brackets (best and worst).
    let worstIdx = dnfIdx >= 0 ? dnfIdx : valid.length ? valid.reduce((a, b) => (b[0] > a[0] ? b : a))[1] : -1;
    if (worstIdx === bestIdx && bestIdx >= 0) worstIdx = values.findIndex((v, i) => i !== bestIdx && v === values[bestIdx]);
    if (bestIdx >= 0) {
      parts[bestIdx].text = `(${parts[bestIdx].text})`;
      parts[bestIdx].kind = 'best';
    }
    if (worstIdx >= 0 && worstIdx !== bestIdx) {
      parts[worstIdx].text = `(${parts[worstIdx].text})`;
      parts[worstIdx].kind = 'worst';
    }
  }
  return parts;
}

function formatAttempts(eventId, attempts) {
  return solveParts(eventId, attempts)
    .map((p) => p.text)
    .join(' ');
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

// WCA uses X-codes (XA, XE, ...) for multi-country competitions: there is no flag for those.
const competitionFlag = (iso2) => (iso2 && iso2[0].toUpperCase() !== 'X' ? flagEmoji(iso2) : '');

// Links in the embeds: the name goes to the WCA profile, the title to the round on WCA Live.
const profileUrl = (wcaId) => (wcaId && /^\d{4}[A-Z]{4}\d{2}$/.test(wcaId) ? `https://www.worldcubeassociation.org/persons/${wcaId}` : null);
const compUrl = (id) =>
  String(id).startsWith('wca-') ? `https://www.worldcubeassociation.org/competitions/${String(id).slice(4)}/live` : `https://live.worldcubeassociation.org/competitions/${id}`;
const roundUrl = (competitionId, roundId) =>
  competitionId && roundId ? `${compUrl(competitionId)}/rounds/${String(roundId).split('~').pop()}` : null;
// A person's results from one poll share a message; Discord allows 10 embeds, and a result takes up to 2 (top + stats card).
const CARDS_PER_MESSAGE = 5;

function ordinal(n) {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
}

// "1 PR", "4 PRs"
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const groupLabel = (feed) => feed.groupName || String((feed.lists && feed.lists[0]) || 'group').toUpperCase();
function recordLabel(feed) {
  if (feed.recordLabel) return feed.recordLabel;
  const name = groupLabel(feed);
  return name.length <= 3 ? `${name[0].toUpperCase()}${name.slice(1).toLowerCase()}R` : `${name} record`;
}

// ---------------------------------------------------------------------------
// Formatting: Discord embeds
// ---------------------------------------------------------------------------

const GREEN = '32';
const RED = '31';
const COLOR_PR = 0x3ba55c;
const COLOR_RECORD = 0xf2b632;

// Coloured text works inside ```ansi code blocks; with colors:false the same lines are plain.
function paint(useColor, code, text) {
  return useColor && code ? `\u001b[${code}m${text}\u001b[0m` : text;
}
const deltaColor = (n) => (n > 0 ? GREEN : n < 0 ? RED : null);
function codeBlock(lines, useColor) {
  return '```' + (useColor ? 'ansi' : '') + '\n' + lines.join('\n') + '\n```';
}

function embedColor(feed, tags) {
  const c = feed.embedColor;
  if (typeof c === 'number') return c;
  if (typeof c === 'string' && /^#?[0-9a-f]{6}$/i.test(c)) return parseInt(c.replace('#', ''), 16);
  return tags.some((t) => t !== 'PR') ? COLOR_RECORD : COLOR_PR;
}

const roundLabelOf = (round) => (round && round.number ? `R${round.number}` : (round && round.name) || '');

// "2x2 PR SINGLE: 2.00" (a single and an average from the same round: "3x3 PR SINGLE: 8.00 + PR AVERAGE: 10.50")
function titleOf(feed, eventId, eventName, entries) {
  const parts = entries.map((e) => {
    const tag = (feed.labels && feed.labels[e.tag]) || e.tag;
    return `${tag} ${typeLabel(eventId, e.type).toUpperCase()}: ${formatValue(eventId, e.type, e.value)}`;
  });
  return `${shortEvent(eventId, eventName)} ${parts.join(' + ')}`;
}

function solvesLine(feed, eventId, attempts) {
  const parts = solveParts(eventId, attempts);
  if (!parts.length) return '';
  const useColor = feed.colors !== false;
  const text = parts.map((p) => paint(useColor, p.kind === 'best' ? GREEN : p.kind === 'worst' ? RED : null, p.text)).join(', ');
  return `Solves: ${text}`;
}

function achievedLine(flag, competitionName, roundLabel) {
  const bits = [flag, competitionName ? escapeMd(competitionName) : '', roundLabel ? escapeMd(roundLabel) : ''].filter(Boolean);
  return bits.length ? `Achieved at: ${bits.join(' ')}` : '';
}

// The top card: avatar and name, the title, notes (FaR), the solves and where it happened.
function topEmbed(feed, o) {
  const useColor = feed.colors !== false;
  const parts = [];
  if (o.notes && o.notes.length) parts.push(o.notes.join('\n'));
  const solves = solvesLine(feed, o.eventId, o.attempts);
  if (solves) parts.push(codeBlock([solves], useColor));
  const at = achievedLine(o.flag, o.competitionName, o.roundLabel);
  if (at) parts.push(at);
  const embed = { color: o.color, title: o.title.slice(0, 256), description: parts.join('\n').slice(0, 4000) };
  if (o.titleUrl) embed.url = o.titleUrl;
  if (o.authorName) {
    embed.author = { name: String(o.authorName).slice(0, 250) };
    if (o.avatar) embed.author.icon_url = o.avatar;
    if (o.authorUrl) embed.author.url = o.authorUrl;
  }
  return embed;
}

// " · **FaR** · was 32.10 by Gemma Tolhurst" (nothing when it is not an FA record)
function farLine(feed, eventId, type, far, multi, nameOf) {
  if (!far) return '';
  const kind = multi ? ` (${typeLabel(eventId, type)})` : '';
  const previous = far.previous ? `${formatValue(eventId, type, far.previous.value)} by ${escapeMd(nameOf(far.previous.wcaId))}` : '';
  if (far.tie) return `**Ties ${recordLabel(feed)}**${kind}${previous ? ` · ${previous}` : ''}`;
  return `**${recordLabel(feed)}**${kind}${previous ? ` · was ${previous}` : ''}`;
}

// "⬆️ Passed A, B and C" (up to 3 names, then "+N more"); the ids come from the stats worked out in runGroupFeed.
function passedLine(feed, eventId, type, ids, multi, nameOf) {
  if (!ids || !ids.length) return '';
  const names = ids.slice(0, 3).map((id) => `**${escapeMd(nameOf(id))}**`);
  const rest = ids.length - names.length;
  const list = rest > 0 ? `${names.join(', ')} +${rest} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  return `⬆️ Passed ${list}${multi ? ` (${typeLabel(eventId, type)})` : ''}`;
}

// Change helpers: { n, text }. Positive n is always an improvement (green), negative a loss (red).
function intChange(from, to) {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  const d = from - to; // lower rank number / lower total = better
  return { n: d, text: `${d >= 0 ? '+' : '-'}${Math.abs(d)}` };
}
function positionChange(from, to) {
  const c = intChange(from, to);
  return c && { n: c.n, text: `${c.text} POSITION` };
}
function scoreChange(from, to) {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  const d = Math.round((to - from) * 100) / 100;
  return { n: d, text: `${d >= 0 ? '+' : '-'}${Math.abs(d).toFixed(2)}` };
}
// How much better the new personal best is than the one before it ("+0.35 (4.2%)"); null when there was none.
// Multi-blind has no percentage (points and time do not make one number).
function improvementOf(eventId, type, previous, now) {
  if (!(previous > 0) || !(now > 0)) return null;
  const sign = (d) => (d >= 0 ? '+' : '-');
  const pct = (d) => ` (${((Math.abs(d) / previous) * 100).toFixed(1)}%)`;
  if (eventId === '333mbf') {
    const points = (v) => 99 - (Math.floor(v / 10000000) % 100);
    const seconds = (v) => Math.floor(v / 100) % 100000;
    const d = points(now) - points(previous);
    if (d !== 0) return { n: d, text: `${sign(d)}${Math.abs(d)}` };
    const s = seconds(previous) - seconds(now); // same points: the time decides
    return { n: s, text: `${sign(s)}${Math.floor(Math.abs(s) / 60)}:${pad2(Math.abs(s) % 60)}` };
  }
  const d = previous - now;
  if (eventId === '333fm') {
    return { n: d, text: (type === 'average' ? `${sign(d)}${(Math.abs(d) / 100).toFixed(2)}` : `${sign(d)}${Math.abs(d)}`) + pct(d) };
  }
  return { n: d, text: `${sign(d)}${formatCentiseconds(Math.abs(d))}${pct(d)}` };
}

function statEntry(label, value, position) {
  return { label, v: value || { n: 0, text: '—' }, p: position || { n: 0, text: '—' } };
}

// The columns are as wide as the longest entry, so the longer "+0.35 (4.2%)" text still lines up.
function statRows(useColor, entries) {
  const lw = Math.max(...entries.map((r) => r.label.length)) + 1;
  const vw = Math.max(8, ...entries.map((r) => r.v.text.length));
  const pw = Math.max(...entries.map((r) => r.p.text.length)) + 1;
  return entries.map(
    (r) => r.label.padEnd(lw) + paint(useColor, deltaColor(r.v.n), r.v.text.padStart(vw)) + paint(useColor, deltaColor(r.p.n), r.p.text.padStart(pw))
  );
}

// The bottom card: "5th in FA", then SOR / KINCH / PR INCREASE rows (value change, position change).
function statsEmbed(feed, g, color) {
  const st = g.stats;
  if (!st) return null;
  const useColor = feed.colors !== false;
  const multi = g.entries.length > 1;
  const suffix = (type) => (multi ? (type === 'single' ? ' S' : ' A') : '');
  const group = groupLabel(feed);
  const places = g.entries
    .filter((e) => Number.isFinite(st.eventRank[e.type]))
    .map((e) => `${ordinal(st.eventRank[e.type])} in ${group}${multi ? ` (${e.type})` : ''}`);

  const entries = [];
  for (const e of g.entries) {
    const sor = st.sor[e.type];
    entries.push(statEntry(`SOR${suffix(e.type)}:`, sor && intChange(sor.total.from, sor.total.to), sor && positionChange(sor.pos.from, sor.pos.to)));
  }
  entries.push(statEntry('KINCH:', scoreChange(st.kinch.score.from, st.kinch.score.to), positionChange(st.kinch.pos.from, st.kinch.pos.to)));
  for (const e of g.entries) {
    const pr = st.pr[e.type];
    const value = pr && (improvementOf(g.round.eventId, e.type, pr.previous, pr.now) || { n: 0, text: 'NEW' });
    entries.push(statEntry(`PR INCREASE${multi ? suffix(e.type) : ''}:`, value, pr && positionChange(pr.posFrom, pr.posTo)));
  }

  const parts = [];
  if (places.length) parts.push(`**${places.join(' · ')}**`);
  parts.push(codeBlock(statRows(useColor, entries), useColor));
  return { color, description: parts.join('\n') };
}

// A group ping: the top card, plus the stats card when the ranking numbers could be worked out.
// opts.noAuthor: the second and later results of one person in a message leave out the name and avatar.
function groupMessage(feed, comp, g, nameOf = (id) => id, avatar = null, opts = {}) {
  const color = embedColor(feed, g.entries.map((e) => e.tag));
  const multi = g.entries.length > 1;
  const notes = g.entries.map((e) => farLine(feed, g.round.eventId, e.type, e.far, multi, nameOf)).filter(Boolean);
  for (const e of g.entries) {
    const line = passedLine(feed, g.round.eventId, e.type, g.stats && g.stats.passed && g.stats.passed[e.type], multi, nameOf);
    if (line) notes.push(line);
  }
  if (g.streak >= 2) notes.push(`🔥 PR streak: ${g.streak} competitions in a row`);
  const embeds = [
    topEmbed(feed, {
      color,
      authorName: opts.noAuthor ? null : g.name,
      authorUrl: profileUrl(g.wcaId),
      titleUrl: roundUrl(comp && comp.id, g.round.id),
      avatar: opts.noAuthor ? null : avatar,
      title: titleOf(feed, g.round.eventId, g.round.eventName, g.entries),
      notes,
      eventId: g.round.eventId,
      attempts: g.attempts,
      competitionName: comp && comp.name,
      flag: comp && comp.flag,
      roundLabel: roundLabelOf(g.round),
    }),
  ];
  const bottom = statsEmbed(feed, g, color);
  if (bottom) embeds.push(bottom);
  return { embeds };
}

// One message per result: a single and an average set in the same round come together. Top card only.
function recordMessage(feed, items, extra = {}) {
  const first = items[0];
  const res = first.result;
  const person = res.person || {};
  const ce = res.round.competitionEvent;
  const sorted = [...items].sort((a, b) => (a.type === 'single' ? 0 : 1) - (b.type === 'single' ? 0 : 1));
  const entries = sorted.map((it) => ({ type: it.type, value: it.attemptResult, tag: it.tag }));
  // NR depends on the person's nationality, so the person's flag stays in front of the name.
  const flag = flagEmoji(person.country && person.country.iso2);
  return {
    embeds: [
      topEmbed(feed, {
        color: embedColor(feed, entries.map((e) => e.tag)),
        authorName: `${flag} ${person.name || ''}`.trim(),
        authorUrl: profileUrl(person.wcaId),
        titleUrl: roundUrl(ce.competition && ce.competition.id, res.round.id),
        avatar: extra.avatar || null,
        title: titleOf(feed, ce.event.id, ce.event.name, entries),
        notes: [],
        eventId: ce.event.id,
        attempts: res.attempts,
        competitionName: ce.competition && ce.competition.name,
        flag: extra.competitionFlag || '',
        roundLabel: roundLabelOf(res.round),
      }),
    ],
  };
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
        `&select=*&order=result_id,type,value&limit=1000&offset=${offset}`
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

// Optional columns of live_pings that come from supabase/live-bot.sql: "far" (an announced FaR, counted in the weekend overview),
// "message_id" (the Discord message, so a correction can edit it) and, for the site's live page, "competition_name",
// "round_label", "attempts" and "entered_at". If the table does not have one yet, rows are saved
// without it, so a missing column can never stop the bot.
// competition_name, round_label, attempts and entered_at feed the site's live page.
const OPTIONAL_COLUMNS = ['far', 'message_id', 'competition_name', 'round_label', 'attempts', 'entered_at'];
const missingColumns = new Set();
const stripMissing = (row) => {
  if (!missingColumns.size) return row;
  const copy = { ...row };
  for (const c of missingColumns) delete copy[c];
  return copy;
};

async function savePings(rows) {
  if (DRY_RUN || !rows.length) return;
  const send = (list) =>
    sb('POST', '/rest/v1/live_pings?on_conflict=feed,result_id,type,value', list.map(stripMissing), { Prefer: 'resolution=ignore-duplicates,return=minimal' });
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    for (let attempt = 0; ; attempt++) {
      try {
        await send(chunk);
        break;
      } catch (e) {
        const column = OPTIONAL_COLUMNS.find((c) => !missingColumns.has(c) && new RegExp(`\\b${c}\\b`).test(e.message));
        if (!column || attempt >= OPTIONAL_COLUMNS.length) throw e;
        missingColumns.add(column);
        console.warn(`live_pings has no "${column}" column yet (run the SQL from the chat); saving without it${column === 'far' ? ', so FaRs are not counted in the weekend overview' : column === 'message_id' ? ', so corrections cannot edit messages' : ', so the live page on the site has less to show'}`);
      }
    }
  }
}

// Removes one saved row (used when a correction replaces it).
async function deletePing(row) {
  if (DRY_RUN) return;
  await sb(
    'DELETE',
    `/rest/v1/live_pings?feed=eq.${encodeURIComponent(row.feed)}&result_id=eq.${encodeURIComponent(row.result_id)}` +
      `&type=eq.${encodeURIComponent(row.type)}&value=eq.${row.value}`
  );
}

// What a dry run prints instead of sending (the colour codes are removed so the log stays readable).
function describeMessage(content, embeds) {
  const lines = [];
  if (content) lines.push(`content: ${content}`);
  embeds.forEach((e, i) => {
    lines.push(`--- embed ${i + 1} ---`);
    if (e.author) lines.push(`author: ${e.author.name}${e.author.icon_url ? `   (avatar: ${e.author.icon_url})` : ''}`);
    if (e.title) lines.push(`title: ${e.title}`);
    if (e.description) lines.push(e.description.replace(/\u001b\[[0-9;]*m/g, ''));
    if (e.footer) lines.push(`footer: ${e.footer.text}`);
  });
  return lines.join('\n');
}

// message: { content?, embeds?, ping? }. The role / person pings go in the message text, which is what Discord notifies on.
// ping: false sends the message without pinging anyone (for overviews and other quiet messages).
async function deliver(ctx, message, mentionIdsIn) {
  const quiet = message.ping === false;
  const mentionIds = quiet ? [] : mentionIdsIn;
  const roleId = quiet ? null : ctx.roleId;
  const pings = [];
  if (roleId) pings.push(`<@&${roleId}>`);
  for (const id of mentionIds) pings.push(`<@${id}>`);
  const content = [pings.join(' '), message.content].filter(Boolean).join(' ');
  const embeds = message.embeds || [];
  if (DRY_RUN) {
    console.log(`[dry run] would post to ${ctx.feedId}:\n${describeMessage(content, embeds)}\n`);
    return true;
  }
  const allowed = { parse: [] };
  if (mentionIds.length) allowed.users = mentionIds;
  if (roleId) allowed.roles = [roleId];
  const payload = { embeds, allowed_mentions: allowed };
  if (content) payload.content = content;
  const ok = await postDiscord(ctx.webhook, payload);
  if (POST_DELAY_MS > 0) await sleep(POST_DELAY_MS);
  return ok;
}

const DISCORD_WEBHOOK_RE = /^https:\/\/(canary\.|ptb\.)?discord(app)?\.com\/api\/webhooks\//;

// ---------------------------------------------------------------------------
// Watchdog: problems go to the private admin channel (the "admin" webhook), each one only once.
// ---------------------------------------------------------------------------

let ADMIN = null; // { feedId: 'admin', webhook, roleId: null }, set in main(); null = alerts only go to the log
const hashOf = (text) => {
  let h = 5381;
  for (const ch of String(text)) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
};
const COLOR_ALERT = 0xe5484d;

// kind + key identify the problem (it is remembered in live_pings, so it is only sent once). Never throws.
async function alertAdmin(feedId, kind, key, title, text) {
  try {
    console.warn(`[watchdog] ${title}: ${text}`);
    if (!ADMIN) return;
    const resultId = `watchdog:${kind}:${key}`;
    let canSave = true;
    try {
      if ((await loadPingsSafe(feedId, `&result_id=eq.${encodeURIComponent(resultId)}`)).length) return;
    } catch (e) {
      // Supabase is not readable (that is often the problem itself): without the memory, send at most one alert an hour.
      canSave = false;
      if (new Date().getUTCMinutes() >= 15) return;
    }
    if (canSave) {
      await savePings([
        { feed: feedId, result_id: resultId, type: 'single', value: 0, wca_id: null, event_id: '333', round_id: null, competition_id: null, tag: 'ALERT', posted: false },
      ]);
    }
    const embed = { color: COLOR_ALERT, title: `⚠️ ${title}`.slice(0, 256), description: String(text).slice(0, 4000), timestamp: new Date().toISOString() };
    await deliver(ADMIN, { embeds: [embed], ping: false }, []);
  } catch (e) {
    console.warn(`[watchdog] could not send an alert (${e.message})`);
  }
}

// ---------------------------------------------------------------------------
// WCA Live lookups
// ---------------------------------------------------------------------------

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// Competition dates are local dates, so look one day either side of today (UTC).
// ---------------------------------------------------------------------------
// The WCA website's own live results ("new system"). WCA Live is being phased out; both are read. Ids from here start
// with "wca-" (competition), then "~<round>" and "~<registration>", so they never clash with WCA Live's numbers.
// ---------------------------------------------------------------------------
const WCA_LIVE_V1 = 'https://www.worldcubeassociation.org/api/v1/competitions';
const isNew = (id) => String(id).startsWith('wca-');
const COMPETITORS_CACHE = process.env.OFFICIAL_CACHE ? path.join(path.dirname(process.env.OFFICIAL_CACHE), 'competitors.json') : null;
let competitorsCache;

// fetchJson gives null on failure; here a failure must be an error.
async function mustFetch(url, label) {
  const data = await fetchJson(url, label);
  if (!data) throw new Error(`${label} unreadable`);
  return data;
}

async function findNewCompetitions(from, to) {
  const found = new Map();
  for (let page = 1; page <= 20; page++) {
    const batch = await mustFetch(`${WCA_API}/competitions?scoretaking_software=internal&ongoing_and_future=${from}&per_page=100&page=${page}&end=${addDays(to, 7)}`, 'WCA competition list');
    const before = found.size;
    for (const c of batch) found.set(c.id, c);
    if (!batch.length || found.size === before) break;
  }
  return [...found.values()]
    .filter((c) => !c.cancelled_at && c.start_date <= to && c.end_date >= from)
    .map((c) => ({ id: `wca-${c.id}`, wcaId: c.id, name: c.name, startDate: c.start_date, endDate: c.end_date }));
}

// Competitors and rounds, from the public WCIF. Kept on disk (6 hours, like the official bests) because it is large.
async function loadNewCompetition(id) {
  const wcaId = id.slice(4);
  if (!competitorsCache) {
    try { competitorsCache = JSON.parse(fs.readFileSync(COMPETITORS_CACHE, 'utf8')); } catch { competitorsCache = {}; }
  }
  if (!competitorsCache[wcaId]) {
    const w = await mustFetch(`${WCA_API}/competitions/${encodeURIComponent(wcaId)}/wcif/public`, `WCIF ${wcaId}`);
    competitorsCache[wcaId] = {
      name: w.name,
      competitors: (w.persons || []).filter((x) => x.wcaId && x.registration && x.registration.status === 'accepted').map((x) => ({ wcaId: x.wcaId, name: x.name })),
      rounds: (w.events || []).flatMap((e) => (e.rounds || []).map((r, i) => ({ wcif: r.id, eventId: e.id, number: i + 1 }))),
    };
    if (COMPETITORS_CACHE) {
      try {
        fs.mkdirSync(path.dirname(COMPETITORS_CACHE), { recursive: true });
        fs.writeFileSync(COMPETITORS_CACHE, JSON.stringify(competitorsCache));
      } catch (e) { console.warn(`Could not save the competitor cache: ${e.message}`); }
    }
  }
  const c = competitorsCache[wcaId];
  const rounds = c.rounds.map((r) => ({ id: `${id}~${r.wcif}`, name: `Round ${r.number}`, number: r.number, eventId: r.eventId, eventName: EVENT_SHORT[r.eventId] || r.eventId }));
  return { id, name: c.name, wcaId, competitors: c.competitors, rounds };
}

const newRoundExtras = new Map();
async function loadNewRound(roundId) {
  const [compId, wcif] = roundId.split('~');
  const data = await mustFetch(`${WCA_LIVE_V1}/${encodeURIComponent(compId.slice(4))}/live/rounds/${wcif}`, `live round ${roundId}`);
  const people = new Map((data.competitors || []).map((x) => [x.id, x]));
  const results = (data.results || []).map((x) => {
    const person = people.get(x.registration_id) || {};
    return {
      id: `${roundId}~${x.registration_id}`,
      enteredAt: x.last_attempt_entered_at || x.entered_at || null,
      best: x.best,
      average: x.average,
      singleRecordTag: x.single_record_tag || null,
      averageRecordTag: x.average_record_tag || null,
      attempts: [...(x.attempts || [])].sort((a, b) => a.attempt_number - b.attempt_number).map((a) => ({ result: a.value })),
      person: { wcaId: person.wca_id || null, name: person.name, country: { iso2: person.country_iso2 } },
      ranking: x.global_pos,
      advancing: x.advancing,
    };
  });
  newRoundExtras.set(roundId, new Map(results.map((r) => [r.id, r])));
  // Only "true" is certain (no-shows stay blank); otherwise the usual checks decide.
  const finished = results.length > 0 && data.completed_competitors >= results.length ? true : undefined;
  return { results, finished };
}

// The new system's recent records, in the shape WCA Live's recentRecords has.
async function newRecords(wanted) {
  const list = await mustFetch(`${WCA_LIVE_V1}/live/records`, 'WCA live records');
  const out = [];
  for (const rec of list) {
    if (!wanted(rec)) continue;
    const compId = `wca-${rec.competition_id}`;
    const roundId = `${compId}~${rec.round_wcif_id}`;
    try {
      const { results } = await loadNewRound(roundId);
      const res = results.find((r) => r.person.name === rec.name && (rec.record_type === 'single' ? r.best : r.average) === rec.value);
      if (!res) continue;
      const number = Number((/-r(\d+)/.exec(rec.round_wcif_id) || [])[1]) || undefined;
      out.push({
        tag: rec.record_tag,
        type: rec.record_type,
        attemptResult: rec.value,
        result: {
          ...res,
          round: { id: roundId, number, name: `Round ${number}`, competitionEvent: { competition: { id: compId, name: rec.competition_name, wcaId: rec.competition_id }, event: { id: rec.event_id, name: EVENT_SHORT[rec.event_id] || rec.event_id } } },
        },
      });
    } catch (e) {
      console.warn(`Could not read the round of a record (${e.message})`);
    }
  }
  return out;
}

async function findCompetitions() {
  const found = new Map();
  const earliestEnd = isoDay(Date.now() - 86400000);
  const latestStart = isoDay(Date.now() + 86400000);
  const errors = [];
  try {
    const r = await live(`{ competitions(from:"${isoDay(Date.now() - 6 * 86400000)}", limit:${COMPETITION_LIMIT}) { id name wcaId startDate endDate } }`);
    if (!r.data || !r.data.competitions) throw new Error(JSON.stringify(r.errors || r).slice(0, 200));
    if (r.data.competitions.length >= COMPETITION_LIMIT) console.warn(`The WCA Live competition list hit its limit of ${COMPETITION_LIMIT}`);
    for (const c of r.data.competitions) if (c.startDate <= latestStart && c.endDate >= earliestEnd) found.set(String(c.id), c);
  } catch (e) {
    errors.push(`WCA Live: ${e.message}`);
  }
  try {
    for (const c of await findNewCompetitions(earliestEnd, latestStart)) found.set(c.id, c);
  } catch (e) {
    errors.push(`WCA website: ${e.message}`);
  }
  if (errors.length === 2) throw new Error(`competition list failed: ${errors.join('; ')}`);
  errors.forEach((e) => console.warn(`Competition list incomplete (${e})`));
  for (const id of (process.env.LIVE_COMPETITION_IDS || '').split(',').map((s) => s.trim())) {
    if (/^([0-9]+|wca-[A-Za-z0-9]+)$/.test(id) && !found.has(id)) found.set(id, { id, name: null });
  }
  return [...found.values()];
}

async function loadCompetition(id) {
  if (detailCache.has(id)) return detailCache.get(id);
  if (isNew(id)) {
    let found = null;
    try { found = await loadNewCompetition(id); } catch (e) { console.warn(`Could not read competition ${id}: ${e.message}`); }
    detailCache.set(id, found);
    return found;
  }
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
        rounds.push({ id: String(rd.id), name: rd.name, number: rd.number, eventId: ce.event.id, eventName: ce.event.name });
      }
    }
    detail = { id: String(c.id), name: c.name, wcaId: c.wcaId || null, competitors: c.competitors || [], rounds };
  } else {
    console.warn(`Could not read competition ${id}: ${JSON.stringify(r.errors || r).slice(0, 200)}`);
  }
  detailCache.set(id, detail);
  return detail;
}

// Which plain (number / text / yes-no) fields WCA Live offers on Round and Result, asked once per run. Optional fields
// (the place in the round, "advancing", "finished") are only requested when they exist, so a missing one can never
// break the whole query. The list is also printed in the log, which shows what Live offers.
let schemaFields;
async function loadSchemaFields() {
  if (schemaFields) return schemaFields;
  schemaFields = { round: new Set(), result: new Set() };
  try {
    const part = '{ fields { name type { kind name ofType { kind name } } } }';
    const r = await live(`{ round: __type(name:"Round") ${part} result: __type(name:"Result") ${part} }`);
    for (const key of ['round', 'result']) {
      for (const f of (r.data && r.data[key] && r.data[key].fields) || []) {
        const t = f.type && f.type.kind === 'NON_NULL' ? f.type.ofType : f.type;
        if (t && t.kind === 'SCALAR') schemaFields[key].add(f.name);
      }
    }
  } catch (e) {
    console.warn(`WCA Live: could not read the schema (${e.message}); round overviews are off`);
  }
  console.log(
    `WCA Live fields: Round [${[...schemaFields.round].join(', ') || 'unknown'}]; Result [${[...schemaFields.result].join(', ') || 'unknown'}]`
  );
  return schemaFields;
}

// Rounds are fetched several at a time (GraphQL aliases) to keep the number of requests low.
// Optional extras (ranking, advancing, finished) come from loadSchemaFields; out.meta holds each round's own fields.
async function loadRoundResults(rounds, fields = { round: new Set(), result: new Set() }) {
  const out = new Map();
  out.meta = new Map();
  out.failed = [];
  // Only the cheap round-level "finished" is asked here. The per-result extras (place, advancing) are fetched later for the
  // few rounds that need them (loadRoundExtras): asking for them on every result pushed the query over WCA Live's size limit.
  const roundExtra = ['finished'].filter((n) => fields.round.has(n)).join(' ');
  const resultFields = (withAttempts) =>
    `id enteredAt best average singleRecordTag averageRecordTag ${withAttempts ? 'attempts { result } ' : ''}person { wcaId name }`;

  // WCA Live refuses a query that is too complex (many rounds with many competitors). That fails the whole query, so it is
  // split in halves and retried; a single round that is still too big is read without the solves.
  async function load(chunk, withAttempts) {
    const body = chunk.map((rd, j) => `r${j}: round(id:"${rd.id}") { id ${roundExtra} results { ${resultFields(withAttempts)} } }`).join(' ');
    const r = await live(`{ ${body} }`);
    if (!r.data) {
      const reason = JSON.stringify(r.errors || r).slice(0, 160);
      if (chunk.length > 1) {
        const mid = Math.ceil(chunk.length / 2);
        await load(chunk.slice(0, mid), withAttempts);
        await load(chunk.slice(mid), withAttempts);
      } else if (withAttempts) {
        console.warn(`Round ${chunk[0].id} is too big to read with its solves (${reason}); trying without them`);
        await load(chunk, false);
      } else {
        console.error(`Round ${chunk[0].id} could not be read at all (${reason}): its results are skipped in this run`);
        out.failed.push(chunk[0].id);
      }
      return;
    }
    if (r.errors) console.warn(`Round query reported errors: ${JSON.stringify(r.errors).slice(0, 200)}`);
    chunk.forEach((rd, j) => {
      const round = r.data[`r${j}`];
      if (round) {
        out.set(rd.id, round.results || []);
        out.meta.set(rd.id, { finished: round.finished });
      }
    });
  }

  for (const rd of rounds.filter((x) => isNew(x.id))) {
    try {
      const { results, finished } = await loadNewRound(rd.id);
      out.set(rd.id, results);
      out.meta.set(rd.id, { finished });
    } catch (e) {
      console.error(`Round ${rd.id} could not be read (${e.message})`);
      out.failed.push(rd.id);
    }
    await sleep(100);
  }
  const old = rounds.filter((x) => !isNew(x.id));
  for (let i = 0; i < old.length; i += ROUND_BATCH) {
    await load(old.slice(i, i + ROUND_BATCH), true);
    await sleep(250);
  }
  if (out.failed.length) console.error(`${out.failed.length} round(s) could not be read; PRs in them are not announced this run`);
  return out;
}

// Place in the round and "advancing" for one finished round (a small query, only used for round overviews and podiums).
async function loadRoundExtras(roundId) {
  if (isNew(roundId)) return newRoundExtras.get(roundId) || null;
  const r = await live(`{ round(id:"${roundId}") { id results { id ranking advancing } } }`);
  const round = r.data && r.data.round;
  if (!round) {
    console.warn(`Could not read the places of round ${roundId}: ${JSON.stringify(r.errors || r).slice(0, 160)}`);
    return null;
  }
  return new Map((round.results || []).map((x) => [String(x.id), x]));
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

// Name and avatar of one person from the public WCA API (used by the records feed).
async function getPerson(wcaId) {
  if (personCache.has(wcaId)) return personCache.get(wcaId);
  const data = await fetchJson(`${WCA_API}/persons/${encodeURIComponent(wcaId)}`, `WCA API ${wcaId}`);
  const person = data && data.person;
  const result = person ? { name: person.name || null, avatar: avatarOf(person) } : null;
  personCache.set(wcaId, result);
  return result;
}

const avatarOf = (person) => (person && person.avatar && (person.avatar.thumb_url || person.avatar.url)) || null;

// The country (ISO 2 letters) a competition was held in, from the public WCA API; '' when unknown.
async function getCompetitionCountry(wcaId) {
  if (!wcaId) return '';
  if (competitionCountryCache.has(wcaId)) return competitionCountryCache.get(wcaId);
  const data = await fetchJson(`${WCA_API}/competitions/${encodeURIComponent(wcaId)}`, `WCA API competition ${wcaId}`);
  const iso = (data && (data.country_iso2 || (data.competition && data.competition.country_iso2))) || '';
  competitionCountryCache.set(wcaId, iso);
  return iso;
}

// A made-up ping built with the real formatting, for checking the channel and how Discord shows it.
function sampleMessage(feed) {
  const attempts = [1300, 1100, 1250, 1200, 1400].map((result) => ({ result }));
  if (feed.type === 'records') {
    return recordMessage(
      feed,
      [
        {
          tag: 'NR',
          type: 'average',
          attemptResult: 1250,
          result: {
            id: 'sample',
            attempts,
            person: { name: 'Example Person', country: { iso2: 'NZ' } },
            round: { name: 'Final', number: 3, competitionEvent: { competition: { name: 'Example Open 2026' }, event: { id: '333', name: '3x3x3 Cube' } } },
          },
        },
      ],
      { competitionFlag: flagEmoji('NZ') }
    );
  }
  const far = feed.groupRecords !== false ? { previous: { value: 1290, wcaId: 'EXAMPLE2' } } : null;
  const g = {
    round: { eventId: '333', eventName: '3x3x3 Cube', name: 'Final', number: 3 },
    wcaId: 'EXAMPLE1',
    name: 'Example Person',
    attempts,
    entries: [{ type: 'average', value: 1250, tag: 'PR', far }],
    stats:
      feed.groupStats !== false
        ? {
            eventRank: { average: 3 },
            sor: { average: { pos: { from: 5, to: 4 }, total: { from: 120, to: 117 } } },
            pr: { average: { previous: 1310, now: 1250, posFrom: 5, posTo: 3 } },
            kinch: { pos: { from: 4, to: 2 }, score: { from: 61.2, to: 61.55 } },
          }
        : null,
  };
  return groupMessage(feed, { name: 'Example Open 2026', flag: flagEmoji('NZ') }, g, (id) => (id === 'EXAMPLE2' ? 'Another Person' : id));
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

const valuesOf = (rows, key) => new Map(rows.map((row) => [row.wcaId, row[key]]));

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
    sorTotal: {
      single: valuesOf(ranking.sumOfRanks.single, 'total'),
      average: valuesOf(ranking.sumOfRanks.average, 'total'),
    },
    kinch: positionsOf(ranking.kinch.overall, 'score', true),
    kinchScore: valuesOf(ranking.kinch.overall, 'score'),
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
// include a competition that is still running), and their avatars. If anyone cannot be read, `complete` is
// false and no FaR is claimed.
//
// The reads are kept in a small file between runs (the workflow keeps it for 6 hours with actions/cache, path in
// OFFICIAL_CACHE), because the WCA only changes them when results are published. Only a complete read is cached.
function readOfficialCache(wcaIds) {
  const file = process.env.OFFICIAL_CACHE;
  if (!file || MAX_AGE_OVERRIDE) return null;
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Date.now() - c.fetchedAt > 8 * 3600000) return null;
    if ([...wcaIds].sort().join() !== Object.keys(c.raw).sort().join()) return null;
    console.log(`WCA API: using the official bests cached ${Math.round((Date.now() - c.fetchedAt) / 60000)} minutes ago`);
    return c.raw;
  } catch (e) {
    return null;
  }
}

function writeOfficialCache(raw) {
  const file = process.env.OFFICIAL_CACHE;
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ fetchedAt: Date.now(), raw }));
  } catch (e) {
    console.warn(`Could not write the official bests cache (${e.message})`);
  }
}

async function loadOfficialBests(wcaIds) {
  const raw = readOfficialCache(wcaIds) || {}; // wcaId -> { name, avatar, records }
  let complete = true;
  const cached = Object.keys(raw).length > 0;
  if (!cached) {
    for (const wcaId of wcaIds) {
      try {
        const res = await request(
          `${WCA_API}/persons/${encodeURIComponent(wcaId)}`,
          { headers: { accept: 'application/json', 'user-agent': 'fa-live-bot' } },
          `WCA API ${wcaId}`
        );
        if (!res.ok) {
          complete = false;
          console.warn(`WCA API: could not read ${wcaId} (HTTP ${res.status})`);
          continue;
        }
        const data = await res.json();
        raw[wcaId] = { name: (data.person && data.person.name) || null, avatar: avatarOf(data.person), records: data.personal_records || {} };
      } catch (e) {
        complete = false;
        console.warn(`WCA API: could not read ${wcaId} (${e.message})`);
      }
      await sleep(400);
    }
    if (complete) writeOfficialCache(raw);
  }
  const bests = new Map(); // "eventId|type" -> { value, wcaId }
  const names = new Map();
  const avatars = new Map();
  const people = new Map(); // wcaId -> { eventId: { single, average } }
  for (const [wcaId, entry] of Object.entries(raw)) {
    if (entry.name) names.set(wcaId, entry.name);
    if (entry.avatar) avatars.set(wcaId, entry.avatar);
    const own = {};
    people.set(wcaId, own);
    for (const [eventId, rec] of Object.entries(entry.records)) {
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
  }
  return { bests, names, avatars, people, complete };
}

// ---------------------------------------------------------------------------
// Feeds
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Round overviews: when a round has finished, one quiet (no ping) message ranks the group members who competed in it.
// ---------------------------------------------------------------------------

const COLOR_OVERVIEW = 0x4f7cff;
const MEDALS = ['🥇', '🥈', '🥉'];

// A round is finished when Live says so (the "finished" field, if it exists), or the next round of the event has
// results (that round has started), or (last resort, for finals) nearly every row is complete and nothing was entered
// in the last 10 minutes. Rows nobody has started are ignored, up to a few no-shows.
function looksComplete(results) {
  const hasData = (r) => (r.attempts || []).some((a) => a && a.result !== 0);
  const withData = results.filter(hasData);
  if (!withData.length) return false;
  const empty = results.length - withData.length;
  if (empty > Math.max(2, Math.floor(results.length * 0.05))) return false;
  const latest = Math.max(...results.map((r) => Date.parse(r.enteredAt) || 0));
  if (Date.now() - latest < 10 * 60000) return false;
  return withData.every(
    (r) => (r.attempts || []).every((a) => a && a.result !== 0) || (typeof r.average === 'number' && r.average !== 0)
  );
}

// Is a round finished? Live's own "finished" flag when it exists, else the next round of the event has results, else it
// looks complete (see looksComplete).
function isRoundFinished(detail, round, results, resultsByRound) {
  const next = detail.rounds.find((r) => r.eventId === round.eventId && (r.number || 0) === (round.number || 0) + 1);
  const meta = resultsByRound.meta && resultsByRound.meta.get(round.id);
  if (meta && typeof meta.finished === 'boolean') return meta.finished;
  if (next && (resultsByRound.get(next.id) || []).length > 0) return true;
  return looksComplete(results);
}

// Watchdog: a competition in progress where a round with group members is still unfinished, but no result has been entered for
// hours (daytime only: nobody is cubing overnight). Reported once per silence (a new result starts a new one).
async function checkSilence(feed, detail, trackedIds, resultsByRound) {
  const cfg = feed.watchdog === false ? null : typeof feed.watchdog === 'object' && feed.watchdog ? feed.watchdog : {};
  if (!cfg || cfg.enabled === false) return;
  const silentHours = cfg.silentHours || 3;
  const hour = localParts(Date.now(), cfg.timezone || 'Australia/Brisbane').hour;
  if (hour < (cfg.dayStart === undefined ? 8 : cfg.dayStart) || hour >= (cfg.dayEnd === undefined ? 20 : cfg.dayEnd)) return;
  const hasData = (r) => (r.attempts || []).some((a) => a && a.result !== 0) || (typeof r.best === 'number' && r.best !== 0);
  let newest = 0;
  const open = [];
  for (const round of detail.rounds) {
    const results = resultsByRound.get(round.id) || [];
    for (const r of results) if (hasData(r)) newest = Math.max(newest, Date.parse(r.enteredAt) || 0);
    if (!results.some((r) => r.person && r.person.wcaId && trackedIds.has(r.person.wcaId.toUpperCase()))) continue;
    if (!isRoundFinished(detail, round, results, resultsByRound)) open.push(`${shortEvent(round.eventId, round.eventName)} ${roundLabelOf(round)}`);
  }
  const silentFor = Date.now() - newest;
  if (!newest || !open.length || silentFor < silentHours * 3600000 || silentFor > 12 * 3600000) return;
  await alertAdmin(
    feed.id,
    'silent',
    `${detail.id}:${new Date(newest).toISOString().slice(0, 16)}`,
    `No new results at ${detail.name}`,
    `The newest result was entered <t:${Math.floor(newest / 1000)}:R>, but ${open.slice(0, 5).join(', ')}${open.length > 5 ? ` +${open.length - 5} more` : ''} ` +
      `with ${groupLabel(feed)} members ${open.length === 1 ? 'is' : 'are'} not finished. WCA Live may be stuck, or the competition is paused. ` +
      `${compUrl(detail.id)}`
  );
}

// The footer is a tally such as "4 PRs · 1 NR · 5 advancing" (records counted from the tags shown in the lines).
function roundOverviewMessage(feed, comp, round, isFinal, multiRound, rows, nameOf) {
  const tags = new Set(feed.tags || ['PR', 'NR', 'CR', 'WR']);
  const tagLabel = (tag) => (tag && (feed.labels && feed.labels[tag])) || tag;
  const tagText = (tag) => (tag && tags.has(tag) ? ` ${tagLabel(tag)}` : '');
  // A result WCA Live did not tag but that is the person's 2nd or 3rd best ever in that event and type shows as "PR2" / "PR3"
  // (res.levels comes from postRoundOverviews).
  const levelOf = (tag, level) => (tag && tags.has(tag) ? 0 : level >= 2 && level <= 3 ? level : 0);
  const levelText = (tag, level) => tagText(tag) || (levelOf(tag, level) ? ` PR${level}` : '');
  const levelCounts = new Map();
  const avgName = MEAN_EVENTS.has(round.eventId) ? 'mo3' : 'ao5';
  const tagCounts = new Map();
  let advancingCount = 0;
  const lines = rows.map((res, i) => {
    const parts = [];
    if (round.eventId !== '333mbf' && typeof res.average === 'number' && res.average !== 0) {
      parts.push(res.average > 0 ? `${formatValue(round.eventId, 'average', res.average)}${levelText(res.averageRecordTag, res.levels && res.levels.average)} ${avgName}` : `DNF ${avgName}`);
    }
    if (typeof res.best === 'number' && res.best !== 0) {
      parts.push(res.best > 0 ? `${formatValue(round.eventId, 'single', res.best)}${levelText(res.singleRecordTag, res.levels && res.levels.single)} single` : 'DNF single');
    }
    parts.push(`${ordinal(res.ranking)} in round`);
    const medal = isFinal && res.ranking <= 3 && res.best > 0 ? MEDALS[res.ranking - 1] : '';
    const advancing = !isFinal && res.advancing === true;
    if (advancing) advancingCount++;
    for (const t of [res.singleRecordTag, res.averageRecordTag]) {
      if (t && tags.has(t)) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
    }
    for (const [t, level] of [[res.singleRecordTag, res.levels && res.levels.single], [res.averageRecordTag, res.levels && res.levels.average]]) {
      const l = levelOf(t, level);
      if (l) levelCounts.set(l, (levelCounts.get(l) || 0) + 1);
    }
    const text = `${i + 1}. ${medal ? `${medal} ` : ''}${escapeMd(nameOf(res.person.wcaId.toUpperCase()))} - ${parts.join(', ')}`;
    return medal || advancing ? `**${text}**` : text;
  });
  let description = '';
  let shown = 0;
  for (const line of lines) {
    if (description.length + line.length + 1 > 3900) break;
    description += `${description ? '\n' : ''}${line}`;
    shown++;
  }
  if (shown < lines.length) description += `\n+${lines.length - shown} more`;
  const embed = {
    color: embedColor({ embedColor: feed.overviewColor || COLOR_OVERVIEW }, []),
    title: `${comp.name} - ${shortEvent(round.eventId, round.eventName)} ${roundLabelOf(round)}${isFinal && multiRound ? ' (Final)' : ''}`.slice(0, 256),
    description,
  };
  const url = roundUrl(comp.id, round.id);
  if (url) embed.url = url;
  const footer = [];
  for (const t of ['PR', 'NR', 'CR', 'WR']) {
    if (tagCounts.get(t)) footer.push(plural(tagCounts.get(t), tagLabel(t)));
  }
  for (const l of [2, 3]) if (levelCounts.get(l)) footer.push(plural(levelCounts.get(l), `PR${l}`));
  if (advancingCount) footer.push(`${advancingCount} advancing`);
  if (footer.length) embed.footer = { text: footer.join(' · ') };
  return { embeds: [embed], ping: false };
}

// Called once per competition after the PR messages. Posts at most once per round (remembered in live_pings as a row
// with result_id "round-overview:<round id>" and no person, which the PR logic ignores).
async function postRoundOverviews(feed, ctx, detail, trackedIds, resultsByRound, seen, nameOf, fields, levelFor) {
  const minMembers = feed.overviewMinMembers || 4;
  if (feed.roundOverviews === false || trackedIds.size < minMembers) return 0;
  if (!fields.result.has('ranking')) {
    console.warn(`[${feed.id}] WCA Live has no ranking field on results, so round overviews are skipped`);
    return 0;
  }
  const maxAgeMs = (WINDOW_OVERRIDE || feed.overviewMaxAgeMinutes || 360) * 60000;
  let posted = 0;
  for (const round of detail.rounds) {
    const results = resultsByRound.get(round.id) || [];
    if (!results.length) continue;
    const resultId = `round-overview:${round.id}`;
    if (seen.has(keyOf(resultId, 'single', 0))) continue;

    const sameEvent = detail.rounds.filter((r) => r.eventId === round.eventId);
    const number = round.number || 0;
    const isFinal = number === Math.max(...sameEvent.map((r) => r.number || 0));
    if (!isRoundFinished(detail, round, results, resultsByRound)) continue;
    seen.add(keyOf(resultId, 'single', 0));

    const row = {
      feed: feed.id,
      result_id: resultId,
      type: 'single',
      value: 0,
      wca_id: null,
      event_id: round.eventId,
      round_id: round.id,
      competition_id: detail.id,
      tag: 'OVERVIEW',
      posted: false,
    };
    const latest = Math.max(...results.map((r) => Date.parse(r.enteredAt) || 0));
    const isMember = (r) => r.person && r.person.wcaId && trackedIds.has(r.person.wcaId.toUpperCase());
    const hasData = (r) => (r.attempts || []).some((a) => a && a.result !== 0) || (typeof r.best === 'number' && r.best !== 0);
    if (!results.some((r) => isMember(r) && hasData(r)) || (latest && Date.now() - latest > maxAgeMs)) {
      await savePings([row]); // finished long ago (or nobody from the list): remember it, say nothing
      continue;
    }
    const extras = await loadRoundExtras(round.id);
    if (!extras) continue; // not saved: tried again next run
    for (const r of results) {
      const x = extras.get(String(r.id));
      if (x) [r.ranking, r.advancing] = [x.ranking, x.advancing];
    }
    const rows = results.filter((r) => isMember(r) && Number.isFinite(r.ranking) && r.ranking > 0).sort((a, b) => a.ranking - b.ranking);
    if (!rows.length) {
      await savePings([row]);
      continue;
    }
    // Saved before posting: if saving fails nothing is posted, so a broken table can never cause a message every 15 minutes.
    await savePings([row]);
    if (levelFor) {
      for (const r of rows) {
        try {
          r.levels = await levelFor(r.person.wcaId.toUpperCase(), round, r);
        } catch (e) {
          console.warn(`[${feed.id}] could not work out PR2 / PR3 for ${r.person.wcaId} (${e.message})`);
        }
      }
    }
    const multiRound = sameEvent.length > 1;
    const ok = await deliver(ctx, roundOverviewMessage(feed, { id: detail.id, name: detail.name }, round, isFinal, multiRound, rows, nameOf), []);
    if (ok) posted++;
    else console.error(`[${feed.id}] could not post the overview of ${detail.name} ${round.eventName} ${roundLabelOf(round)}`);
  }
  return posted;
}

// ---------------------------------------------------------------------------
// Weekend overview: Monday morning (default 8am Brisbane time = AEST), a set of messages (the first pings the feed's role): a
// header with the tally of PRs / NRs / FaRs / podiums, then for each competition of the weekend (Friday to Sunday) every group
// member with their PRs (a result that is their best ever in that event and type, judged against their WCA history) and
// podiums; PR2 and PR3 are only mentioned in the round overviews. A line for whoever got the most PRs, then the weekly movers
// and the next upcoming competitions with who is going.
// Settings (all optional) in the feed: "weekendOverview": { "enabled": true, "timezone": "Australia/Brisbane", "hour": 8,
// "windowHours": 12, "upcomingUrl": "<address of the list's upcoming.json>", "upcomingCount": 5, "mostPrsMin": 3, "ping": true,
// "podiumLines": true }, or false to switch it off. mostPrsMin = the fewest PRs that earn the "Most PRs" line at a competition
// (default 3); podiumLines = list podium places under the PRs (default true).
// Remembered in live_pings as "weekend-overview:<Friday's date>", so it posts once per weekend.
// ---------------------------------------------------------------------------

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function localParts(ms, timeZone) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms))) {
    parts[p.type] = p.value;
  }
  return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday: parts.weekday, hour: Number(parts.hour) };
}

const addDays = (dateStr, n) => new Date(Date.parse(`${dateStr}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

function dateRange(start, end) {
  const fmt = (d) => new Intl.DateTimeFormat('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
  if (!start) return '';
  return end && end !== start ? `${fmt(start)} – ${fmt(end)}` : fmt(start);
}

const EVENT_ORDER = Object.keys(EVENT_SHORT);
const avgLabel = (eventId) => (MEAN_EVENTS.has(eventId) ? 'Mo3' : 'Ao5');

// Keeps the three best (lowest) values of a person's results in one event and type.
function addHistory(history, eventId, type, value) {
  if (!(value > 0)) return;
  const ev = history[eventId] || (history[eventId] = { single: [], average: [] });
  const list = ev[type];
  list.push(value);
  list.sort((a, b) => a - b);
  if (list.length > 3) list.length = 3;
}

// All official results of one person from the WCA API, read once per run (null when they cannot be read).
const personResultsCache = new Map();
async function personResults(wcaId) {
  if (!personResultsCache.has(wcaId)) {
    const rows = await fetchJson(`${WCA_API}/persons/${encodeURIComponent(wcaId)}/results`, `WCA API results ${wcaId}`);
    personResultsCache.set(wcaId, Array.isArray(rows) ? rows : null);
    await sleep(300);
  }
  return personResultsCache.get(wcaId);
}

// The three best official singles and averages of one person per event (WCA API, all their results), without the
// competitions in `exclude` (the weekend's own, in case the WCA has already published them). null when it cannot be read.
async function loadHistory(wcaId, exclude) {
  const rows = await personResults(wcaId);
  if (!rows) return null;
  const history = {};
  for (const r of rows) {
    if (!r || exclude.has(r.competition_id)) continue;
    addHistory(history, r.event_id, 'single', r.best);
    if (r.event_id !== '333mbf') addHistory(history, r.event_id, 'average', r.average);
  }
  return history;
}

// A person's competitions in the order the WCA recorded their results (the result id grows with the upload), each with
// whether they set a PR there: a result at least as good as their best before it, or their first result in an event
// (a tied PR counts). null when the rows have no result ids.
function prTimeline(rows) {
  if (!rows.every((r) => r && Number.isFinite(r.id))) return null;
  const comps = new Map();
  for (const r of rows) {
    const c = comps.get(r.competition_id) || { id: r.competition_id, first: Infinity, rows: [] };
    c.first = Math.min(c.first, r.id);
    c.rows.push(r);
    comps.set(r.competition_id, c);
  }
  const best = new Map();
  const out = [];
  for (const c of [...comps.values()].sort((a, b) => a.first - b.first)) {
    let hadPr = false;
    const mins = new Map();
    for (const r of c.rows) {
      for (const [type, v] of [['single', r.best], ['average', r.event_id === '333mbf' ? null : r.average]]) {
        if (!(v > 0)) continue;
        const k = `${r.event_id}|${type}`;
        const b = best.get(k);
        if (b === undefined || v <= b) hadPr = true;
        if (mins.get(k) === undefined || v < mins.get(k)) mins.set(k, v);
      }
    }
    for (const [k, v] of mins) if (best.get(k) === undefined || v < best.get(k)) best.set(k, v);
    out.push({ id: c.id, hadPr });
  }
  return out;
}

// The PR streak including the competition the person is at now (which has a PR, or there would be no message): the
// competitions before it in a row with a PR, plus one. null when it cannot be worked out.
async function prStreak(wcaId, currentCompetition) {
  const rows = await personResults(wcaId);
  const timeline = rows && prTimeline(rows);
  if (rows && !timeline && !prStreak.warned) {
    prStreak.warned = true;
    console.warn('WCA API results have no result ids, so PR streaks cannot be worked out (left out of the messages)');
  }
  if (!timeline) return null;
  const before = timeline.filter((c) => c.id !== currentCompetition);
  let n = 0;
  for (let i = before.length - 1; i >= 0 && before[i].hadPr; i--) n++;
  return n + 1;
}

// The weekend results that are a person's best ever in an event and type (level 1 = PR; levels 2 and 3 are worked out but not listed).
// The level is 1 + the number of strictly better results (before the weekend and at it), so a tie shares a level.
// events: Map(eventId -> { singles: Map(value -> tag), averages: Map(value -> tag) }). Without a readable history only the
// results WCA Live tagged are used (the best one per event and type, as level 1).
// Sorted: PRs first, then PR2, then PR3; inside a level in WCA event order, average before single.
function weekendItems(events, history) {
  const items = [];
  for (const [eventId, ev] of events) {
    for (const type of ['single', 'average']) {
      const map = type === 'single' ? ev.singles : ev.averages;
      if (!map.size) continue;
      const values = [...map.keys()].sort((a, b) => a - b);
      if (history) {
        const own = (history[eventId] && history[eventId][type]) || [];
        for (const value of values) {
          const level = 1 + own.filter((x) => x < value).length + values.filter((x) => x < value).length;
          if (level <= 1) items.push({ eventId, type, level, value, tag: map.get(value) || null }); // PRs only: PR2 and PR3 are left to the round overviews
        }
      } else {
        const value = values.find((v) => map.get(v));
        if (value !== undefined) items.push({ eventId, type, level: 1, value, tag: map.get(value) });
      }
    }
  }
  const order = (i) => EVENT_ORDER.indexOf(i.eventId) * 2 + (i.type === 'average' ? 0 : 1);
  return items.sort((a, b) => a.level - b.level || order(a) - order(b));
}

// One person's block: the name, then "* 2x2 PR Ao5: 3.50" lines (PR, PR2, PR3 in order), then podiums.
function personBlock(feed, name, items, events, opts) {
  const tags = new Set(feed.tags || ['PR', 'NR', 'CR', 'WR']);
  const lines = items.map((i) => {
    const record = i.tag && i.tag !== 'PR' && tags.has(i.tag) ? ` (${(feed.labels && feed.labels[i.tag]) || i.tag})` : '';
    const type = i.type === 'single' ? 'Single' : avgLabel(i.eventId);
    return `* ${EVENT_SHORT[i.eventId]} ${i.level === 1 ? 'PR' : `PR${i.level}`} ${type}: ${formatValue(i.eventId, i.type, i.value)}${record}`;
  });
  if (!lines.length) lines.push('* No new PRs');
  if (opts.podiumLines && events) {
    for (const eventId of EVENT_ORDER) {
      const ev = events.get(eventId);
      if (ev && ev.place) lines.push(`* ${EVENT_SHORT[eventId]} ${MEDALS[ev.place - 1]} Podium`);
    }
  }
  return `**${escapeMd(name)}**\n${lines.join('\n')}\n`;
}

// "🏅 Most PRs: **A** · 7 PRs in 4 events" (ties: "**A** and **B** · 7 PRs each"); nothing below the minimum.
function mostPrsLine(counts, nameOfId, min) {
  let top = 0;
  for (const c of counts.values()) top = Math.max(top, c.PR);
  if (top < Math.max(1, min)) return '';
  const winners = [...counts]
    .filter(([, c]) => c.PR === top)
    .map(([id, c]) => ({ name: nameOfId(id), events: c.prEvents }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const shown = winners.slice(0, 3).map((w) => `**${escapeMd(w.name)}**`);
  const rest = winners.length - shown.length;
  const who = rest > 0 ? `${shown.join(', ')} +${rest} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown[0];
  const detail = winners.length === 1 ? `${plural(top, 'PR')} in ${plural(winners[0].events, 'event')}` : `${plural(top, 'PR')} each`;
  return `🏅 Most PRs: ${who} · ${detail}`;
}

// How many FaRs were announced at these competitions (needs the "far" column of live_pings); null when it cannot be read.
async function countAnnouncedFars(feedId, competitionIds) {
  if (!competitionIds.length) return 0;
  try {
    const rows = await sb(
      'GET',
      `/rest/v1/live_pings?feed=eq.${encodeURIComponent(feedId)}&far=eq.true&posted=eq.true` +
        `&competition_id=in.(${competitionIds.map((id) => encodeURIComponent(id)).join(',')})&select=result_id,type,value&limit=1000`
    );
    return rows.length;
  } catch (e) {
    console.warn(`[${feedId}] could not count the FaRs (${e.message}); they are left out of the weekend tally`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Weekly movers: every Monday (with the weekend overview) the positions of the group in Sum of Ranks (single, average) and
// Kinch are saved in ranking_snapshots; the post shows who moved most compared with the snapshot of the week before.
// The positions are worked out with the site's ranking code from the official bests (WCA API) plus everything this bot
// announced or saw in the last 3 weeks, so the weekend's results count before the WCA publishes them.
// ---------------------------------------------------------------------------

const MOVER_METRICS = [
  ['Sum of Ranks (single)', 'sor_single_pos'],
  ['Sum of Ranks (average)', 'sor_average_pos'],
  ['Kinch', 'kinch_pos'],
];

async function buildWeeklyMovers(feed, members, savedAll, snapshotDate) {
  const core = await loadRankingsCore();
  if (!core) return null;
  const ids = [...members.keys()];
  const official = await loadOfficialBests(ids);
  if (!official.complete) {
    console.warn(`[${feed.id}] weekly movers: could not read everyone's official bests; no snapshot this week`);
    return null;
  }
  const state = new Map();
  for (const [id, evs] of official.people) state.set(id, JSON.parse(JSON.stringify(evs)));
  for (const r of savedAll) {
    if (r.wca_id && members.has(r.wca_id) && (r.type === 'single' || r.type === 'average') && r.value > 0) applyResult(state, r.wca_id, r.event_id, r.type, r.value);
  }
  const snap = snapshotOf(core.computeRankings(ids.map((id) => ({ wcaId: id, name: id, countryIso2: null, events: state.get(id) || {} })), core.activeEvents()));
  const rows = ids.map((id) => ({
    feed: feed.id,
    snapshot_date: snapshotDate,
    wca_id: id,
    sor_single_pos: snap.sor.single.get(id),
    sor_single_total: snap.sorTotal.single.get(id),
    sor_average_pos: snap.sor.average.get(id),
    sor_average_total: snap.sorTotal.average.get(id),
    kinch_pos: snap.kinch.get(id),
    kinch_score: snap.kinchScore.get(id),
  }));

  const prevRows = await sb('GET', `/rest/v1/ranking_snapshots?feed=eq.${encodeURIComponent(feed.id)}&snapshot_date=lt.${snapshotDate}&order=snapshot_date.desc&limit=200`);
  if (!DRY_RUN) {
    await sb('POST', '/rest/v1/ranking_snapshots?on_conflict=feed,snapshot_date,wca_id', rows, { Prefer: 'resolution=ignore-duplicates,return=minimal' });
  }
  const prevDate = prevRows.length ? prevRows[0].snapshot_date : null;
  if (!prevDate || Date.parse(snapshotDate) - Date.parse(prevDate) > 21 * 86400000) {
    console.log(`[${feed.id}] weekly movers: ${prevDate ? `the last snapshot (${prevDate}) is too old` : 'first snapshot saved'}; movers start next week`);
    return { embed: null };
  }
  const prev = new Map(prevRows.filter((r) => r.snapshot_date === prevDate).map((r) => [r.wca_id, r]));
  const nameOf = (id) => members.get(id) || official.names.get(id) || id;
  const lines = [];
  for (const [label, key] of MOVER_METRICS) {
    const moves = rows
      .filter((r) => prev.has(r.wca_id) && Number.isFinite(r[key]) && Number.isFinite(prev.get(r.wca_id)[key]))
      .map((r) => ({ id: r.wca_id, from: prev.get(r.wca_id)[key], to: r[key], change: prev.get(r.wca_id)[key] - r[key] }))
      .filter((m) => m.change !== 0);
    const fmt = (m) => `**${escapeMd(nameOf(m.id))}** ${m.change > 0 ? '+' : '−'}${Math.abs(m.change)} (${ordinal(m.from)} → ${ordinal(m.to)})`;
    const ups = moves.filter((m) => m.change > 0).sort((a, b) => b.change - a.change || a.to - b.to).slice(0, 3);
    const downs = moves.filter((m) => m.change < 0).sort((a, b) => a.change - b.change || a.to - b.to).slice(0, 3);
    if (!ups.length && !downs.length) continue;
    lines.push(`**${label}**`);
    if (ups.length) lines.push(`⬆️ ${ups.map(fmt).join(', ')}`);
    if (downs.length) lines.push(`⬇️ ${downs.map(fmt).join(', ')}`);
    lines.push('');
  }
  if (!lines.length) return { embed: null };
  return {
    embed: {
      color: embedColor({ embedColor: feed.overviewColor || COLOR_OVERVIEW }, []),
      title: 'Weekly movers',
      description: lines.join('\n').trim().slice(0, 4000),
      footer: { text: `Positions in ${groupLabel(feed)} compared with ${dateRange(prevDate)}` },
    },
  };
}

// Splits lines into embeds of at most ~3800 characters (a long competition continues in the next embed).
function packEmbeds(title, url, lines, color) {
  const bodies = [];
  let cur = '';
  for (const raw of lines) {
    const line = raw.slice(0, 1500);
    if (cur && cur.length + line.length + 1 > 3800) {
      bodies.push(cur);
      cur = '';
    }
    cur += (cur ? '\n' : '') + line;
  }
  if (cur) bodies.push(cur);
  return bodies.map((description, i) => {
    const e = { color, title: (i ? `${title} (cont.)` : title).slice(0, 256), description };
    if (url) e.url = url;
    return e;
  });
}

// Discord allows 6000 characters over all embeds of a message, so embeds are grouped into messages of about 5000.
function packMessages(embeds) {
  const messages = [];
  let cur = [];
  let size = 0;
  for (const e of embeds) {
    const len = (e.title || '').length + (e.description || '').length;
    if (cur.length && (size + len > 5000 || cur.length >= 8)) {
      messages.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(e);
    size += len;
  }
  if (cur.length) messages.push(cur);
  return messages;
}

async function loadUpcoming(url) {
  const headers = { accept: 'application/json' };
  // A signed or public address needs no key; the plain /object/<bucket>/... address is read with the service key.
  if (SUPABASE_URL && url.startsWith(SUPABASE_URL) && SERVICE_KEY && !/token=|\/object\/(sign|public)\//.test(url)) {
    headers.apikey = SERVICE_KEY;
    if (SERVICE_KEY.startsWith('eyJ')) headers.authorization = `Bearer ${SERVICE_KEY}`;
  }
  const res = await request(url, { headers }, 'upcoming.json');
  if (!res.ok) throw new Error(`upcoming.json: HTTP ${res.status}`);
  return res.json();
}

const cleanText = (t) => escapeMd(String(t || '').replace(/[\[\]]/g, ''));

// "**Alice** (3x3, 2x2)" for each person going to an upcoming competition.
function attendeeTexts(c) {
  return (c.attendees || []).map((a) => {
    const own = a.eventIds || [];
    const events = own.length && own.length <= 6 ? ` (${own.map((id) => EVENT_SHORT[id] || id).join(', ')})` : own.length ? ` (${own.length} events)` : '';
    return `**${cleanText(a.name)}**${events}`;
  });
}

function upcomingEmbed(feed, list, afterDate, count) {
  const future = (list.competitions || []).filter((c) => c.date && c.date > afterDate).slice(0, count);
  if (!future.length) return null;
  const blocks = future.map((c) => {
    const place = [competitionFlag(c.country), c.city ? cleanText(c.city) : ''].filter(Boolean).join(' ');
    const head = `**[${cleanText(c.name)}](${c.url})**${place ? ` · ${place}` : ''} · ${dateRange(c.date, c.endDate)}`;
    const events = (c.eventIds || []).map((id) => EVENT_SHORT[id] || id).join(', ');
    const people = attendeeTexts(c);
    return [head, events ? `Events: ${events}` : '', `Attending (${people.length}): ${people.join(', ')}`].filter(Boolean).join('\n');
  });
  let description = '';
  for (const b of blocks) {
    if (description.length + b.length + 2 > 3900) break;
    description += `${description ? '\n\n' : ''}${b}`;
  }
  return { color: embedColor({ embedColor: feed.overviewColor || COLOR_OVERVIEW }, []), title: `Next ${future.length} upcoming`, description };
}

async function runWeekendOverview(feed, ctx, force) {
  const cfg = feed.weekendOverview === false ? null : typeof feed.weekendOverview === 'object' && feed.weekendOverview ? feed.weekendOverview : {};
  if (!cfg || cfg.enabled === false) return;
  const timeZone = cfg.timezone || 'Australia/Brisbane';
  const startHour = cfg.hour === undefined ? 8 : cfg.hour;
  const windowHours = cfg.windowHours || 12;
  const now = localParts(Date.now(), timeZone);
  if (!force && !(now.weekday === 'Mon' && now.hour >= startHour && now.hour < startHour + windowHours)) return;

  const friday = addDays(now.date, -((WEEKDAYS[now.weekday] + 2) % 7)); // the most recent Friday (Monday: three days back)
  const sunday = addDays(friday, 2);
  const resultId = `weekend-overview:${friday}`;
  if (!force && (await loadPingsSafe(feed.id, `&result_id=eq.${encodeURIComponent(resultId)}`)).length) return;
  const row = {
    feed: feed.id,
    result_id: resultId,
    type: 'single',
    value: 0,
    wca_id: null,
    event_id: '333', // placeholder: the column wants an event; rows without a person are ignored by the PR logic
    round_id: null,
    competition_id: null,
    tag: 'WEEKEND',
    posted: false,
  };

  const members = await loadMembers(feed.lists || []);
  if (!members.size) return;
  const list = await live(`{ competitions(from:"${addDays(friday, -3)}", limit:${COMPETITION_LIMIT}) { id name wcaId startDate endDate } }`);
  if (!list.data || !list.data.competitions) throw new Error(`weekend competition list failed: ${JSON.stringify(list.errors || list).slice(0, 200)}`);
  const weekendComps = list.data.competitions.filter((c) => c.startDate <= sunday && c.endDate >= friday);
  weekendComps.push(...(await findNewCompetitions(friday, sunday)));
  console.log(`[${feed.id}] weekend ${friday} to ${sunday}: ${weekendComps.length} competitions on WCA Live and the WCA website`);

  const color = embedColor({ embedColor: feed.overviewColor || COLOR_OVERVIEW }, []);
  const tagSet = new Set(feed.tags || ['PR', 'NR', 'CR', 'WR']);
  const mostPrsMin = cfg.mostPrsMin === undefined ? 3 : cfg.mostPrsMin;
  const podiumLines = cfg.podiumLines !== false;
  const fields = await loadSchemaFields();
  const group = groupLabel(feed);

  // What is known about each person from before the weekend: their three best official results per event and type
  // (WCA API, the weekend's own competitions left out), plus what this bot saw tagged in the last 3 weeks elsewhere
  // (the WCA publishes results days after a competition).
  const weekendLive = new Set(weekendComps.map((c) => String(c.id)));
  const weekendWca = new Set(weekendComps.map((c) => c.wcaId).filter(Boolean));
  let savedAll = [];
  try {
    const since = encodeURIComponent(new Date(Date.now() - 21 * 86400000).toISOString());
    savedAll = (await loadPingsSafe(feed.id, `&created_at=gte.${since}`)).filter((r) => r.wca_id);
  } catch (e) {
    console.warn(`[${feed.id}] could not read the recently announced results (${e.message}); PR2 and PR3 rely on the WCA history only`);
  }
  const recentSaved = savedAll.filter((r) => !weekendLive.has(String(r.competition_id)));
  const historyMemo = new Map();
  const historyFor = async (id) => {
    if (!historyMemo.has(id)) {
      const h = await loadHistory(id, weekendWca);
      if (h) for (const r of recentSaved) if (r.wca_id === id) addHistory(h, r.event_id, r.type, r.value);
      historyMemo.set(id, h);
      await sleep(300);
    }
    return historyMemo.get(id);
  };
  const noHistory = [];

  const total = { PR: 0, NR: 0, CR: 0, WR: 0, podiums: 0 };
  const everyone = new Set(); // group members who competed at the weekend's competitions
  const competitionIds = [];
  const embeds = [];
  for (const comp of weekendComps) {
    const detail = await loadCompetition(String(comp.id));
    if (!detail) continue;
    const tracked = new Set(detail.competitors.filter((c) => c.wcaId && members.has(c.wcaId.toUpperCase())).map((c) => c.wcaId.toUpperCase()));
    if (!tracked.size) continue;
    competitionIds.push(detail.id);
    tracked.forEach((id) => everyone.add(id));
    const people = new Map(); // wcaId -> Map(eventId -> { singles: Map(value -> tag), averages: Map(value -> tag), place })
    const resultsByRound = await loadRoundResults(detail.rounds);
    for (const round of detail.rounds) {
      for (const res of resultsByRound.get(round.id) || []) {
        const id = res.person && res.person.wcaId ? res.person.wcaId.toUpperCase() : null;
        if (!id || !tracked.has(id)) continue;
        if (!people.has(id)) people.set(id, new Map());
        const events = people.get(id);
        if (!events.has(round.eventId)) events.set(round.eventId, { singles: new Map(), averages: new Map(), place: 0 });
        const ev = events.get(round.eventId);
        if (res.best > 0) ev.singles.set(res.best, ev.singles.get(res.best) || res.singleRecordTag || null);
        if (res.average > 0 && round.eventId !== '333mbf') ev.averages.set(res.average, ev.averages.get(res.average) || res.averageRecordTag || null);
      }
    }

    // Podiums: the last round of an event (when it has results) and only when 3 or more people have a valid result in it.
    // The places come from a small separate query per such round (the main round query must stay small).
    if (fields.result.has('ranking')) {
      const eventIds = [...new Set(detail.rounds.map((r) => r.eventId))];
      for (const eventId of eventIds) {
        const ofEvent = detail.rounds.filter((r) => r.eventId === eventId);
        const last = ofEvent.reduce((a, b) => ((b.number || 0) > (a.number || 0) ? b : a));
        const rows = resultsByRound.get(last.id) || [];
        const memberRows = rows.filter((r) => r.best > 0 && r.person && r.person.wcaId && tracked.has(r.person.wcaId.toUpperCase()));
        if (!memberRows.length || rows.filter((r) => r.best > 0).length < 3) continue;
        const extras = await loadRoundExtras(last.id);
        if (!extras) continue;
        for (const r of memberRows) {
          const x = extras.get(String(r.id));
          const ev = people.get(r.person.wcaId.toUpperCase()).get(eventId);
          if (x && ev && Number.isFinite(x.ranking) && x.ranking >= 1 && x.ranking <= 3) {
            ev.place = x.ranking;
            total.podiums++;
          }
        }
      }
    }

    const names = [...tracked].map((id) => [id, members.get(id) || (detail.competitors.find((c) => c.wcaId && c.wcaId.toUpperCase() === id) || {}).name || id]);
    names.sort((a, b) => a[1].localeCompare(b[1]));
    const nameById = new Map(names);
    const counts = new Map();
    const blocks = [];
    for (const [id, name] of names) {
      const events = people.get(id) || null;
      let items = [];
      if (events) {
        const history = await historyFor(id);
        if (!history && !noHistory.includes(name)) noHistory.push(name);
        items = weekendItems(events, history);
        const levelOne = items.filter((i) => i.level === 1);
        counts.set(id, { PR: levelOne.length, prEvents: new Set(levelOne.map((i) => i.eventId)).size });
        total.PR += levelOne.length;
        for (const ev of events.values()) {
          for (const tag of [...ev.singles.values(), ...ev.averages.values()]) {
            if (tag && tagSet.has(tag) && total[tag] !== undefined && tag !== 'PR') total[tag]++;
          }
        }
      }
      blocks.push(personBlock(feed, name, items, events, { podiumLines }));
    }
    const lines = [];
    const best = mostPrsLine(counts, (id) => nameById.get(id) || id, mostPrsMin);
    if (best) lines.push(`${best}\n`);
    lines.push(...blocks);
    const flag = competitionFlag(await getCompetitionCountry(detail.wcaId));
    const title = `${flag ? `${flag} ` : ''}${detail.name} - ${tracked.size} ${group} Competitor${tracked.size === 1 ? '' : 's'}`;
    embeds.push(...packEmbeds(title, detail.wcaId ? `https://www.worldcubeassociation.org/competitions/${detail.wcaId}` : null, lines, color));
  }

  // Weekly movers: the snapshot is taken every Monday, even when nobody competed.
  let movers = null;
  if (cfg.weeklyMovers !== false) {
    try {
      movers = await buildWeeklyMovers(feed, members, savedAll, addDays(friday, 3));
    } catch (e) {
      await alertAdmin(feed.id, 'movers', friday, 'Weekly movers unavailable', `${e.message}. Run the ranking_snapshots SQL if the table does not exist yet.`);
    }
  }

  // Loaded before the "nobody competed" check: the upcoming list is posted even after a weekend without the group.
  const yesterday = addDays(now.date, -1);
  const afterDate = yesterday > sunday ? yesterday : sunday;
  let upcoming = null;
  if (cfg.upcomingUrl) {
    try {
      const data = await loadUpcoming(cfg.upcomingUrl);
      if (data.skipped) console.warn(`[${feed.id}] upcoming.json says this list is skipped (too many members)`);
      else upcoming = upcomingEmbed(feed, data, afterDate, cfg.upcomingCount || 5);
    } catch (e) {
      console.warn(`[${feed.id}] could not read the upcoming competitions (${e.message}); the overview goes without them`);
    }
  } else {
    console.log(`[${feed.id}] no weekendOverview.upcomingUrl in live-feeds.json: the overview goes without upcoming competitions`);
  }
  if (!embeds.length) {
    console.log(`[${feed.id}] weekend overview: no ${group} member competed, posting only the movers and upcoming competitions`);
    await savePings([row]);
    for (const embed of [movers && movers.embed, upcoming].filter(Boolean)) await deliver(ctx, { embeds: [embed], ping: false }, []);
    return;
  }

  // The header: "23 PRs · 2 NRs · 1 FaR · 3 podiums" over all competitions of the weekend.
  const fars = await countAnnouncedFars(feed.id, competitionIds);
  const tally = [];
  if (total.PR) tally.push(plural(total.PR, 'PR'));
  for (const t of ['NR', 'CR', 'WR']) if (total[t]) tally.push(plural(total[t], (feed.labels && feed.labels[t]) || t));
  if (fars) tally.push(plural(fars, recordLabel(feed)));
  if (total.podiums) tally.push(plural(total.podiums, 'podium'));
  let headerText =
    `**${tally.length ? tally.join(' · ') : 'No records this weekend'}**\n` +
    `${plural(competitionIds.length, 'competition')} · ${plural(everyone.size, `${group} member`)}`;
  if (noHistory.length) {
    headerText += `\n⚠️ Could not read the WCA history of ${noHistory.map(escapeMd).join(', ')}: only the PRs tagged by WCA Live are shown for them (no PR2 / PR3).`;
    await alertAdmin(feed.id, 'weekend-history', friday, 'Weekend overview: WCA history unreadable', `Could not read the WCA results of ${noHistory.join(', ')}, so PR2 and PR3 are missing for them in the weekend overview.`);
  }
  embeds.unshift({ color, title: `Weekend overview · ${dateRange(friday, sunday)}`, description: headerText.slice(0, 4000) });

  if (movers && movers.embed) embeds.push(movers.embed);
  if (upcoming) embeds.push(upcoming);

  await savePings([row]); // saved before posting, so a broken table can never cause a message every 15 minutes
  let sent = 0;
  let first = true;
  for (const message of packMessages(embeds)) {
    // The first message pings the feed's role (set "ping": false in weekendOverview to keep it quiet); the rest never do.
    const loud = first && cfg.ping !== false;
    first = false;
    if (await deliver(ctx, loud ? { embeds: message } : { embeds: message, ping: false }, [])) sent++;
    else console.error(`[${feed.id}] a weekend overview message could not be posted`);
  }
  console.log(`[${feed.id}] weekend overview: ${DRY_RUN ? 'would post' : 'posted'} ${sent} message(s)`);
}

// ---------------------------------------------------------------------------
// Upcoming preview: at 8am (Brisbane time by default) on the day before a competition starts, one quiet message with the
// competition, its events and who is going, from the list's upcoming.json. Competitions that start on the same day share
// one post. Remembered in live_pings as "upcoming-preview:<start date>", so it posts once per start date.
// Settings (all optional) in the feed: "upcomingPreview": { "enabled": true, "timezone": "Australia/Brisbane", "hour": 8,
// "windowHours": 12, "upcomingUrl": "<address of upcoming.json>" } or false to switch it off. The address defaults to
// weekendOverview.upcomingUrl.
// ---------------------------------------------------------------------------

function previewEmbed(feed, c) {
  const place = [competitionFlag(c.country), c.city ? cleanText(c.city) : ''].filter(Boolean).join(' ');
  const events = (c.eventIds || []).map((id) => EVENT_SHORT[id] || id).join(', ');
  const people = attendeeTexts(c);
  const lines = [
    [place, dateRange(c.date, c.endDate)].filter(Boolean).join(' · '),
    events ? `Events: ${events}` : '',
    `Attending (${people.length}): ${people.join(', ')}`,
  ].filter(Boolean);
  const embed = {
    color: embedColor({ embedColor: feed.overviewColor || COLOR_OVERVIEW }, []),
    title: String(c.name || 'Competition').slice(0, 256),
    description: lines.join('\n').slice(0, 4000),
  };
  if (c.url) embed.url = c.url;
  return embed;
}

async function runUpcomingPreview(feed, ctx, force) {
  const cfg = feed.upcomingPreview === false ? null : typeof feed.upcomingPreview === 'object' && feed.upcomingPreview ? feed.upcomingPreview : {};
  if (!cfg || cfg.enabled === false) return;
  const url = cfg.upcomingUrl || (feed.weekendOverview && typeof feed.weekendOverview === 'object' && feed.weekendOverview.upcomingUrl);
  if (!url) return;
  const timeZone = cfg.timezone || 'Australia/Brisbane';
  const startHour = cfg.hour === undefined ? 8 : cfg.hour;
  const windowHours = cfg.windowHours || 12;
  const now = localParts(Date.now(), timeZone);
  if (!force && !(now.hour >= startHour && now.hour < startHour + windowHours)) return;

  let data;
  try {
    data = await loadUpcoming(url);
  } catch (e) {
    console.warn(`[${feed.id}] upcoming preview: could not read upcoming.json (${e.message})`);
    await alertAdmin(feed.id, 'upcoming', now.date, 'Upcoming preview: upcoming.json unreadable', `${e.message}. No preview can be posted until it can be read.`);
    return;
  }
  if (data.skipped) return;
  const all = (data.competitions || []).filter((c) => c.date);
  const tomorrow = addDays(now.date, 1);
  // A forced (test) run takes the next competition day, whatever it is, so there is something to look at.
  const startDate = force ? all.map((c) => c.date).filter((d) => d > now.date).sort()[0] : tomorrow;
  const comps = startDate ? all.filter((c) => c.date === startDate).sort((a, b) => String(a.name).localeCompare(String(b.name))) : [];
  if (!comps.length) {
    if (force) {
      const latest = all.map((c) => c.date).sort().pop();
      console.log(
        `[${feed.id}] upcoming preview: ` +
          (!all.length
            ? 'upcoming.json has no competitions at all (nobody from the list is registered anywhere yet)'
            : `upcoming.json has ${all.length} competition(s), but none starts after today (the latest starts ${latest})`)
      );
    }
    return;
  }

  const resultId = `upcoming-preview:${startDate}`;
  if (!force && (await loadPingsSafe(feed.id, `&result_id=eq.${encodeURIComponent(resultId)}`)).length) return;
  if (!force) {
    // Saved before posting, so a broken table can never cause a message every 15 minutes.
    await savePings([
      {
        feed: feed.id,
        result_id: resultId,
        type: 'single',
        value: 0,
        wca_id: null,
        event_id: '333', // placeholder, like the weekend overview row
        round_id: null,
        competition_id: null,
        tag: 'PREVIEW',
        posted: false,
      },
    ]);
  }
  const label = startDate === tomorrow ? 'tomorrow' : dateRange(startDate);
  const content = `📅 **Starting ${label}**`;
  let sent = 0;
  const messages = packMessages(comps.map((c) => previewEmbed(feed, c)));
  for (let i = 0; i < messages.length; i++) {
    if (await deliver(ctx, { content: i === 0 ? content : undefined, embeds: messages[i], ping: false }, [])) sent++;
    else console.error(`[${feed.id}] an upcoming preview message could not be posted`);
  }
  console.log(`[${feed.id}] upcoming preview for ${startDate}: ${DRY_RUN ? 'would post' : 'posted'} ${sent} message(s) for ${comps.length} competition(s)`);
}

// Keeps only what Discord accepts back when an embed it sent is edited.
function cleanEmbed(e) {
  const out = {};
  for (const k of ['color', 'title', 'description', 'url', 'timestamp']) if (e[k] !== undefined) out[k] = e[k];
  if (e.author) {
    out.author = { name: e.author.name };
    if (e.author.url) out.author.url = e.author.url;
    if (e.author.icon_url) out.author.icon_url = e.author.icon_url;
  }
  if (e.footer) out.footer = { text: e.footer.text };
  if (e.fields) out.fields = e.fields.map((f) => ({ name: f.name, value: f.value, inline: !!f.inline }));
  return out;
}

// The embeds of an announced message after a correction: the new value in the title, the solves from Live, a "Corrected" line,
// and a note on the stats card (its rank figures are not worked out again). null when the card cannot be found.
function correctedEmbeds(feed, embeds, row, attempts, newValue) {
  const label = typeLabel(row.event_id, row.type).toUpperCase();
  const oldText = `${label}: ${formatValue(row.event_id, row.type, row.value)}`;
  const newText = `${label}: ${formatValue(row.event_id, row.type, newValue)}`;
  const start = `${shortEvent(row.event_id)} `;
  let i = embeds.findIndex((e) => e.title && e.title.startsWith(start) && e.title.includes(oldText));
  if (i < 0) i = embeds.findIndex((e) => e.title && e.title.includes(oldText));
  if (i < 0) return null;
  const out = embeds.map(cleanEmbed);
  const top = out[i];
  top.title = top.title.replace(oldText, newText).slice(0, 256);
  let description = (top.description || '').replace(/^✏️ \*\*Corrected\*\*[^\n]*\n/, '');
  const solves = solvesLine(feed, row.event_id, attempts);
  if (solves) description = description.replace(/```(?:ansi)?\nSolves:[\s\S]*?\n```/, () => codeBlock([solves], feed.colors !== false));
  top.description = `✏️ **Corrected** · was ${formatValue(row.event_id, row.type, row.value)}\n${description}`.slice(0, 4000);
  const stats = out[i + 1];
  if (stats && !stats.title && !(stats.description || '').includes('before the correction')) {
    stats.description = `_The rank figures are from before the correction._\n${stats.description || ''}`.slice(0, 4000);
  }
  return out;
}

// When WCA Live later makes an announced result slower (or a DNF), the original Discord message is edited and the saved row
// is replaced with the new value, so the new value is not announced again and later PRs are judged against it. A result that
// only got better in the same round is not a correction: it is announced as a new result by the normal flow.
// Returns the saved rows with the corrected ones replaced.
async function applyCorrections(feed, ctx, detail, existing, resultsByRound) {
  if (feed.corrections === false) return existing;
  const current = new Map();
  for (const round of detail.rounds) for (const res of resultsByRound.get(round.id) || []) current.set(String(res.id), res);
  const out = [];
  for (const row of existing) {
    const res = row.wca_id && (row.type === 'single' || row.type === 'average') ? current.get(String(row.result_id)) : null;
    const now = res ? (row.type === 'single' ? res.best : res.average) : null;
    if (typeof now !== 'number' || now === 0 || now === row.value || (now > 0 && now < row.value)) {
      out.push(row);
      continue;
    }
    // Slower than announced (now > value) or no longer valid (DNF / DNS): a correction.
    const text = `${EVENT_SHORT[row.event_id] || row.event_id} ${row.type} ${formatValue(row.event_id, row.type, row.value)} -> ${formatValue(row.event_id, row.type, now)} (${row.wca_id}, ${detail.name})`;
    if (DRY_RUN) {
      console.log(`[dry run] would ${row.message_id ? `edit message ${row.message_id} for` : 'record'} the correction ${text}`);
      out.push(row);
      continue;
    }
    console.log(`[${feed.id}] correction: ${text}`);
    if (row.posted && row.message_id) {
      const msg = await discordMessage(ctx.webhook, row.message_id, 'GET');
      const embeds = msg && Array.isArray(msg.embeds) ? correctedEmbeds(feed, msg.embeds, row, res.attempts, now) : null;
      if (embeds) {
        const done = await discordMessage(ctx.webhook, row.message_id, 'PATCH', { content: msg.content || '', embeds, allowed_mentions: { parse: [] } });
        if (!done) console.warn(`[${feed.id}] could not edit message ${row.message_id}`);
        if (POST_DELAY_MS > 0) await sleep(POST_DELAY_MS);
      } else {
        console.warn(`[${feed.id}] message ${row.message_id} is gone or its card was not found; only the saved result is corrected`);
      }
    }
    const replacement =
      now > 0 && !existing.some((r) => r.result_id === row.result_id && r.type === row.type && r.value === now)
        ? {
            feed: row.feed,
            result_id: row.result_id,
            type: row.type,
            value: now,
            wca_id: row.wca_id,
            event_id: row.event_id,
            round_id: row.round_id,
            competition_id: row.competition_id,
            tag: row.tag,
            posted: row.posted,
            far: false,
            message_id: row.message_id || null,
            competition_name: row.competition_name || detail.name,
            round_label: row.round_label || null,
            attempts: (res.attempts || []).map((a) => (a && typeof a.result === 'number' ? a.result : 0)),
            entered_at: row.entered_at || null,
          }
        : null;
    if (replacement) await savePings([replacement]); // saved first: a failed delete then only repeats the edit
    await deletePing(row);
    if (replacement) out.push(replacement);
  }
  return out;
}

// Quiet "🎉 50th competition" message when a member with results at this competition is at a milestone. The count is the
// competitions in their WCA results plus this one (a competition the WCA has not published yet is not counted, so a milestone
// can come one competition late). Looked up once per member and competition and remembered as "competition-count:<id>".
async function postMilestones(feed, ctx, detail, trackedIds, resultsByRound, existing, nameOf) {
  const cfg = feed.milestones === false ? null : typeof feed.milestones === 'object' && feed.milestones ? feed.milestones : {};
  if (!cfg) return 0;
  const list = new Set(cfg.list || MILESTONES);
  const done = new Set(existing.filter((r) => String(r.result_id).startsWith('competition-count:')).map((r) => String(r.result_id).slice(18)));
  const hasData = (r) => (r.attempts || []).some((a) => a && a.result !== 0) || (typeof r.best === 'number' && r.best !== 0);
  const active = new Set();
  for (const round of detail.rounds) {
    for (const r of resultsByRound.get(round.id) || []) {
      const id = r.person && r.person.wcaId ? r.person.wcaId.toUpperCase() : null;
      if (id && trackedIds.has(id) && hasData(r)) active.add(id);
    }
  }
  let posted = 0;
  let compInfo = null;
  for (const id of active) {
    if (done.has(id)) continue;
    const rows = await personResults(id);
    if (!rows) continue; // not saved: tried again next run
    const count = new Set(rows.map((r) => r && r.competition_id).filter((c) => c && c !== detail.wcaId)).size + 1;
    const milestone = list.has(count);
    await savePings([
      { feed: feed.id, result_id: `competition-count:${id}`, type: 'single', value: count, wca_id: null, event_id: '333', round_id: null, competition_id: detail.id, tag: 'COUNT', posted: milestone }, // no wca_id: the value is a count, not a result
    ]);
    if (!milestone) continue;
    if (!compInfo) compInfo = { flag: competitionFlag(await getCompetitionCountry(detail.wcaId)) };
    const embed = {
      color: COLOR_RECORD,
      title: `🎉 ${ordinal(count)} competition`,
      description: `**${escapeMd(nameOf(id))}** is at their ${ordinal(count)} competition: ${[compInfo.flag, escapeMd(detail.name)].filter(Boolean).join(' ')}`,
    };
    if (detail.wcaId) embed.url = `https://www.worldcubeassociation.org/competitions/${detail.wcaId}`;
    if (await deliver(ctx, { embeds: [embed], ping: false }, [])) posted++;
    else console.error(`[${feed.id}] could not post the ${ordinal(count)} competition milestone of ${id}`);
  }
  return posted;
}

// Discord accounts members connected with /link (table discord_links): WCA ID -> Discord user id. The live bot pings them for
// their PRs, together with "discordIds" in live-feeds.json (which wins). Never stops a run: without the table nobody extra is pinged.
async function loadDiscordLinks() {
  try {
    const rows = await sb('GET', '/rest/v1/discord_links?select=discord_id,wca_id&limit=1000');
    return new Map((rows || []).map((r) => [String(r.wca_id).toUpperCase(), String(r.discord_id)]));
  } catch (e) {
    console.warn(`could not read discord_links (${e.message}); only "discordIds" from live-feeds.json are pinged`);
    return new Map();
  }
}

async function runGroupFeed(feed, ctx) {
  const maxAgeMs = (WINDOW_OVERRIDE || feed.maxAgeMinutes || DEFAULT_MAX_AGE_MINUTES) * 60000;
  const maxPosts = MAX_POSTS_OVERRIDE || feed.maxPostsPerRun || DEFAULT_MAX_POSTS;
  const tags = new Set(feed.tags || ['PR', 'NR', 'CR', 'WR']);
  const wantFar = feed.groupRecords !== false;
  const wantStats = feed.groupStats !== false;
  const wantAvatars = feed.avatars !== false;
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
  let overviews = 0;
  let milestones = 0;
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

    let existing = await loadPingsSafe(feed.id, `&competition_id=eq.${detail.id}`);

    const fields = await loadSchemaFields();
    const resultsByRound = await loadRoundResults(detail.rounds, fields);
    // PR2 / PR3 for the round overviews: how a result ranks among the person's results before this competition (WCA history,
    // plus what the bot announced elsewhere lately) and their earlier rounds of the event here. Looked up only when an overview posts.
    const histories = new Map();
    const getHistory = async (id) => {
      if (!histories.has(id)) {
        const h = await loadHistory(id, new Set(detail.wcaId ? [detail.wcaId] : []));
        if (h) for (const r of await getSaved()) if (r.wca_id === id && String(r.competition_id) !== detail.id && (r.type === 'single' || r.type === 'average')) addHistory(h, r.event_id, r.type, r.value);
        histories.set(id, h);
      }
      return histories.get(id);
    };
    const levelFor = async (wcaId, round, res) => {
      const h = await getHistory(wcaId);
      if (!h) return {};
      const out = {};
      for (const type of ['single', 'average']) {
        const value = type === 'single' ? res.best : res.average;
        if (!(value > 0) || (type === 'average' && round.eventId === '333mbf')) continue;
        const own = (h[round.eventId] && h[round.eventId][type]) || [];
        const earlier = [];
        for (const rd of detail.rounds) {
          if (rd.eventId !== round.eventId || (rd.number || 0) >= (round.number || 0)) continue;
          for (const x of resultsByRound.get(rd.id) || []) {
            if (!x.person || !x.person.wcaId || x.person.wcaId.toUpperCase() !== wcaId) continue;
            const v = type === 'single' ? x.best : x.average;
            if (v > 0) earlier.push(v);
          }
        }
        const level = 1 + own.filter((v) => v < value).length + earlier.filter((v) => v < value).length;
        if (level <= 3) out[type] = level;
      }
      return out;
    };
    for (const roundId of resultsByRound.failed) {
      const round = detail.rounds.find((r) => r.id === roundId);
      await alertAdmin(
        feed.id,
        'round',
        roundId,
        `A round could not be read: ${detail.name}`,
        `WCA Live would not return ${round ? `${shortEvent(round.eventId, round.eventName)} ${roundLabelOf(round)}` : `round ${roundId}`} (even in small parts), so PRs in it are not announced. ` +
          `${roundUrl(detail.id, roundId)}`
      );
    }
    await checkSilence(feed, detail, trackedIds, resultsByRound);
    if (!OVERVIEWS_ONLY) existing = await applyCorrections(feed, ctx, detail, existing, resultsByRound);
    const seen = new Set(existing.map((r) => keyOf(r.result_id, r.type, r.value)));
    const best = new Map();
    for (const r of existing) {
      if (!r.wca_id || !(r.value > 0)) continue;
      const k = `${r.wca_id}|${r.event_id}|${r.type}`;
      if (!best.has(k) || r.value < best.get(k)) best.set(k, r.value);
    }
    if (OVERVIEWS_ONLY) {
      const competitorNames = new Map(detail.competitors.filter((c) => c.wcaId).map((c) => [c.wcaId.toUpperCase(), c.name]));
      const nameHere = (id) => members.get(id) || competitorNames.get(id) || id;
      overviews += await postRoundOverviews(feed, ctx, detail, trackedIds, resultsByRound, seen, nameHere, fields, levelFor);
      continue;
    }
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
            far: false,
            competition_name: detail.name,
            round_label: roundLabelOf(round),
            attempts: (res.attempts || []).map((a) => (a && typeof a.result === 'number' ? a.result : 0)),
            entered_at: Number.isNaN(entered) ? null : new Date(entered).toISOString(),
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
    const needOfficial = (wantFar || wantStats || wantAvatars) && candidates.some((c) => c.post);
    if (needOfficial) official = official || (await loadOfficialBests([...members.keys()]));
    if (needOfficial && !official.complete && (wantFar || wantStats)) {
      console.warn(`[${feed.id}] could not read everyone's official bests, so this run leaves out FaR and the rank lines`);
    }
    // A tag from WCA Live is only trusted if the result also beats what is known about the person from other competitions:
    // the official bests (the WCA lags by days after a competition) and what this bot announced or saw in the last 3 weeks.
    // Otherwise a PR from a competition whose results are not published yet would make a slower result look like a PR.
    if (needOfficial && official.complete && feed.verifyPersonalBests !== false) {
      const known = new Map();
      const learn = (id, eventId, type, value) => {
        if (!(value > 0)) return;
        const k = `${id}|${eventId}|${type}`;
        if (!(known.get(k) > 0) || value < known.get(k)) known.set(k, value);
      };
      for (const [id, evs] of official.people) {
        for (const [eventId, rec] of Object.entries(evs)) {
          learn(id, eventId, 'single', rec.single);
          learn(id, eventId, 'average', rec.average);
        }
      }
      for (const r of await getSaved()) if (r.wca_id) learn(r.wca_id, r.event_id, r.type, r.value);
      let stale = 0;
      for (const c of candidates) {
        if (!c.post) continue;
        const b = known.get(`${c.wcaId}|${c.round.eventId}|${c.type}`);
        if (b > 0 && c.value >= b) {
          c.post = false;
          silentRows.push(c.row);
          stale++;
        }
      }
      if (stale) console.log(`[${feed.id}] ${stale} result(s) tagged by WCA Live are not better than what is already known for the person; saved silently`);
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

    // Rank in the list, and the change in Sum of Ranks / Kinch / the event ranking (value and position), with the
    // site's own ranking code. Judged in the order the results were entered:
    // official bests + everything seen lately + this run's results.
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
          // Groupmates this result passes: ahead of the person before, behind the new result (only for a PR that replaces one).
          const passed = new Map(
            toPost.map((c) => {
              const prev = (state.get(c.wcaId) && state.get(c.wcaId)[c.round.eventId] && state.get(c.wcaId)[c.round.eventId][c.type]) || null;
              const ids = [];
              if (prev > 0) {
                for (const other of members.keys()) {
                  if (other === c.wcaId) continue;
                  const v = state.get(other) && state.get(other)[c.round.eventId] && state.get(other)[c.round.eventId][c.type];
                  if (v > 0 && v < prev && c.value < v) ids.push([other, v]);
                }
              }
              return [c, ids.sort((a, b) => a[1] - b[1]).map((x) => x[0])];
            })
          );
          // The personal best each result replaces (null when the person had none in that event).
          const replaced = new Map(
            toPost.map((c) => {
              const evs = state.get(c.wcaId);
              const rec = evs && evs[c.round.eventId];
              return [c, rec ? rec[c.type] : null];
            })
          );
          for (const c of rg.items) applyResult(state, c.wcaId, c.round.eventId, c.type, c.value);
          if (!toPost.length) continue;
          const after = snapshotOf(core.computeRankings(peopleNow(), events));
          const id = rg.wcaId;
          const stats = {
            eventRank: {},
            sor: {},
            pr: {},
            passed: {},
            kinch: {
              pos: { from: before.kinch.get(id), to: after.kinch.get(id) },
              score: { from: before.kinchScore.get(id), to: after.kinchScore.get(id) },
            },
          };
          for (const c of toPost) {
            const rankKey = `${c.round.eventId}|${c.type}|${id}`;
            stats.eventRank[c.type] = after.eventRank.get(rankKey);
            stats.passed[c.type] = passed.get(c);
            stats.sor[c.type] = {
              pos: { from: before.sor[c.type].get(id), to: after.sor[c.type].get(id) },
              total: { from: before.sorTotal[c.type].get(id), to: after.sorTotal[c.type].get(id) },
            };
            stats.pr[c.type] = {
              previous: replaced.get(c),
              now: c.value,
              posFrom: before.eventRank.get(rankKey),
              posTo: after.eventRank.get(rankKey),
            };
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
      // far: an announced FaR (a tie is not one); the weekend overview counts these.
      g.rows.push({ ...c.row, posted: true, far: !!(c.far && !c.far.tie) });
    }

    await savePings(silentRows);
    silent += silentRows.length;
    // One message per person per poll: all of a person's new results at this competition go together.
    const byPerson = new Map();
    for (const g of [...groups.values()].sort((a, b) => a.at - b.at)) {
      if (!byPerson.has(g.wcaId)) byPerson.set(g.wcaId, []);
      byPerson.get(g.wcaId).push(g);
    }
    const messages = [];
    for (const list of byPerson.values()) {
      for (let i = 0; i < list.length; i += CARDS_PER_MESSAGE) messages.push(list.slice(i, i + CARDS_PER_MESSAGE));
    }
    messages.sort((a, b) => a[0].at - b[0].at);
    let compInfo = null; // the competition's name and flag, looked up once and only if something is posted
    let links = null; // /link accounts, read once and only if something is posted
    const hadPosted = new Set(existing.filter((r) => r.posted && r.wca_id && !String(r.result_id).startsWith('competition-count:')).map((r) => r.wca_id));
    for (const chunk of messages) {
      if (posted >= maxPosts) {
        held++;
        continue;
      }
      if (!compInfo) compInfo = { id: detail.id, name: detail.name, flag: competitionFlag(await getCompetitionCountry(detail.wcaId)) };
      const wcaId = chunk[0].wcaId;
      const discordId = (feed.discordIds && feed.discordIds[wcaId]) || (links || (links = await loadDiscordLinks())).get(wcaId);
      const avatar = wantAvatars && official ? official.avatars.get(wcaId) || null : null;
      // The PR streak goes on a member's first PR message of a competition.
      if (feed.streaks !== false && !hadPosted.has(wcaId)) {
        hadPosted.add(wcaId);
        const streak = await prStreak(wcaId, detail.wcaId);
        if (streak >= 2) chunk[0].streak = streak;
      }
      const embeds = [];
      chunk.forEach((g, i) => embeds.push(...groupMessage(feed, compInfo, g, nameOf, avatar, { noAuthor: i > 0 }).embeds));
      const sent = await deliver(ctx, { embeds }, discordId ? [String(discordId)] : []);
      if (sent) {
        posted++;
        const messageId = typeof sent === 'string' ? sent : null;
        for (const g of chunk) await savePings(messageId ? g.rows.map((r) => ({ ...r, message_id: messageId })) : g.rows);
      } else {
        console.error(`[${feed.id}] could not post for ${wcaId}; it will be retried next run`);
        await alertAdmin(feed.id, 'discord', `${feed.id}:${Math.floor(Date.now() / 3600000)}`, `Discord did not accept a ${feed.id} message`, `A PR message for ${wcaId} at ${detail.name} could not be posted; it is retried every run. Check the ${feed.id} webhook.`);
      }
    }
    milestones += await postMilestones(feed, ctx, detail, trackedIds, resultsByRound, existing, nameOf);
    overviews += await postRoundOverviews(feed, ctx, detail, trackedIds, resultsByRound, seen, nameOf, fields, levelFor);
  }
  console.log(
    `[${feed.id}] ${DRY_RUN ? 'would post' : 'posted'} ${posted} (+${overviews} round overviews, ${milestones} milestones), ${DRY_RUN ? 'would save' : 'saved'} ${silent} silently, held back ${held}`
  );
}

const recordsQuery = (rich) =>
  `{ recentRecords { tag type attemptResult result { id enteredAt attempts { result } person { wcaId name country { iso2 } } ` +
  `round { id name ${rich ? 'number ' : ''}competitionEvent { ${rich ? 'competition { id name wcaId } ' : ''}event { id name } } } } } }`;

async function runRecordsFeed(feed, ctx) {
  const maxAgeMs = (WINDOW_OVERRIDE || feed.maxAgeMinutes || DEFAULT_MAX_AGE_MINUTES) * 60000;
  const maxPosts = MAX_POSTS_OVERRIDE || feed.maxPostsPerRun || DEFAULT_MAX_POSTS;
  const tags = new Set(feed.tags || ['NR', 'CR', 'WR']);
  const countries = new Set((feed.countries || []).map((c) => c.toUpperCase()));
  const worldwideTags = new Set(feed.worldwideTags || []); // these tags are announced whatever the person's country
  const wantAvatars = feed.avatars !== false;

  let r = await live(recordsQuery(true));
  if (!r.data) {
    console.warn(
      `[${feed.id}] the competition name, round number or competition id is not available on records (${JSON.stringify(r.errors || r).slice(0, 200)}); continuing without them`
    );
    r = await live(recordsQuery(false));
  }
  if (!r.data || !r.data.recentRecords) throw new Error(`recentRecords failed: ${JSON.stringify(r.errors || r).slice(0, 200)}`);

  const all = [...r.data.recentRecords];
  try {
    all.push(
      ...(await newRecords((rec) => {
        const iso = String(rec.country_iso2 || '??').toUpperCase();
        return tags.has(rec.record_tag) && (!countries.size || worldwideTags.has(rec.record_tag) || countries.has(iso));
      }))
    );
  } catch (e) {
    console.warn(`[${feed.id}] could not read the WCA website's records (${e.message})`);
  }
  const tagCounts = {};
  let newest = 0;
  for (const item of all) {
    tagCounts[item.tag] = (tagCounts[item.tag] || 0) + 1;
    newest = Math.max(newest, Date.parse(item.result && item.result.enteredAt) || 0);
  }
  console.log(
    `[${feed.id}] WCA Live's recent list: ${all.length} records (${Object.entries(tagCounts).map(([t, n]) => `${t} ${n}`).join(', ') || 'none'}); ` +
      `newest entered ${newest ? new Date(newest).toISOString() : 'unknown'}`
  );

  const skippedCountries = new Map();
  const wanted = all.filter((item) => {
    const person = item.result && item.result.person;
    if (!person || !tags.has(item.tag)) return false;
    if (item.attemptResult <= 0) return false;
    // "mute": { "events": ["fto"], "until": "<time>" } in the feed leaves those events out until then.
    if (feed.mute && Date.now() < Date.parse(feed.mute.until)) {
      const round = item.result.round;
      const event = round && round.competitionEvent && round.competitionEvent.event;
      if (event && (feed.mute.events || []).includes(event.id)) return false;
    }
    if (countries.size && !worldwideTags.has(item.tag)) {
      const iso = person.country && person.country.iso2 ? person.country.iso2.toUpperCase() : '??';
      if (!countries.has(iso)) {
        skippedCountries.set(iso, (skippedCountries.get(iso) || 0) + 1);
        return false;
      }
    }
    return true;
  });
  console.log(
    `[${feed.id}] ${wanted.length} match the tags and countries` +
      (skippedCountries.size ? `; skipped by country: ${[...skippedCountries].map(([c, n]) => `${c} ${n}`).join(', ')}` : '')
  );

  const since = encodeURIComponent(new Date(Date.now() - 45 * 86400000).toISOString());
  const existing = await loadPingsSafe(feed.id, `&created_at=gte.${since}`);
  const seen = new Set(existing.map((row) => keyOf(row.result_id, row.type, row.value)));

  wanted.sort((a, b) => Date.parse(a.result.enteredAt) - Date.parse(b.result.enteredAt));
  let posted = 0;
  let silent = 0;
  let held = 0;
  let already = 0;
  const silentRows = [];
  const toPost = new Map(); // result id -> { items, rows }
  for (const item of wanted) {
    const res = item.result;
    const key = keyOf(res.id, item.type, item.attemptResult);
    if (seen.has(key)) {
      already++;
      continue;
    }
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
    const res = entry.items[0].result;
    const person = wantAvatars && res.person.wcaId ? await getPerson(res.person.wcaId) : null;
    const comp = res.round.competitionEvent.competition;
    const country = comp && comp.wcaId ? await getCompetitionCountry(comp.wcaId) : '';
    const message = recordMessage(feed, entry.items, { avatar: person && person.avatar, competitionFlag: competitionFlag(country) });
    const ok = await deliver(ctx, message, []);
    if (ok) {
      posted++;
      await savePings(entry.rows);
    } else {
      console.error(`[${feed.id}] could not post a record; it will be retried next run`);
    }
  }
  console.log(
    `[${feed.id}] ${DRY_RUN ? 'would post' : 'posted'} ${posted}, ${DRY_RUN ? 'would save' : 'saved'} ${silent} silently (older than ${Math.round(maxAgeMs / 60000)} min), ` +
      `held back ${held}, ${already} already announced`
  );
}

// ---------------------------------------------------------------------------

async function main() {
  const feedsText = fs.readFileSync(FEEDS_FILE, 'utf8');
  let config;
  try {
    config = JSON.parse(feedsText);
  } catch (e) {
    const at = Number((/position (\d+)/.exec(e.message) || [])[1]);
    const line = Number.isFinite(at) ? feedsText.slice(0, at).split('\n').length : '?';
    throw new Error(`live-feeds.json is not valid JSON (${e.message}); look near line ${line}, usually a missing or extra comma`);
  }
  let webhooks = {};
  try {
    webhooks = JSON.parse(process.env.DISCORD_WEBHOOKS || '{}');
  } catch (e) {
    throw new Error('DISCORD_WEBHOOKS is not valid JSON');
  }
  console.log(`Live bot${DRY_RUN ? ' (DRY RUN: nothing is sent or saved)' : ''}`);
  if (webhooks.admin && !DRY_RUN && !DISCORD_WEBHOOK_RE.test(webhooks.admin)) {
    console.error('[admin] the "admin" webhook is not a Discord webhook address: alerts only go to the log');
  } else if (webhooks.admin || DRY_RUN) {
    ADMIN = { feedId: 'admin', webhook: webhooks.admin || null, roleId: null };
  } else {
    console.log('No "admin" webhook in DISCORD_WEBHOOKS: watchdog alerts only go to the log');
  }

  let failed = false;
  let feedsRun = 0;
  if (ONLY_FEED) console.log(`Only running the feed "${ONLY_FEED}" (the other feeds are skipped)`);
  if (OVERVIEWS_ONLY) console.log('Only round overviews (no PR messages, no weekend overview)');
  for (const feed of config.feeds || []) {
    if (feed.enabled === false) continue;
    if (ONLY_FEED && feed.id.toLowerCase() !== ONLY_FEED) continue;
    feedsRun++;
    const webhook = webhooks[feed.id];
    if (!DRY_RUN) {
      if (!webhook) {
        console.error(
          `[${feed.id}] no webhook for this feed in DISCORD_WEBHOOKS (it has: ${Object.keys(webhooks).join(', ') || 'nothing'}): skipped. ` +
            `Add "${feed.id}" to the secret, or set "enabled": false for this feed`
        );
        failed = true;
        continue;
      }
      if (!DISCORD_WEBHOOK_RE.test(webhook)) {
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
        const sample = sampleMessage(feed);
        const ok = await deliver(ctx, { content: `✅ Live bot test for the **${feed.id}** feed. A real ping looks like this:`, embeds: sample.embeds }, []);
        console.log(`[${feed.id}] test message ${DRY_RUN ? 'printed' : ok ? 'sent' : 'FAILED'}`);
        if (!ok) failed = true;
        continue;
      }
      if (FORCE_WEEKEND) {
        if (feed.type === 'group') await runWeekendOverview(feed, ctx, true);
        continue;
      }
      if (FORCE_PREVIEW) {
        if (feed.type === 'group') await runUpcomingPreview(feed, ctx, true);
        continue;
      }
      if (feed.type === 'group') {
        // Each step runs even if an earlier one failed (the preview needs nothing from WCA Live), and a failure still turns the run red.
        const steps = [['PR poll', () => runGroupFeed(feed, ctx)]];
        if (!OVERVIEWS_ONLY) {
          steps.push(['weekend overview', () => runWeekendOverview(feed, ctx, false)]);
          steps.push(['upcoming preview', () => runUpcomingPreview(feed, ctx, false)]);
        }
        for (const [name, step] of steps) {
          try {
            await step();
          } catch (e) {
            failed = true;
            console.error(`[${feed.id}] ${name} failed: ${e.message}`);
            await alertAdmin(feed.id, 'run', `${name}:${hashOf(e.message)}:${Math.floor(Date.now() / 21600000)}`, `${feed.id}: ${name} failed`, e.message);
          }
        }
      } else if (feed.type === 'records') await runRecordsFeed(feed, ctx);
      else console.warn(`[${feed.id}] unknown feed type "${feed.type}"`);
    } catch (e) {
      failed = true;
      console.error(`[${feed.id}] failed: ${e.message}`);
      await alertAdmin(feed.id, 'run', `feed:${hashOf(e.message)}:${Math.floor(Date.now() / 21600000)}`, `${feed.id} failed`, e.message);
    }
  }
  if (TEST_MESSAGE) {
    if (!ADMIN) console.log('[admin] no admin webhook: no test alert sent');
    else {
      const ok = await deliver(ADMIN, { embeds: [{ color: COLOR_ALERT, title: '✅ Watchdog test', description: 'Problems with the live bot (a round that cannot be read, no results for hours, a failed run) will appear in this channel.' }], ping: false }, []);
      console.log(`[admin] test alert ${DRY_RUN ? 'printed' : ok ? 'sent' : 'FAILED'}`);
      if (!ok) failed = true;
    }
  }
  if (ONLY_FEED && !feedsRun) {
    console.error(`No enabled feed is called "${ONLY_FEED}" (feeds: ${(config.feeds || []).map((f) => f.id).join(', ')})`);
    failed = true;
  }
  if (failed) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}

module.exports = { deliver, runWeekendOverview, runUpcomingPreview, main, formatValue, formatMultiBlind, formatAttempts, solveParts, groupMessage, recordMessage, escapeMd };
