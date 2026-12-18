// @ts-nocheck
// Supabase Edge Function "discord-interactions": answers Discord slash commands (/pb, /rank, /nextcomp) for the group list.
// Discord calls this URL for every command (Interactions Endpoint URL), so no bot has to be running anywhere.
// Deploy from the Supabase dashboard (Edge Functions) with JWT verification OFF, like wca-auth: Discord cannot send a Supabase
// login header. It is safe because every request must carry a valid Discord signature.
//
// Secrets (Edge Functions > Secrets): DISCORD_PUBLIC_KEY (the application's Public Key), DISCORD_GUILD_IDS (the server id, or
// several separated by commas: the only servers it answers in). Optional: DISCORD_LIST_SLUG (default "fa").
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided automatically.
//
// Data: the list's built rankings.json and upcoming.json from the private list-data bucket (read with the service key).
// Results are the official bests as of the last daily build, so a result the WCA has not published yet is not in them.
import nacl from "https://esm.sh/tweetnacl@1.0.3";

const EVENT_ORDER = ["333", "222", "444", "555", "666", "777", "333bf", "333fm", "333oh", "clock", "minx", "pyram", "skewb", "sq1", "444bf", "555bf", "333mbf", "fto"];
const EVENT_SHORT = {
  "333": "3x3", "222": "2x2", "444": "4x4", "555": "5x5", "666": "6x6", "777": "7x7", "333bf": "3BLD", "333fm": "FMC", "333oh": "OH",
  clock: "Clock", minx: "Megaminx", pyram: "Pyraminx", skewb: "Skewb", sq1: "Square-1", "444bf": "4BLD", "555bf": "5BLD", "333mbf": "MBLD", fto: "FTO",
};
const MEAN_EVENTS = new Set(["333bf", "444bf", "555bf", "666", "777", "333fm"]);
const COLOR = 0x4f7cff;
const EPHEMERAL = 64;

const hexToBytes = (hex) => Uint8Array.from((hex.match(/../g) || []).map((h) => parseInt(h, 16)));
const ordinal = (n) => {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] || "th"}`;
};
// Names are typed by strangers: no mentions, no accidental markdown.
const esc = (t) => String(t == null ? "" : t).replace(/@/g, "@\u200b").replace(/([\\*_~`|>])/g, "\\$1");
const plain = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const reply = (data) => json({ type: 4, data: { allowed_mentions: { parse: [] }, ...data } });
const say = (content, ephemeral = true) => reply({ content, flags: ephemeral ? EPHEMERAL : 0 });

function verified(body, signature, timestamp) {
  try {
    const key = Deno.env.get("DISCORD_PUBLIC_KEY") || "";
    if (!signature || !timestamp || !key) return false;
    if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 900) return false; // a recorded request cannot be replayed later
    return nacl.sign.detached.verify(new TextEncoder().encode(timestamp + body), hexToBytes(signature), hexToBytes(key));
  } catch (_e) {
    return false;
  }
}

// ---- data (kept for a minute per running instance) ----
let cache = null;
async function supabase(path) {
  const base = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  return await fetch(base + path, { headers: { apikey: key, authorization: `Bearer ${key}` } });
}
async function loadData() {
  if (cache && Date.now() - cache.at < 60000) return cache;
  const slug = Deno.env.get("DISCORD_LIST_SLUG") || "fa";
  const lists = await (await supabase(`/rest/v1/lists?slug=eq.${encodeURIComponent(slug)}&select=id,name`)).json();
  if (!Array.isArray(lists) || !lists.length) throw new Error("list not found");
  const id = lists[0].id;
  const rankingsRes = await supabase(`/storage/v1/object/list-data/${id}/rankings.json`);
  if (!rankingsRes.ok) throw new Error("no rankings yet");
  const upcomingRes = await supabase(`/storage/v1/object/list-data/${id}/upcoming.json`);
  cache = { at: Date.now(), rankings: await rankingsRes.json(), upcoming: upcomingRes.ok ? await upcomingRes.json() : null, name: lists[0].name };
  return cache;
}

