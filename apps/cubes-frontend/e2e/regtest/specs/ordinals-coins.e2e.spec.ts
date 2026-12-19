/**
 * @test-kind e2e
 * Real:   cubes app on the Angular dev server (ng serve -c regtest), regtest stack (bitcoind
 *         30, ordpool-electrs, cat21-ord, stock ord, ordpool-backend), Xverse 2.3.2 (.crx)
 * Faked:  /api/v1/fees/precise -> preciseFeesFixture (ordpool-sdk, captured), tiers
 *         overridden to 5 / 3 / 1 sat/vB; Xverse's vendor backends -> installXverseOfflineRoutes
 *         (ordpool-sdk)
 * Proves: on a wallet with a separate payment address, a coin carrying a cat and a coin
 *         carrying an inscription on the ORDINALS address are never offered in the coin list
 *         and never spent: the list shows the clean payment coin and neither asset coin, the
 *         mint clicked through to the broadcast spends neither, and afterwards electrs still
 *         lists both as unspent, stock ord still reports the inscription on its coin and
 *         cat21-ord still reports the cat on its coin; any console.error or uncaught exception
 *         on an app page fails it
 *
 * Matrix row 12 (asset safety): on this wallet layout the funding cases of rows 8 to 11 are
 * not reachable, because coins of the ordinals address never become funding candidates.
 * Mutation that turns it red at the coin list: hand the orchestrator's getUtxos the ordinals
 * address's coins as well (start.component.ts, the `getUtxos` port).
 */
import { test, expect, BrowserContext, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

// SEED_USER_DATA_DIR is imported, never re-derived: global-setup owns where
// the seed lives.
import { SEED_USER_DATA_DIR } from '../global-setup';
import {
  CUBES_URL,
  expectMintSuccess,
  expectTipPaid,
  fillCubeSides,
  openDetails,
  openMintCheckout,
  readWalletPopoverAddress,
  RENDERABLE_SIDE_IDS,
  signPopupOrMintError,
  stateShots,
} from '../regtest-helpers';
import {
  approvalGate,
  clickApprovalAndRequireClose,
  clickUntilEffect,
  closeLeftoverExtensionPages,
  approveXverseConnect,
  approveXverseSignPopup,
  installXverseOfflineRoutes,
  unlockXverse,
  raceApprovalPopup,
  waitForElectrsSync,
  fundCommonSats,
  waitForTxConfirmed,
  rpc,
  mineBlocks,
  waitForOrdStockSync,
  getStockOrdContent,
  getStockOrdOutputInscriptions,
  getCat21OrdOutputCats,
  cat21OrdKeyOfMint,
  getUtxos,
  seedDirtyCoin,
  installContextErrorGuard,
  launchWalletContext,
} from 'ordpool-sdk/e2e';
import { preciseFeesFixture } from 'ordpool-sdk/testing';

const EXT_PATH = path.resolve(__dirname, '../extensions/xverse');
const RESULTS_DIR = path.resolve(__dirname, '../../../test-results-regtest');

/** The clean payment coin, the same budget as the Xverse roundtrip. */
const FUND_AMOUNT_BTC = 0.002;

/**
 * Both asset coins are smaller than the clean coin and still cover the mint,
 * so best-fit selection (smallest covering coin) would reach for them first
 * if they were ever candidates. A coin too large to be picked proves nothing.
 */
const CAT_COIN_SATS = 60_000;
const INSCRIPTION_COIN_SATS = 70_000;

let context: BrowserContext;
let extensionId: string;

async function shot(p: Page, name: string): Promise<void> {
  await p.screenshot({
    path: path.resolve(RESULTS_DIR, `ordinals-coins-${name}.png`),
    fullPage: true,
  }).catch(() => undefined);
}

/** Xverse's address request: a Connect button on an extension page. */
const xverseConnectButton = (p: Page) => p.getByRole('button', { name: /^connect$/i }).first();
const xverseConnectApproval = approvalGate({ url: /^chrome-extension:\/\//, control: xverseConnectButton });

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(EXT_PATH, 'manifest.json'))) {
    throw new Error(`Xverse extension not unpacked at ${EXT_PATH}. Run: bash e2e/regtest/playwright-bootstrap.sh xverse`);
  }
  if (!fs.existsSync(path.join(SEED_USER_DATA_DIR, 'Default'))) {
    throw new Error(`Xverse seed user-data-dir missing at ${SEED_USER_DATA_DIR}. globalSetup should have created it.`);
  }
  const tip = Number(rpc('getblockcount').trim());
  if (tip < 101) {
    throw new Error(`regtest tip is ${tip} (<101). Run: bash e2e/regtest/regtest-bootstrap.sh`);
  }
  const workingDir = `${SEED_USER_DATA_DIR}.cubes-ordinals-coins-${process.pid}-${Date.now()}`;
  fs.cpSync(SEED_USER_DATA_DIR, workingDir, { recursive: true });
  for (const stale of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    fs.rmSync(path.join(workingDir, stale), { force: true });
  }
  context = await launchWalletContext({ wallet: 'xverse', extensionPath: EXT_PATH, userDataDir: workingDir });
  await installXverseOfflineRoutes(context);
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  extensionId = worker.url().split('/')[2];
});

