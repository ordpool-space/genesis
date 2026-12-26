import { regtestInscriptions } from './regtest-inscriptions.generated';
import { regtestStack } from './regtest-stack.generated';

/**
 * The stack's host ports come from the slot it runs in (base + 10 N), written
 * by scripts/write-regtest-stack.mjs before every regtest serve, so slot N's
 * build addresses slot N's stack without anyone editing this file.
 */
const ordStock = `http://localhost:${regtestStack.ordStock}`;
const cat21Ord = `http://localhost:${regtestStack.ord}`;
const ordpoolBackend = `http://127.0.0.1:${regtestStack.ordpoolBackend}`;

/**
 * Regtest environment: e2e/regtest/ specs boot the frontend with this.
 * mempoolApiUrl points at the local rbitcoin container the docker-compose
 * stack brings up; the tip address is a valid bcrt1p bech32m taproot so
 * the reveal's vout[1] doesn't dust-reject on regtest and the reveal
 * builder's decode step doesn't throw.
 *
 * The tip address carries a bech32m checksum computed under the `bcrt` HRP.
 * Reusing a `tb`-computed checksum with the HRP swapped in produces an
 * address both bech32 and bech32m reject, and the rejection surfaces inside
 * InscribeMintOrchestrator.computeSimulations as every UTXO being
 * `insufficient`, which names neither the address nor the checksum.
 */
export const environment = {
  production: false,
  api: 'http://localhost:3333',
  // Chain this build talks to. Wrong here is silent: mainnet mode on a
  // regtest chain builds bc1 addresses.
  network: 'regtest' as 'mainnet' | 'regtest',
  // Same-origin so the dev-server proxy handles CORS + path rewrites:
  // `proxy.conf.regtest.mjs` maps `/api/*` to the stack's rbitcoin
  // (stripping the `/api` prefix, since rbitcoin's Esplora endpoints
  // live at the root: /address/{}/utxo, /tx, /tx/{}/hex, etc.).
  mempoolApiUrl: '',
  // The regtest stack's own ord. Everything the app asks for by inscription id
  // exists on THIS chain, inscribed from the committed fixtures by
  // e2e/regtest/inscribe-fixtures.sh, so a regtest run makes no request to
  // mainnet at all.
  sideImageProbeBase: ordStock,
  // The SDK UtxoContentScanner's funding-safety scan hits both real regtest ord
  // instances the docker stack brings up: ordApiUrl -> stock ord (--index-sats;
  // inscriptions/runes/rare-sats) and cat21OrdApiUrl -> cat21-ord
  // (--index-cat21; cats). A funding coin auto-picks only when BOTH report
  // no inscription, rune, cat, or rare sat. The specs fund via `fundCommonSats`
  // so the payment lands on common mid-block sats: a raw coinbase's block-first
  // sat reads as an "uncommon" rare sat, which would (correctly) force expert-mode.
  ordApiUrl: ordStock,
  cat21OrdApiUrl: cat21Ord,
  // Whether rare palindrome sats count as rare sats on this chain
  // (contentScanOf in app.config.ts). Set per lane through
  // CUBES_RARE_PALINDROMES when the stack file is written. The generated JSON
  // types it as a plain string; write-regtest-stack.mjs writes only 'on' or
  // 'off' and contentScanOf throws on anything else, so the narrowing here
  // states what both of them enforce.
  rarePalindromes: regtestStack.rarePalindromes as 'on' | 'off',
  haushoppeTipAddress: 'bcrt1pgnmqsy3m04999vwvczfuuualuptlcwnlqx7yrf7y2xwzyswdxpvq92zqwq',
  haushoppeTipSats: 1000,
  // Inscribed by e2e/regtest/inscribe-fixtures.sh from the committed fixtures,
  // byte-identical to their mainnet originals. The renderer id is part of the
  // minted cube body and `parseCube` reads it in the v3 slot, so a cube minted
  // here still parses as v3.
  cubeRendererInscriptionId: regtestInscriptions.cubeRenderer,
  // The banner cube's own sides are mainnet inscriptions in production and
  // cannot exist here, so the header reuses the inscribed fixtures.
  // The suggestion normally proposes six inscriptions from the Magic Eden
  // archive, which are MAINNET ids and cannot exist on this chain. Two
  // stand-in galleries over the inscribed fixtures keep the whole suggestion
  // flow exercisable here, including switching collections via /mint/:symbol,
  // which had no regtest coverage at all.
  //
  // Both hold the same six images because that is every image the fixture set
  // inscribes; they differ by name, symbol and side order, so a switch between
  // them produces a different cube and a different collection name.
  // The cubes index of THIS chain: e2e/regtest/build-cubes-index.sh runs the
  // production indexer (ordinal-cubes-index's grind and rarity) against the
  // regtest stack, and the regtest build serves its output here (angular.json).
  // It lists the cubes minted on this chain up to the last index run, so every
  // listed cube resolves from the local ord.
  cubesIndexBase: '/regtest-cubes-index',
  suggestionGalleries: [
    {
      symbol: 'regtest-digits-ascending',
      name: 'Regtest Digits Ascending',
      inscriptionIds: regtestInscriptions.fallbackSides,
    },
    {
      symbol: 'regtest-digits-descending',
      name: 'Regtest Digits Descending',
      inscriptionIds: [...regtestInscriptions.fallbackSides].reverse(),
    },
  ],
  // The archive holds mainnet ids only; the stand-in galleries above answer
  // the suggestion here, so there is no archive to read and nothing is fetched.
  archiveBase: '',
  // Same ids as production ON PURPOSE. The banner never fetches them: they are
  // substitution keys that `withSelfHostedBannerAssets` swaps for
  // /assets/banner/side-N.webp, so the header renders the same artwork on
  // every chain and needs nothing inscribed. Pointing this at regtest
  // fixtures showed the digit faces locally while production showed the real
  // cube, which is confusing and buys nothing.
  bannerCubeSides: [
    '0a595eb00dffb649952951e76fa5cdd1032d621a91f1d75402eec692bb567da2i0',
    '31ad74da8f8162696570a538e51956d659ed8ba5af21ea6dd667eb7b54298ee5i0',
    '8f6d156fb339697f67adcfd54ae300a7b9f8a7f1f36c9cc6f79960508a9da881i0',
    '30078f5394421c1593be2c06c7ca890c53ccc017550dc019e0c8a37a5f563cbei0',
    '9a397c46bd6a547f697e186fa803bb71f2d7c58b62b733f7b1411ebf9fc88efdi0',
    'b53e29d74eb41d7720760cb9c1b93eb9be0eaadbcf086aea0172672f6cce82aei0',
  ],
  previewFallbackSides: regtestInscriptions.fallbackSides,
  ordinalsExplorerIframe: `${ordStock}/preview/`,
  // Witness-capable preview = the real ordpool-backend in the regtest stack
  // (docker-compose.regtest.yml, `ordpool-backend` profile). It
  // renders a cube from the mempool witness before any block is mined, the
  // same path prod's api.ordpool.space/preview uses. stock-ord (above)
  // only serves confirmed inscriptions, so the mempool preview needs this.
  ownPreviewIframe: `${ordpoolBackend}/preview/`,
  ordinalsExplorerDetails: `${ordStock}/inscription/`,
  satflowMarketplace: 'https://www.satflow.com/ordinal/',
  ordNetMarketplace: 'https://ord.net/inscription/'
};