// Competition ranking: 1 + the number of rows strictly ahead.
function positionOf(list, wcaId, valueOf, higherIsBetter) {
  const mine = list.find((x) => x.wcaId === wcaId);
  if (!mine) return null;
  return 1 + list.filter((x) => (higherIsBetter ? valueOf(x) > valueOf(mine) : valueOf(x) < valueOf(mine))).length;
}
const listLabel = (d) => d.rankings.listName || d.name || "Group";
const footerOf = (d) => ({ text: `${listLabel(d)} · official results as of ${d.rankings.generatedAt ? String(d.rankings.generatedAt).slice(0, 10) : "the last build"}` });

// ---- commands ----
function pbReply(d, wcaId) {
  const r = d.rankings;
  const person = (r.people || []).find((p) => p.wcaId === wcaId);
  if (!person) return say("I couldn't find that person in the list.");
  const head = [];
  const kinch = positionOf(r.kinch.overall, wcaId, (x) => x.score, true);
  const kinchRow = r.kinch.overall.find((x) => x.wcaId === wcaId);
  if (kinch) head.push(`Kinch **${kinchRow.score.toFixed(2)}** (${ordinal(kinch)})`);
  for (const type of ["single", "average"]) {
    const row = r.sumOfRanks[type].find((x) => x.wcaId === wcaId);
    const pos = positionOf(r.sumOfRanks[type], wcaId, (x) => x.total, false);
    if (row && pos) head.push(`Sum of Ranks ${type} **${row.total}** (${ordinal(pos)})`);
  }
  const events = [...(r.events || [])].sort((a, b) => EVENT_ORDER.indexOf(a.id) - EVENT_ORDER.indexOf(b.id));
  const lines = [];
  for (const ev of events) {
    const s = (ev.single || []).find((x) => x.wcaId === wcaId);
    const a = (ev.average || []).find((x) => x.wcaId === wcaId);
    if (!s && !a) continue;
    const parts = [];
    if (a) parts.push(`**${a.display}** ${MEAN_EVENTS.has(ev.id) ? "mean" : "average"} (${ordinal(a.rank)})`);
    if (s) parts.push(`${s.display} single (${ordinal(s.rank)})`);
    lines.push(`**${EVENT_SHORT[ev.id] || ev.name}** · ${parts.join(" · ")}`);
  }
  return reply({
    flags: EPHEMERAL,
    embeds: [{
      color: COLOR,
      title: String(person.name).slice(0, 256),
      url: `https://www.worldcubeassociation.org/persons/${wcaId}`,
      description: [head.join(" · "), "", lines.join("\n") || "No official results."].join("\n").slice(0, 4000),
      footer: footerOf(d),
    }],
  });
}

function topLines(rows, valueText, n, names) {
  return rows.slice(0, n).map((x) => `${x.pos}. ${esc(x.name || (names && names.get(x.wcaId)) || x.wcaId)} · ${valueText(x)}`).join("\n") || "Nobody yet";
}
function rankReply(d, eventId, typeIn) {
  const r = d.rankings;
  const names = new Map((r.people || []).map((p) => [p.wcaId, p.name]));
  if (!eventId) {
    const kinch = [...r.kinch.overall].sort((a, b) => b.score - a.score).map((x) => ({ ...x, pos: positionOf(r.kinch.overall, x.wcaId, (y) => y.score, true) }));
    const sor = (type) => [...r.sumOfRanks[type]].sort((a, b) => a.total - b.total).map((x) => ({ ...x, pos: positionOf(r.sumOfRanks[type], x.wcaId, (y) => y.total, false) }));
    return reply({
      embeds: [{
        color: COLOR,
        title: `${esc(listLabel(d))} rankings`,
        fields: [
          { name: "Kinch", value: topLines(kinch, (x) => x.score.toFixed(2), 10, names).slice(0, 1024) },
          { name: "Sum of Ranks (single)", value: topLines(sor("single"), (x) => x.total, 5, names).slice(0, 1024) },
          { name: "Sum of Ranks (average)", value: topLines(sor("average"), (x) => x.total, 5, names).slice(0, 1024) },
        ],
        footer: footerOf(d),
      }],
    });
  }
  const ev = (r.events || []).find((e) => e.id === eventId);
  if (!ev) return say("I don't know that event.");
  const type = typeIn === "single" || ev.hasAverage === false ? "single" : "average";
  const rows = (ev[type] || []).map((x) => ({ ...x, pos: x.rank }));
  return reply({
    embeds: [{
      color: COLOR,
      title: `${ev.name} ${type === "single" ? "single" : MEAN_EVENTS.has(ev.id) ? "mean" : "average"}`,
      description: topLines(rows, (x) => `**${x.display}**`, 10, names),
      footer: footerOf(d),
    }],
  });
}

