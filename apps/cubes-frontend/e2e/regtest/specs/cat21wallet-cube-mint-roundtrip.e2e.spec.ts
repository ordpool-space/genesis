/**
 * @test-kind e2e
 * Real:   cubes app on the Angular dev server (ng serve -c regtest), regtest stack (bitcoind
 *         30, ordpool-electrs, cat21-ord, stock ord, ordpool-backend), cat21-wallet (.crx
 *         built from source)
 * Faked:  /api/v1/fees/precise -> preciseFeesFixture (ordpool-sdk, captured), tiers
 *         overridden to 5 / 3 / 1 sat/vB; the wallet's vendor backends -> installLeatherOfflineRoutes
 *         (ordpool-sdk); its ord.cat21.space reads -> forwarded to the regtest cat21-ord by
 *         installCat21WalletOrdRoutes (ordpool-sdk); its api.ordpool.space reads (addresses,
 *         transactions, the broadcast) -> answered from the regtest electrs by
 *         installCat21WalletApiRoutes (ordpool-sdk), the rest aborted
 * Proves: clicking through the mint form with cat21-wallet signing confirms a commit and
 *         reveal whose ord-indexed body equals getCubeHtml() for the typed sides (the app's
 *         own generator, so this half shares code), parses back to the typed side ids, and
 *         pays the tip exactly once; any console.error or uncaught exception on an app page
 *         fails it
 */
/* eslint-disable no-console */
import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

import {
  CUBES_URL,
  expectMintSuccess,
  expectTipPaid,
  readWalletPopoverAddress,
  fillCubeSides,
  expectedRegtestCubeHtml,
  parseRegtestCube,
  openDetails,
  openMintCheckout,
  RENDERABLE_SIDE_IDS,
  signPopupOrMintError,
} from '../regtest-helpers';
import {
  approvalGate,
  approveCat21WalletConnectPopup,
  approveCat21WalletSignPopup,
  clickUntilEffect,
  closeCat21WalletPage,
  closeLeftoverExtensionPages,
  onboardCat21Wallet,
  raceApprovalPopup,
  waitForElectrsSync,
  fundCommonSats,
  waitForTxConfirmed,
  rpc,
  mineBlocks,
  waitForOrdStockSync,
  getStockOrdContent,
  installContextErrorGuard,
  launchWalletContext,
  installLeatherOfflineRoutes,
  installCat21WalletOrdRoutes,
  installCat21WalletApiRoutes,
} from 'ordpool-sdk/e2e';
import { preciseFeesFixture } from 'ordpool-sdk/testing';

/**
 * Full user-flow proof for the CAT-21 wallet: cubes.haushoppe.art
 * end-to-end on regtest. Same shape as the Xverse spec, ported for
 * cat21-wallet's Leather-derived onboard + sign flow. Every
 * wallet-specific trick lifted verbatim from cat21-indexer's proven
 * `cat21wallet-mint-regtest.spec.ts`:
 *
 *   - Onboard from BIP-39 mnemonic (no cloned seed user-data-dir like
 *     Xverse): sign-in-link → 12 word inputs → password → dashboard.
 *   - CAT-21 wallet's SDK connector maps `Network.Regtest → 'regtest'`
 *     (the standard Bitcoin term: cat21-wallet also accepts Leather's
 *     legacy `'devnet'` alias for back-compat, but the SDK sends
 *     `'regtest'` per `toLeatherNetworkString` in `src/network.ts`),
 *     so `getAddresses` returns `bcrt1q…` / `bcrt1p…` directly. No
 *     regtest-derivation shim needed on the cubes side (Leather /
 *     other wallets are blocked on this until their connectors
 *     grow the same mapping: see WALLET-COMPATIBILITY.md).
 *   - Approval popups go through the SDK's `approveCat21WalletConnectPopup`
 *     and `approveCat21WalletSignPopup`. cat21-wallet closes each popup
 *     itself once it accepts the click (the connect after a short animation
 *     that dispatches the addresses, which a manual close would cut), so the
 *     close IS the success signal and both helpers require it.
 *
 * If the mint-success assertion + on-chain byte-for-byte HTML check
 * both pass at the end, we've proved: user clicked → cat21-wallet
 * signed → chain accepted → ord indexed → the bytes on-chain are
 * exactly the cube the preview iframe rendered.
 */

