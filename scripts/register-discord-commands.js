#!/usr/bin/env node
'use strict';

/*
 * Registers the slash commands in one Discord server. The commands (names, descriptions, options) are written in
 * scripts/discord-commands.json: that is the one file to edit to change what a command says. Run by
 * .github/workflows/register-discord-commands.yml, automatically when that file is pushed, or by hand from the Actions tab.
 * It replaces the server's whole command list, so a command removed from the file disappears.
 *
 * Repository secrets: DISCORD_APP_ID, DISCORD_GUILD_ID, DISCORD_BOT_TOKEN (the token is only used to register commands).
 */

const fs = require('fs');
const path = require('path');

const APP_ID = (process.env.DISCORD_APP_ID || '').trim();
const GUILD_ID = (process.env.DISCORD_GUILD_ID || '').trim();
const TOKEN = (process.env.DISCORD_BOT_TOKEN || '').trim();
const FILE = process.env.DISCORD_COMMANDS_FILE || path.join(__dirname, 'discord-commands.json');

// The file's commands in the form Discord wants: "choices": "events" is replaced by the list called events under "shared", and
// the extra fields for /help ("group", keys starting with "_") are left out. Problems are explained in plain words.
function buildCommands(doc) {
  const shared = doc.shared || {};
  const problems = [];
  const commands = (doc.commands || []).map((c) => {
    if (!/^[a-z0-9_-]{1,32}$/.test(c.name || '')) problems.push(`command name "${c.name}" must be 1 to 32 lowercase letters, digits, - or _`);
    if (!c.description || c.description.length > 100) problems.push(`/${c.name}: the description must be 1 to 100 characters (it is ${(c.description || '').length})`);
    const options = (c.options || []).map((o) => {
      if (!o.description || o.description.length > 100) problems.push(`/${c.name} ${o.name}: the description must be 1 to 100 characters (it is ${(o.description || '').length})`);
      const { ...copy } = o;
      if (typeof o.choices === 'string') {
        if (!shared[o.choices]) problems.push(`/${c.name} ${o.name}: there is no list called "${o.choices}" under shared`);
        copy.choices = shared[o.choices];
      }
      for (const k of Object.keys(copy)) if (k.startsWith('_')) delete copy[k];
      return copy;
    });
    let seenOptional = false;
    for (const o of options) {
      if (!o.required) seenOptional = true;
      else if (seenOptional) problems.push(`/${c.name}: required option "${o.name}" must come before the optional ones`);
    }
    const out = { name: c.name, description: c.description };
    if (options.length) out.options = options;
    return out;
  });
  if (commands.length > 100) problems.push('Discord allows at most 100 commands');
  return { commands, problems };
}

async function main() {
  if (!/^\d{5,25}$/.test(APP_ID) || !/^\d{5,25}$/.test(GUILD_ID)) throw new Error('DISCORD_APP_ID and DISCORD_GUILD_ID must be the numeric ids (repository secrets)');
  if (!TOKEN) throw new Error('DISCORD_BOT_TOKEN is missing (repository secret)');
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    throw new Error(`scripts/discord-commands.json is not valid JSON (${e.message}); usually a missing or extra comma or quote`);
  }
  const { commands, problems } = buildCommands(doc);
  if (problems.length) throw new Error(`scripts/discord-commands.json has problems:\n- ${problems.join('\n- ')}`);
  const res = await fetch(`https://discord.com/api/v10/applications/${APP_ID}/guilds/${GUILD_ID}/commands`, {
    method: 'PUT',
    headers: { authorization: `Bot ${TOKEN}`, 'content-type': 'application/json', 'user-agent': 'fa-live-bot (commands)' },
    body: JSON.stringify(commands),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Discord refused the commands (HTTP ${res.status}): ${text.slice(0, 600)}`);
  const done = JSON.parse(text);
  console.log(`Registered ${done.length} commands: ${done.map((c) => '/' + c.name).join(', ')}`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
module.exports = { buildCommands };
