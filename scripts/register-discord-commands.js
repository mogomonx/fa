#!/usr/bin/env node
'use strict';

/*
 * Registers the slash commands (/pb, /rank, /nextcomp) in one Discord server. Run by .github/workflows/register-discord-commands.yml
 * (by hand from the Actions tab); run it again whenever this list of commands changes. It replaces the server's whole command
 * list, so commands not listed here disappear.
 *
 * Repository secrets: DISCORD_APP_ID, DISCORD_GUILD_ID, DISCORD_BOT_TOKEN (the token is only used to register commands).
 */

const APP_ID = (process.env.DISCORD_APP_ID || '').trim();
const GUILD_ID = (process.env.DISCORD_GUILD_ID || '').trim();
const TOKEN = (process.env.DISCORD_BOT_TOKEN || '').trim();

const EVENTS = [
  ['333', '3x3x3 Cube'], ['222', '2x2x2 Cube'], ['444', '4x4x4 Cube'], ['555', '5x5x5 Cube'], ['666', '6x6x6 Cube'], ['777', '7x7x7 Cube'],
  ['333bf', '3x3x3 Blindfolded'], ['333fm', '3x3x3 Fewest Moves'], ['333oh', '3x3x3 One-Handed'], ['clock', 'Clock'], ['minx', 'Megaminx'],
  ['pyram', 'Pyraminx'], ['skewb', 'Skewb'], ['sq1', 'Square-1'], ['444bf', '4x4x4 Blindfolded'], ['555bf', '5x5x5 Blindfolded'],
  ['333mbf', '3x3x3 Multi-Blind'], ['fto', 'Face-Turning Octahedron'],
];

const COMMANDS = [
  {
    name: 'pr',
    description: "A group member's personal records and ranks in the group",
    options: [{ type: 3, name: 'person', description: 'Group member', required: true, autocomplete: true }],
  },
  {
    name: 'rank',
    description: 'The group rankings: overall, or one event',
    options: [
      { type: 3, name: 'event', description: 'Event (leave empty for the overall rankings)', required: false, choices: EVENTS.map(([value, name]) => ({ name, value })) },
      { type: 3, name: 'type', description: 'Single or average (default: average)', required: false, choices: [{ name: 'Single', value: 'single' }, { name: 'Average', value: 'average' }] },
    ],
  },
  { name: 'nextcomp', description: 'The next competitions with group members registered' },
];

async function main() {
  if (!/^\d{5,25}$/.test(APP_ID) || !/^\d{5,25}$/.test(GUILD_ID)) throw new Error('DISCORD_APP_ID and DISCORD_GUILD_ID must be the numeric ids (repository secrets)');
  if (!TOKEN) throw new Error('DISCORD_BOT_TOKEN is missing (repository secret)');
  const res = await fetch(`https://discord.com/api/v10/applications/${APP_ID}/guilds/${GUILD_ID}/commands`, {
    method: 'PUT',
    headers: { authorization: `Bot ${TOKEN}`, 'content-type': 'application/json', 'user-agent': 'fa-live-bot (commands)' },
    body: JSON.stringify(COMMANDS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Discord refused the commands (HTTP ${res.status}): ${text.slice(0, 300)}`);
  console.log(`Registered ${JSON.parse(text).length} commands: ${JSON.parse(text).map((c) => '/' + c.name).join(', ')}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