const EXT_PATH = path.resolve(__dirname, '../extensions/cat21wallet');
const RESULTS_DIR = path.resolve(__dirname, '../../../test-results-regtest');

/** Same 0.002 BTC budget as the Xverse spec: comfortably covers
 *  commit + reveal fees + postage + tip at 5 sat/vB. */
const FUND_AMOUNT_BTC = 0.002;

/** Six valid-format inscription IDs; the ord cube-parser doesn't
 *  dereference `/content/<id>` while walking, so unresolvable IDs
 *  are fine as long as they pass `isValidInscriptionId`. */
const CUBE_SIDE_IDS = RENDERABLE_SIDE_IDS;

let context: BrowserContext;
let extensionId: string;

async function shot(p: Page, name: string): Promise<void> {
  await p.screenshot({
    path: path.resolve(RESULTS_DIR, `cat21wallet-cube-mint-${name}.png`),
    fullPage: true,
  }).catch(() => undefined);
}

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(EXT_PATH, 'manifest.json'))) {
    throw new Error(
      `CAT-21 wallet extension not unpacked at ${EXT_PATH}. ` +
      `Run: bash e2e/regtest/playwright-bootstrap.sh cat21wallet`,
    );
  }

  // Sanity-check bitcoind reachable + coinbase-mature tip.
  const tip = Number(rpc('getblockcount').trim());
  if (tip < 101) {
    throw new Error(
      `regtest tip is ${tip} (<101). ` +
      `Run: bash e2e/regtest/regtest-bootstrap.sh`,
    );
  }

  // Fresh per-run user-data-dir (no seed; the mnemonic onboarding
  // in beforeAll does the work). Strip singleton locks in case a
  // previous suite left a partial dir behind.
  const workingDir = path.resolve(RESULTS_DIR, `cat21wallet-user-data-dir-${process.pid}-${Date.now()}`);
  fs.mkdirSync(workingDir, { recursive: true });

  context = await launchWalletContext({
    wallet: 'cat21wallet',
    extensionPath: EXT_PATH,
    userDataDir: workingDir,
  });
  // The wallet's vendor backends (it is a Leather fork) are answered locally or
  // aborted, its cat21-ord reads go to the regtest cat21-ord, and its reads of
  // api.ordpool.space go to the regtest electrs. No fees stub server runs here
  // (the app page's fees are routed below), so the wallet's own fee and price
  // reads are aborted.
  await installLeatherOfflineRoutes(context);
  await installCat21WalletOrdRoutes(context);
  await installCat21WalletApiRoutes(context);
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  extensionId = worker.url().split('/')[2];

  // Onboard once for the whole suite (only one test today; sets the
  // shape for future tests to inherit the connected wallet).
  const primer = await context.newPage();
  await onboardCat21Wallet(primer, extensionId);
  await shot(primer, '00-onboarded');
  // Navigate away before closing, so the page's pending cat21-ord reads are
  // cancelled instead of continuing to the network once it is gone.
  await closeCat21WalletPage(primer);
});

test.afterAll(async () => {
  await context?.close();
});