test.afterAll(async () => {
  await context?.close();
});

test('ordinals-coins: cat and inscription coins of the ordinals address are never offered or spent', async () => {
  const primer = await unlockXverse(context, extensionId);
  await primer.close();

  const errorGuard = installContextErrorGuard(context);
  const cubes = await context.newPage();
  await cubes.route('**/api/v1/fees/precise', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
      body: JSON.stringify(preciseFeesFixture({ fastestFee: 5, halfHourFee: 3, hourFee: 1 })),
    });
  });

  await cubes.goto(CUBES_URL, { waitUntil: 'domcontentloaded' });
  await expect(cubes.locator('[data-testid="page-title"]')).toBeVisible();
  await openDetails(cubes, 'configurator-advanced');
  await fillCubeSides(cubes, RENDERABLE_SIDE_IDS);
  await expect(cubes.locator('[data-testid="mint-cta"]')).toBeEnabled();
  await clickUntilEffect(
    cubes.locator('[data-testid="mint-cta"]'),
    cubes.locator('[data-testid="wallet-picker-detected"]'),
    { label: 'mint-cta -> wallet-picker-detected' },
  );
  await approveXverseConnect(context, () => cubes.locator('[data-testid="wallet-connect-xverse"]').click());
  await cubes.bringToFront();
  await expect(cubes.locator('[data-testid="wallet-connected"]')).toBeVisible();

  const paymentAddr = await readWalletPopoverAddress(cubes, 'wallet-popover-payment-address');
  const ordinalsAddr = await readWalletPopoverAddress(cubes, 'wallet-popover-ordinals-address');
  // The premise, asserted: two addresses. Collapsed to one, this would be the
  // one-address case of rows 8 to 11 while still looking like row 12.
  expect(paymentAddr).toMatch(/^bcrt1q|^2/);
  expect(ordinalsAddr).toMatch(/^bcrt1p/);
  expect(paymentAddr).not.toBe(ordinalsAddr);
  await cubes.locator('[data-testid="wallet-connected-btn"]').click();

  // Two asset coins on the ORDINALS address, one clean coin on the payment address.
  const cat = await seedDirtyCoin({ asset: 'cat', address: ordinalsAddr, valueSats: CAT_COIN_SATS });
  const inscribed = await seedDirtyCoin({ asset: 'inscription', address: ordinalsAddr, valueSats: INSCRIPTION_COIN_SATS });
  await fundCommonSats(paymentAddr, FUND_AMOUNT_BTC);
  await waitForElectrsSync(mineBlocks(1));
  await waitForOrdStockSync(Number(rpc('getblockcount').trim()));

  // PREMISE, read from the indexers before the page is involved: the cat is a
  // cat at cat21-ord, the inscription sits on its coin at stock ord, and both
  // coins are unspent at the ordinals address.
  const catKey = cat21OrdKeyOfMint(cat.txid);
  expect(await getCat21OrdOutputCats(cat.outpoint)).toContain(catKey);
  expect(await getStockOrdOutputInscriptions(inscribed.outpoint)).toContain(inscribed.assetId);
  const ordinalsPoolBefore = (await getUtxos(ordinalsAddr)).map((u) => `${u.txid}:${u.vout}`);
  expect(ordinalsPoolBefore).toEqual(expect.arrayContaining([cat.outpoint, inscribed.outpoint]));

  await reloadAndReconnect(cubes);
  await openDetails(cubes, 'configurator-advanced');
  await fillCubeSides(cubes, RENDERABLE_SIDE_IDS);
  await openMintCheckout(cubes);
  await cubes.locator('[data-testid="cube-fee-rate"]').fill('5');
  const mintBtn = cubes.locator('[data-testid="mint-btn"]');
  await expect(mintBtn).toBeEnabled();

  // The coin list as the reader opens it: "Change" in Details.
  await openDetails(cubes, 'mint-advanced');
  await clickUntilEffect(
    cubes.locator('[data-testid="mint-change-coin"]'),
    cubes.locator('[data-testid="mint-coin-list"]'),
    { label: 'mint-change-coin -> mint-coin-list' },
  );
  const outpoints = cubes.locator('[data-testid="mint-coin-list"] [data-testid^="mint-row-outpoint-"]');
  const titles = await outpoints.evaluateAll((els) => els.map((e) => e.getAttribute('title') ?? ''));
  console.log(`[ordinals-coins] coin list: ${titles.join(', ')}`);
  // Positive control: the locator finds the payment address's coins, so a
  // count of 0 below is about the asset coins, not about a dead selector.
  const paymentPool = (await getUtxos(paymentAddr)).map((u) => `${u.txid}:${u.vout}`);
  expect(titles.length).toBeGreaterThan(0);
  for (const t of titles) expect(paymentPool, `coin list row ${t} is not a payment-address coin`).toContain(t);
  // The claim: neither asset coin is offered.
  await expect(cubes.locator(`[data-testid="mint-coin-list"] [title="${cat.outpoint}"]`)).toHaveCount(0);
  await expect(cubes.locator(`[data-testid="mint-coin-list"] [title="${inscribed.outpoint}"]`)).toHaveCount(0);
  await expect(cubes.locator('[data-testid="mint-asset-notice"]')).toHaveCount(0);
  await expect(cubes.locator('[data-testid="mint-expert-required"]')).toHaveCount(0);
  await stateShots(cubes, cubes.locator('[data-testid="mint-coin-list"]'), 'ordinals-coins-list');

  // Through to the broadcast, by click.
  await closeLeftoverExtensionPages(context, [cubes]);
  const knownPagesBeforeMint = new Set(context.pages());
  await mintBtn.click();
  const reviewTransaction = (p: Page) => p.getByText(/review transaction/i).first();
  const firstPopup = await signPopupOrMintError(cubes, {
    context,
    knownPages: knownPagesBeforeMint,
    isApproval: approvalGate({
      url: /^chrome-extension:\/\//,
      control: (p) => xverseConnectButton(p).or(reviewTransaction(p)).first(),
    }),
  });
  let knownPagesBeforeSign = knownPagesBeforeMint;
  if (await xverseConnectButton(firstPopup).isVisible()) {
    knownPagesBeforeSign = new Set(context.pages());
    await xverseConnectButton(firstPopup).click();
  }
  await approveXverseSignPopup({ context, knownPages: knownPagesBeforeSign, onScreenshot: (p) => shot(p, 'sign') });
  await expectMintSuccess(cubes);

  const commitTxId = (await cubes.locator('[data-testid="mint-commit-txid"]').textContent())?.trim() ?? '';
  const revealTxId = (await cubes.locator('[data-testid="mint-reveal-txid"]').getAttribute('aria-label'))?.trim() ?? '';
  expect(commitTxId).toMatch(/^[0-9a-f]{64}$/);
  expect(revealTxId).toMatch(/^[0-9a-f]{64}$/);

  await waitForElectrsSync(mineBlocks(1));
  const commitTx = await waitForTxConfirmed(commitTxId);
  await waitForElectrsSync(mineBlocks(1));
  const revealTx = await waitForTxConfirmed(revealTxId);
  expectTipPaid(commitTx, revealTx);
  const spent = [...commitTx.vin, ...revealTx.vin].map((i) => `${i.txid}:${i.vout}`);
  expect(spent).not.toContain(cat.outpoint);
  expect(spent).not.toContain(inscribed.outpoint);
  // The commit is funded from the payment address only.
  for (const o of commitTx.vin.map((i) => `${i.txid}:${i.vout}`)) expect(paymentPool).toContain(o);

  // Afterwards, read from the indexers: both coins unspent, both assets where they were.
  await waitForOrdStockSync(Number(rpc('getblockcount').trim()));
  const ordinalsPoolAfter = (await getUtxos(ordinalsAddr)).map((u) => `${u.txid}:${u.vout}`);
  expect(ordinalsPoolAfter).toEqual(expect.arrayContaining([cat.outpoint, inscribed.outpoint]));
  expect(await getStockOrdOutputInscriptions(inscribed.outpoint)).toContain(inscribed.assetId);
  expect(await getCat21OrdOutputCats(cat.outpoint)).toContain(catKey);
  // And the cube landed at stock ord as HTML.
  const { contentType } = await getStockOrdContent(`${revealTxId}i0`);
  expect(contentType).toBe('text/html;charset=utf-8');

  errorGuard.assertClean();
});

/**
 * Reload the app and let the wallet reconnect. Xverse may ask to approve the
 * address request again, or reconnect silently; the header's connected button
 * exists only once the reconnect resolved.
 */
async function reloadAndReconnect(cubes: Page): Promise<void> {
  const knownPagesBeforeReload = new Set(context.pages());
  await cubes.reload({ waitUntil: 'domcontentloaded' });
  const connectedBtn = cubes.locator('[data-testid="wallet-connected-btn"]');
  const reconnect = await raceApprovalPopup({
    context,
    knownPages: knownPagesBeforeReload,
    isApproval: xverseConnectApproval,
    noPopupState: connectedBtn,
  });
  if (reconnect.outcome === 'popup') {
    await clickApprovalAndRequireClose(xverseConnectButton(reconnect.page), reconnect.page, { label: 'Xverse reconnect popup' });
  }
  await cubes.bringToFront();
  await expect(connectedBtn).toBeVisible();
}
