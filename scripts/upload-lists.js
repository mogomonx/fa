// Uploads built JSON to the private list-data bucket (<list uuid>/<file>),
// minified (the 50MB free-tier file limit is easier to stay under).
//
//   node scripts/upload-lists.js --level=basic|full slug...   everything + meta.json
//   node scripts/upload-lists.js --files=rankings.json slug...   just those files
//
// State pages are public, so their page files are also staged, gzipped, in
// <build>/publish/<slug>/. The workflow copies that folder to R2 (pages/<slug>/).
// Nothing else is ever staged: private and unlisted lists stay in Supabase.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { getListContext, MANIFEST_PATH } = require('./lib/list-context');
const { uploadObject } = require('./lib/supabase-admin');

const FILES = [
  'rankings.json', 'individual-rankings.json', 'historical-records.json',
  'full-results.json', 'streaks.json', 'recent-activity.json', 'rolling-averages.json',
  'upcoming.json',
  'state-assignments.json', // state lists only (written by build-states.js)
  'state-unassigned.json',  // state lists only: people with no state, for the admin view
];
const LIMIT = 45 * 1024 * 1024;

// What a state page downloads. state-assignments.json and state-unassigned.json are
// for the admin view and are deliberately not here.
const PUBLIC_FILES = new Set([
  'rankings.json', 'individual-rankings.json', 'historical-records.json',
  'full-results.json', 'streaks.json', 'upcoming.json', 'meta.json',
]);
const BUILD_DIR = path.dirname(MANIFEST_PATH);

// Which slugs the database says are state lists (written by sync-lists.js). Going by
// the list's kind, not its name, so a group called "state-..." is never published.
function stateSlugs() {
  const file = path.join(BUILD_DIR, 'states-input.json');
  if (!fs.existsSync(file)) return new Set();
  return new Set(JSON.parse(fs.readFileSync(file, 'utf8')).lists.map((l) => l.slug));
}

function stage(slug, file, body) {
  const dir = path.join(BUILD_DIR, 'publish', slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${file}.gz`), zlib.gzipSync(body, { level: 9 }));
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => (args.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1] || '';
  const level = opt('level');
  const files = opt('files') ? opt('files').split(',').filter((f) => FILES.includes(f)) : FILES;
  const slugs = args.filter((a) => !a.startsWith('--'));

  const states = stateSlugs();

  for (const slug of slugs) {
    const publish = (file, body) => {
      if (states.has(slug) && PUBLIC_FILES.has(file)) stage(slug, file, body);
    };
    const ctx = getListContext(slug);
    for (const file of files) {
      const p = path.join(ctx.dataDir, file);
      if (!fs.existsSync(p)) { console.log(`  ${slug}/${file}: not built, skipping`); continue; }
      const body = JSON.stringify(JSON.parse(fs.readFileSync(p, 'utf8')));
      if (Buffer.byteLength(body) > LIMIT) throw new Error(`${slug}/${file} is over 45MB; cap the list size.`);
      await uploadObject(`${ctx.uuid}/${file}`, body);
      publish(file, body); // after the upload, so R2 never gets ahead of Supabase
      console.log(`  uploaded ${slug}/${file} (${(Buffer.byteLength(body) / 1e6).toFixed(1)} MB)`);
    }
    if (level) {
      const meta = JSON.stringify({ level, generatedAt: new Date().toISOString(), name: ctx.listName });
      await uploadObject(`${ctx.uuid}/meta.json`, meta);
      publish('meta.json', meta);
    }
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