test('mint a cube via CAT-21 wallet: fill form → sign in wallet → broadcast → ord indexes the HTML byte-for-byte', async () => {
  // Fails the test on any console.error or uncaught exception from an app page
  // this context opens from here on; wallet extension pages are skipped by design.
  const errorGuard = installContextErrorGuard(context);
  const cubes = await context.newPage();

  // Stub /api/v1/fees/precise: regtest has no ordpool-backend,
  // so this endpoint would 404 without the stub. Deterministic
  // fixed values for the fee-tier button assertions.
  await cubes.route('**/api/v1/fees/precise', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
      // Canonical shape captured from api.ordpool.space, so a contract change
        // reds here instead of passing against a body we invented. The spread is
        // passed explicitly because the captured sample came from a quiet mempool
        // where every tier reads 1-2 sat/vB and cannot separate fastest from hour.
        body: JSON.stringify(preciseFeesFixture({ fastestFee: 5, halfHourFee: 3, hourFee: 1 })),
    });
  });

  await cubes.goto(CUBES_URL, { waitUntil: 'domcontentloaded' });
  await expect(cubes.locator('[data-testid="page-title"]')).toBeVisible();

  // Fill six sides via the Customize details.
  await openDetails(cubes, 'configurator-advanced');
  await fillCubeSides(cubes, CUBE_SIDE_IDS);
  await shot(cubes, '02a-form-filled');

  // Click mint-cta: triggers the top-right wallet-connect widget when
  // no wallet is connected yet.
  await expect(cubes.locator('[data-testid="mint-cta"]')).toBeEnabled();
  // `mint-cta` re-renders from funding state that settles after first paint,
  // so the click can be swallowed: measured on the alby lane in 3 of 6 runs.
  await clickUntilEffect(
    cubes.locator('[data-testid="mint-cta"]'),
    cubes.locator('[data-testid="wallet-picker-detected"]'),
    { label: 'mint-cta -> wallet-picker-detected' },
  );

  // Wallet picker opens.
  const connectLink = cubes.locator('[data-testid="wallet-connect-cat21wallet"]');
  await expect(connectLink).toBeVisible();
  await shot(cubes, '02b-wallet-picker-open');

  // Snapshot pages BEFORE the connect click so the popup search
  // doesn't false-positive on an already-open extension page.
  const knownPagesBeforeConnect = new Set(context.pages());
  await connectLink.click();

  await approveCat21WalletConnectPopup(context, knownPagesBeforeConnect);
  await cubes.bringToFront();

  await expect(cubes.locator('[data-testid="wallet-connected"]')).toBeVisible();

  // Extract the regtest payment address from the header popover: the
  // full-address element, not the shortened wallet-connected label.
  const paymentAddr = await readWalletPopoverAddress(cubes, 'wallet-popover-payment-address');
  expect(paymentAddr).toMatch(/^bcrt1q/);
  console.log(`[cat21wallet-mint] payment address: ${paymentAddr}`);
  // Close the popover.
  await cubes.locator('[data-testid="wallet-connected-btn"]').click();

  // Fund + mine + electrs-sync.
  await fundCommonSats(paymentAddr, FUND_AMOUNT_BTC);

  // Reload so the orchestrator's utxos$ chain re-fires against the
  // now-funded address (same reason as Xverse spec).
  const knownPagesBeforeReconnect = new Set(context.pages());
  await cubes.reload({ waitUntil: 'domcontentloaded' });

  // On reload the wallet may re-prompt for connection approval, or reconnect
  // silently. Post-reload the mint drawer is closed, so [data-testid="wallet-connected"]
  // (which lives INSIDE the drawer's connected-wallet block) isn't rendered
  // yet; the always-visible header button is the reconnected state, and it
  // exists only once the reconnect resolved: the state that means no popup
  // is coming. A popup that won the race is not in knownPagesBeforeReconnect,
  // so the SDK helper finds it again.
  const reconnect = await raceApprovalPopup({
    context,
    knownPages: knownPagesBeforeReconnect,
    isApproval: approvalGate({
      url: /^chrome-extension:\/\//,
      control: (p) => p.getByTestId('get-addresses-approve-button'),
    }),
    noPopupState: cubes.locator('[data-testid="wallet-connected-btn"]'),
  });
  if (reconnect.outcome === 'popup') await approveCat21WalletConnectPopup(context, knownPagesBeforeReconnect);
  await cubes.bringToFront();
  await expect(cubes.locator('[data-testid="wallet-connected-btn"]')).toBeVisible();

  // Re-fill the six sides: form state doesn't survive reload.
  await openDetails(cubes, 'configurator-advanced');
  await fillCubeSides(cubes, CUBE_SIDE_IDS);
  await openMintCheckout(cubes);
  await expect(cubes.locator('[data-testid="cube-fee-rate"]')).toBeVisible();
  await cubes.locator('[data-testid="cube-fee-rate"]').fill('5');
  await shot(cubes, '04-drawer-open');

  // Compute the exact HTML the preview will produce so the on-chain
  // check is byte-for-byte.
  const expectedCubeHtml = expectedRegtestCubeHtml({
    inscriptionIds: {
      inscriptionId1: CUBE_SIDE_IDS[0],
      inscriptionId2: CUBE_SIDE_IDS[1],
      inscriptionId3: CUBE_SIDE_IDS[2],
      inscriptionId4: CUBE_SIDE_IDS[3],
      inscriptionId5: CUBE_SIDE_IDS[4],
      inscriptionId6: CUBE_SIDE_IDS[5],
    },
    title: '',
    rotationSpeedX: '',
    rotationSpeedY: '',
    colorPane: '',
    bgColor1: '',
    bgColor2: '',
  });
  expect(expectedCubeHtml).toContain('cubes.haushoppe.art');

  // Wait for mint-btn to unlock (canMint = true after simulations$).
  const mintBtn = cubes.locator('[data-testid="mint-btn"]');
  await expect(mintBtn).toBeEnabled();

  await closeLeftoverExtensionPages(context, [cubes]);
  const knownPagesBeforeSign = new Set(context.pages());
  await mintBtn.click();

  // Sign popup: cat21-wallet lands on a Confirm-flavoured button. The race
  // only proves a popup opened instead of a mint error; the SDK helper then
  // finds that same popup, since it is not in knownPagesBeforeSign either.
  await signPopupOrMintError(cubes, {
    context,
    knownPages: knownPagesBeforeSign,
    isApproval: approvalGate({
      url: /^chrome-extension:\/\//,
      control: (p) => p.getByRole('button', { name: /^(confirm|sign|approve)$/i }).first(),
    }),
  });
  await approveCat21WalletSignPopup({
    context,
    knownPages: knownPagesBeforeSign,
    screenshot: (p) => shot(p, '05a-sign-popup'),
  });
  console.log('[cat21wallet-mint] sign approved; waiting for mint-success');

  await expectMintSuccess(cubes);
  await shot(cubes, '06-success');

  const commitTxId = (await cubes.locator('[data-testid="mint-commit-txid"]').textContent())?.trim() ?? '';
  const revealTxId = (await cubes.locator('[data-testid="mint-reveal-txid"]').getAttribute('aria-label'))?.trim() ?? '';
  expect(commitTxId).toMatch(/^[0-9a-f]{64}$/);
  expect(revealTxId).toMatch(/^[0-9a-f]{64}$/);
  console.log(`[cat21wallet-mint] commit=${commitTxId.slice(0, 12)}… reveal=${revealTxId.slice(0, 12)}…`);

  // Mine + wait for both txs to confirm.
  await waitForElectrsSync(mineBlocks(1));
  const commitTx = await waitForTxConfirmed(commitTxId);
  await waitForElectrsSync(mineBlocks(1));
  const revealTx = await waitForTxConfirmed(revealTxId);
  expectTipPaid(commitTx, revealTx);
  expect(revealTx.status.block_hash).toBeTruthy();

  // Wait for ord-stock to catch up and verify byte-equal HTML.
  await waitForOrdStockSync(Number(rpc('getblockcount').trim()));
  const inscriptionId = `${revealTxId}i0`;
  const { bytes: onChainBytes, contentType } = await getStockOrdContent(inscriptionId);
  expect(contentType).toBe('text/html;charset=utf-8');

  const onChainHtml = new TextDecoder().decode(onChainBytes);
  expect(onChainHtml).toBe(expectedCubeHtml);

  // Parser round-trip: extract the six side IDs from the on-chain
  // bytes and confirm they match what the form was filled with.
  const parsed = parseRegtestCube(onChainHtml);
  expect(parsed).toBeTruthy();
  const parsedSides = parsed!
    .filter((t) => /^Side \d$/.test(t.trait_type))
    .sort((a, b) => a.trait_type.localeCompare(b.trait_type))
    .map((t) => t.value);
  expect(parsedSides).toEqual(CUBE_SIDE_IDS);

  // Fail if any browser error surfaced on an app page.
  errorGuard.assertClean();
});
