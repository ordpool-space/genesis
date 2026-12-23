// Before a deploy: puts the scripts and styles of the build that is live now
// next to the new ones, so a page that is still open can load its parts after
// the deploy. Exactly one generation: build-files.txt names what a build made
// itself, and only that is carried into the next one.
//
//   node scripts/carry-previous-build.mjs <new build> <live build>
//
// DROP_PREVIOUS_BUILD=true carries nothing. It is for a deploy that closes a
// security hole, where the scripts before it must not stay reachable.
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LIST = 'build-files.txt';
/** main-6DPHBZMJ.js: a name that changes with its content. */
const HASHED = /^[a-zA-Z0-9_]+-[A-Z0-9]{8}\.(js|css)$/;

const [next, live] = process.argv.slice(2);
if (!next || !live) throw new Error('usage: carry-previous-build.mjs <new build> <live build>');
const drop = process.env.DROP_PREVIOUS_BUILD ?? '';
if (!['', 'true', 'false'].includes(drop)) throw new Error(`DROP_PREVIOUS_BUILD is "${drop}", it takes true or false`);

/** The scripts and styles in a build. One without a hash in its name would be mixed up between two builds. */
function hashedFiles(dir) {
  const files = readdirSync(dir).filter((file) => /\.(js|css)$/.test(file)).sort();
  const odd = files.filter((file) => !HASHED.test(file));
  if (odd.length > 0) throw new Error(`${dir} has files without a hash in the name: ${odd.join(', ')}`);
  if (!files.some((file) => file.startsWith('main-'))) throw new Error(`${dir} has no main file, so it is no build of this app`);
  return files;
}

if (existsSync(join(next, LIST))) throw new Error(`${next} already has ${LIST}: it is not a fresh build`);
const own = hashedFiles(next);
writeFileSync(join(next, LIST), own.join('\n') + '\n');

if (drop === 'true') {
  console.log('DROP_PREVIOUS_BUILD is set: nothing is carried over');
} else {
  const present = hashedFiles(live);
  // A build without the list carries nothing from elsewhere: all its files are its own.
  const liveOwn = existsSync(join(live, LIST)) ? readFileSync(join(live, LIST), 'utf8').trim().split('\n') : present;
  const missing = liveOwn.filter((file) => !present.includes(file));
  if (missing.length > 0) throw new Error(`${live} lacks files its own ${LIST} names: ${missing.join(', ')}`);

  const carried = liveOwn.filter((file) => !own.includes(file));
  for (const file of carried) copyFileSync(join(live, file), join(next, file));
  console.log(`carried over from the live build: ${carried.join(', ') || 'nothing, all names are the same'}`);
}
