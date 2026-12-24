/**
 * Every request the cubes app sends to a server itself, with what each answer
 * means to the code and the test that proves it.
 *
 * `server-calls.vitest.ts` compares the table with the code in both directions,
 * so a request without an entry fails CI. Requests ordpool-sdk sends for the
 * app (coins, history, sending, scans, side images) stand in the SDK's own
 * table, `src/mapping/server-calls.mapping.ts` there.
 *
 * An answer rests on exactly one proof:
 * - `test`: an e2e test in which the real server on regtest gives it;
 * - `recorded`: a unit test holding the answer as the server gave it, for what
 *   regtest cannot give or gives only for a moment;
 * - `failure`: a unit test in which no usable answer comes, where the code
 *   reads nothing from the body.
 */

export type ServerName = 'electrs' | 'ord' | 'ordpool-backend' | 'cubes-index' | 'magic-eden-archive';

export interface ProvenBy { file: string; title: string }

export interface ServerAnswer {
  /** The situation on the server's side. */
  when: string;
  /** What our code makes of the answer. */
  reads: string;
  test?: ProvenBy;
  recorded?: ProvenBy & { source: string; date: string };
  failure?: ProvenBy;
}

export interface ServerCall {
  /** The source file that sends it. */
  file: string;
  /** The function a caller uses. */
  by: string;
  server: ServerName;
  method: 'GET';
  /** The path behind the server's base as the code writes it, every inserted value as `*`. */
  path: string;
  answers: ServerAnswer[];
  /** Why the request cannot be malformed; absent when it can, and then `answers` says what happens. */
  neverMalformed?: string;
}

const e2e = (spec: string, title: string): ProvenBy => ({ file: `e2e/regtest/specs/${spec}.e2e.spec.ts`, title });
const unit = (file: string, title: string): ProvenBy => ({ file: `src/app/services/${file}.vitest.ts`, title });

const NUMBERS = e2e('site-routes', 'site-routes: a typed inscription number becomes the id ord gives it, and one ord does not know or cannot read stays as typed');
const UNISAT_MINT = e2e('unisat-cube-mint-roundtrip', 'mint a cube via Unisat: fill form → sign in wallet → broadcast → ord indexes the HTML byte-for-byte');
const KNOWN_CUBE = e2e('cube-navigation', 'cube-navigation: loads a known cube detail page');
const CUBE_LIST = e2e('cube-navigation', 'cube-navigation: ArrowRight advances the cube list to the next page');
const ARCHIVE = 'cubes-data/archive-data';
const ARCHIVE_SOURCE = { source: 'ordpool-space.github.io/magic-eden-ordinals-archive', date: '2026-12-24' };

