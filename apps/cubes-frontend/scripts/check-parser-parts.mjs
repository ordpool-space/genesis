// After a build: which files of ordpool-parser are in it. Only the inscription
// parser and what it imports belong there. The build's own list of sources
// (`ng build --stats-json`) names them; it lies in the folder that gets
// published, so it is deleted here whatever the check finds.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PARSER = 'node_modules/ordpool-parser/dist/';
const ALLOWED = [
  'inscription/inscription-parser.service.helper.js',
  'inscription/inscription-parser.service.js',
  'inscription/inscription-parser.service.properties.helper.js',
  'lib/brotli-decode.js',
  'lib/cbor.js',
  'lib/conversions.js',
  'lib/op-codes.js',
  'lib/reader.js',
  'lib/transaction-shape.js',
  'types/digital-artifact.js',
];

const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');
const statsFile = join(dist, 'browser-stats.json');
const { outputs } = JSON.parse(readFileSync(statsFile, 'utf8'));
rmSync(statsFile);

const missing = Object.keys(outputs).filter((file) => file.endsWith('.js') && !existsSync(join(dist, file)));
if (missing.length > 0) throw new Error(`the list of sources is not from this build, dist has no ${missing.join(', ')}`);

const carried = Object.entries(outputs).flatMap(([file, { inputs }]) =>
  Object.entries(inputs).filter(([source, { bytesInOutput }]) => bytesInOutput > 0 && source.includes('node_modules/ordpool-parser/'))
    .map(([source, { bytesInOutput }]) => ({ file, source, bytes: bytesInOutput })));
if (!carried.some(({ source }) => source === `${PARSER}${ALLOWED[1]}`)) throw new Error('the inscription parser itself is in no built file, so this check looks at the wrong files');

const extra = carried.filter(({ source }) => !ALLOWED.some((allowed) => source === `${PARSER}${allowed}`));
if (extra.length > 0) {
  console.error(`The build carries files of ordpool-parser the page does not use:\n${extra.map((e) => `${e.file}: ${e.source} (${e.bytes} bytes)`).join('\n')}`);
  process.exit(1);
}
console.log(`ordpool-parser in the build:\n${carried.map((e) => `  ${e.bytes} ${e.source.slice(PARSER.length)}`).join('\n')}`);