function nextcompReply(d) {
  const u = d.upcoming;
  if (!u) return say("The upcoming competitions have not been built yet.");
  if (u.skipped) return say("Upcoming competitions are not tracked for lists this big.");
  const today = new Date(Date.now() + 10 * 3600 * 1000).toISOString().slice(0, 10); // Brisbane date
  const next = (u.competitions || []).filter((c) => c.date && c.date >= today).slice(0, 3);
  if (!next.length) return say(`No upcoming competitions with ${listLabel(d)} members registered.`, false);
  const fmt = (day) => new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
  return reply({
    embeds: next.map((c) => {
      const people = (c.attendees || []).map((a) => `**${esc(a.name)}**`);
      const events = (c.eventIds || []).map((id) => EVENT_SHORT[id] || id).join(", ");
      const when = c.endDate && c.endDate !== c.date ? `${fmt(c.date)} – ${fmt(c.endDate)}` : fmt(c.date);
      return {
        color: COLOR,
        title: String(c.name).slice(0, 256),
        url: c.url,
        description: [`${[c.city, when].filter(Boolean).join(" · ")}`, events ? `Events: ${events}` : "", `Attending (${people.length}): ${people.join(", ")}`].filter(Boolean).join("\n").slice(0, 4000),
        footer: footerOf(d),
      };
    }),
  });
}

function autocomplete(d, query) {
  const q = plain(query);
  const kinch = new Map((d.rankings.kinch.overall || []).map((x, i) => [x.wcaId, i]));
  const matches = (d.rankings.people || [])
    .filter((p) => !q || plain(p.name).includes(q) || p.wcaId.toLowerCase().startsWith(q))
    .sort((a, b) => (plain(a.name).startsWith(q) ? 0 : 1) - (plain(b.name).startsWith(q) ? 0 : 1) || (kinch.get(a.wcaId) ?? 999) - (kinch.get(b.wcaId) ?? 999))
    .slice(0, 25);
  return json({ type: 8, data: { choices: matches.map((p) => ({ name: String(p.name).slice(0, 100), value: p.wcaId })) } });
}

export async function handle(req) {
  if (req.method !== "POST") return new Response("Discord interactions endpoint", { status: 200 });
  const body = await req.text();
  if (!verified(body, req.headers.get("x-signature-ed25519"), req.headers.get("x-signature-timestamp"))) {
    return new Response("invalid request signature", { status: 401 });
  }
  const i = JSON.parse(body);
  if (i.type === 1) return json({ type: 1 }); // Discord's check of the endpoint
  const guilds = (Deno.env.get("DISCORD_GUILD_IDS") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const allowed = i.guild_id && guilds.includes(String(i.guild_id));
  try {
    if (i.type === 4) {
      if (!allowed) return json({ type: 8, data: { choices: [] } });
      const focused = (i.data.options || []).find((o) => o.focused);
      return autocomplete(await loadData(), focused ? String(focused.value) : "");
    }
    if (i.type !== 2) return say("Not supported.");
    if (!allowed) return say("This command is not available in this server.");
    const opt = (name) => ((i.data.options || []).find((o) => o.name === name) || {}).value;
    const d = await loadData();
    if (i.data.name === "pb") return pbReply(d, String(opt("person") || "").toUpperCase());
    if (i.data.name === "rank") return rankReply(d, opt("event"), opt("type"));
    if (i.data.name === "nextcomp") return nextcompReply(d);
    return say("Unknown command.");
  } catch (e) {
    console.error("discord-interactions failed:", e && e.message);
    return say("Something went wrong reading the rankings. Try again in a minute.");
  }
}

Deno.serve(handle);