export const SERVER_CALLS: ServerCall[] = [
  {
    file: 'src/app/services/inscription-lookup.service.ts', by: 'InscriptionLookupService.lookupById', server: 'ord', method: 'GET', path: '/inscription/*',
    answers: [
      { when: 'ord has an inscription of this number', reads: 'its id, which replaces the number in the form', test: NUMBERS },
      { when: 'ord has no inscription of this number (404)', reads: 'null, the number stays as typed', test: NUMBERS },
      { when: 'the number is larger than ord can read (400)', reads: 'null, the number stays as typed', test: NUMBERS },
    ],
  },
  {
    file: 'src/app/services/mint-status.service.ts', by: 'MintStatusService.statusOf', server: 'electrs', method: 'GET', path: '/tx/*',
    neverMalformed: 'the txid is the one of the reveal this page has just sent',
    answers: [
      { when: 'the transaction is in the mempool', reads: 'mempool', test: UNISAT_MINT },
      { when: 'the transaction is in a block', reads: 'confirmed, with the block height', test: UNISAT_MINT },
      {
        when: 'the transaction is not known yet (404)', reads: 'nothing, the status shown stays',
        recorded: { ...unit('mint-status.lifecycle', 'treats a 404 as "nothing to apply" rather than as a state'), source: 'api.ordpool.space', date: '2026-12-24' },
      },
    ],
  },
  {
    file: 'src/app/services/price.service.ts', by: 'PriceService.getBtcUsd', server: 'ordpool-backend', method: 'GET', path: '/api/v1/prices',
    neverMalformed: 'takes no value',
    answers: [
      { when: 'the backend has no rate yet (USD -1)', reads: 'no rate', test: e2e('form-kit', 'form-kit: the form and the connect dialog in each state a visitor meets') },
      {
        when: 'the backend has a rate', reads: 'the rate and its time',
        recorded: { ...unit('price.service', 'reads the rate and its time from the answer of ordpool.space'), source: 'ordpoolPricesFixture of ordpool-sdk/e2e, from api.ordpool.space', date: '2026-11-29' },
      },
      { when: 'the backend does not answer', reads: 'no rate', failure: unit('price.service', 'reads a failed request as no rate') },
    ],
  },
  {
    file: 'src/app/shared/utils/cube-srcdoc.ts', by: 'fetchCubeSrcdoc', server: 'ord', method: 'GET', path: '/content/*',
    neverMalformed: 'the id comes from the cubes index or from the reveal this page has just sent',
    answers: [
      { when: 'the cube is inscribed', reads: 'its HTML, shown as srcdoc', test: UNISAT_MINT },
      {
        when: 'ord does not have the cube (404); another error or no answer goes the same way', reads: 'throws; the frame stays the dark stage and asks again',
        test: e2e('site-routes', 'site-routes: a cube the index names and ord does not have keeps the dark stage while the page asks again'),
      },
    ],
  },
  {
    file: 'src/app/services/cubes-data/cubes-data.service.ts', by: 'CubesDataService.getAllCubes', server: 'cubes-index', method: 'GET', path: '/cubes.json',
    neverMalformed: 'takes no value',
    answers: [
      { when: 'the index names the cube', reads: 'its details', test: KNOWN_CUBE },
      { when: 'the index does not name the cube', reads: 'an error the page says, with a way to retry', test: e2e('site-routes', 'site-routes: a cube the index does not name says so and offers to retry') },
    ],
  },
  {
    file: 'src/app/services/cubes-data/cubes-data.service.ts', by: 'CubesDataService.getCursor', server: 'cubes-index', method: 'GET', path: '/cursor.json',
    neverMalformed: 'takes no value',
    answers: [
      { when: 'the index says how far it read', reads: 'the block the list is indexed up to', test: e2e('site-routes', 'site-routes: the start page names the block the cubes index has read up to') },
      { when: 'the cursor cannot be read', reads: 'an error; the list stands without the block', failure: unit('cubes-data/cubes-data.paging', 'lists the cubes when the cursor cannot be read') },
    ],
  },
  {
    file: 'src/app/services/cubes-data/rarity.service.ts', by: 'RarityService.getIndex', server: 'cubes-index', method: 'GET', path: '/rarity.json',
    neverMalformed: 'takes no value',
    answers: [
      { when: 'the index ranks the cubes', reads: 'the order of the list', test: CUBE_LIST },
      { when: 'the rarity index cannot be read', reads: 'the list without ranks, and it says so', failure: unit('cubes-data/cubes-data.paging', 'says so when the rarity index could not be fetched') },
    ],
  },
  {
    file: 'src/app/services/cubes-data/archive-data.service.ts', by: 'ArchiveDataService.getCollections', server: 'magic-eden-archive', method: 'GET', path: '/index.csv',
    neverMalformed: 'takes no value',
    answers: [
      { when: 'the archive lists its collections', reads: 'symbol, name and volume, quoted names included', recorded: { ...unit(ARCHIVE, 'reads the collections from the index, a quoted name included'), ...ARCHIVE_SOURCE } },
      { when: 'the index cannot be read', reads: 'throws, and the next call asks again', failure: unit(ARCHIVE, 'throws when the index cannot be read, and asks again on the next call') },
    ],
  },
  {
    file: 'src/app/services/cubes-data/archive-data.service.ts', by: 'ArchiveDataService.getInscriptions', server: 'magic-eden-archive', method: 'GET', path: '/inscriptions/*.csv.gz',
    neverMalformed: 'the symbol is percent-encoded, so any text is a file name the archive may not have',
    answers: [
      { when: 'the archive has the collection', reads: 'the ids and content types', recorded: { ...unit(ARCHIVE, 'unpacks the inscriptions of a collection'), ...ARCHIVE_SOURCE } },
      { when: 'the archive has no such collection (404)', reads: 'throws', recorded: { ...unit(ARCHIVE, 'throws for a collection the archive does not have'), ...ARCHIVE_SOURCE } },
    ],
  },
];
