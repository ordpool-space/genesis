/**
 * @test-kind e2e
 * Real:   cubes app on the Angular dev server (ng serve -c regtest), regtest stack (bitcoind
 *         30, ordpool-electrs, cat21-ord, stock ord, ordpool-backend), Alby 3.14.2 (.crx)
 * Faked:  /api/v1/fees/precise -> preciseFeesFixture (ordpool-sdk, captured), tiers
 *         overridden to 5 / 3 / 1 sat/vB; the seeded account's placeholder LNDHub ->
 *         aborted by installAlbyOfflineRoutes (ordpool-sdk)
 * Proves: clicking through the mint form with Alby signing confirms a commit and reveal whose
 *         ord-indexed body equals getCubeHtml() for the typed sides (the app's own generator,
 *         so this half shares code), parses back to the typed side ids, and pays the tip
 *         exactly once; any console.error or uncaught exception on an app page fails it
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
  RENDERABLE_SIDE_IDS,
} from '../regtest-helpers';
import {
  clickUntilEffect,
  installAlbyAutoApprove,
  seedAlbyAccount,
  waitForElectrsSync,
  fundCommonSats,
  waitForTxConfirmed,
  rpc,
  mineBlocks,
  waitForOrdStockSync,
  getStockOrdContent,
  installContextErrorGuard,
  launchWalletContext,
  installAlbyOfflineRoutes,
} from 'ordpool-sdk/e2e';
import { preciseFeesFixture } from 'ordpool-sdk/testing';

/**
 * Full user-flow proof for Alby: cubes.haushoppe.art end-to-end on
 * regtest, through the REAL signing path: cubes' orchestrator calls the
 * SDK's albySigner, which calls alby.enable() + alby.webbtc.signPsbt()
 * in-page; Alby opens its real ConfirmSignPsbt popup and the state-based
 * auto-approver (installAlbyAutoApprove from ordpool-sdk/e2e) clicks it
 * the way a user would. Nothing about signing is bypassed or patched.
 *
 * (The one-time SW-message account SEED stays: Alby's real onboarding
 * needs an OAuth/NWC backend CI cannot provide. Seeding is test setup,
 * not a signing path.)
 *
 * Alby specifics:
 *   - Single-address wallet (BIP-86 Taproot only via `m/86'/1'/0'/0/0`
 *     with `bitcoinNetwork:'regtest'`). Payment + ordinals slots are
 *     the same address. Cubes' self-send gate skip (from f8d80e4)
 *     applies: cubes doesn't set `ownPaymentAddress`.
 *   - On regtest Alby shows an error toast (dummy lndhub balance fetch
 *     fails) that transiently occludes popup buttons, and hydrates its
 *     React handlers after first paint. The auto-approver waits both
 *     out by STATE (trial-click actionability + retry-until-closed).
 */

const EXT_PATH = path.resolve(__dirname, '../extensions/alby');
const RESULTS_DIR = path.resolve(__dirname, '../../../test-results-regtest');

/** Pinned per SDK spec: Alby v3.14.2's m/86'/1'/0'/0/0 for the
 *  abandon×11+about seed under `bitcoinNetwork:'regtest'`. Value
 *  verified live in the SDK's alby-mint spec iter 100+. */
const EXPECTED_REGTEST_TAPROOT = 'bcrt1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqjeprhg';

const FUND_AMOUNT_BTC = 0.002;

const CUBE_SIDE_IDS = RENDERABLE_SIDE_IDS;

let context: BrowserContext;
let extensionId: string;
// Extension-origin page used ONLY for the account seed.
let seedPage: Page;

async function shot(p: Page, name: string): Promise<void> {
  await p.screenshot({
    path: path.resolve(RESULTS_DIR, `alby-cube-mint-${name}.png`),
    fullPage: true,
  }).catch(() => undefined);
}

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(EXT_PATH, 'manifest.json'))) {
    throw new Error(
      `Alby extension not unpacked at ${EXT_PATH}. ` +
      `Run: bash e2e/regtest/playwright-bootstrap.sh alby`,
    );
  }

  const tip = Number(rpc('getblockcount').trim());
  if (tip < 101) {
    throw new Error(
      `regtest tip is ${tip} (<101). ` +
      `Run: bash e2e/regtest/regtest-bootstrap.sh`,
    );
  }

  const workingDir = path.resolve(RESULTS_DIR, `alby-user-data-dir-${process.pid}-${Date.now()}`);
  fs.mkdirSync(workingDir, { recursive: true });

  context = await launchWalletContext({
    wallet: 'alby',
    extensionPath: EXT_PATH,
    userDataDir: workingDir,
  });
  // The seeded account's placeholder LNDHub is aborted, never looked up.
  await installAlbyOfflineRoutes(context);
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  extensionId = worker.url().split('/')[2];

  // seedPage: extension-origin page kept alive for SW-message fires.
  // Block window.close + beforeunload so Alby's React onboarding wizard
  // can't self-navigate away between seedAlbyAccount and later
  // sign calls (SDK iter 95 finding).
  seedPage = await context.newPage();
  await seedPage.addInitScript(() => {
    try {
      Object.defineProperty(window, 'close', { value: () => undefined, writable: false, configurable: false });
    } catch { /* ignore */ }
    try {
      const stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };
      window.addEventListener('beforeunload', stop as unknown as EventListener, true);
    } catch { /* ignore */ }
  });
  await seedPage.goto(`chrome-extension://${extensionId}/options.html`, { waitUntil: 'domcontentloaded' });
  // seedAlbyAccount talks to the extension over `chrome.runtime.sendMessage`,
  // so wait for that to exist rather than for a duration.
  await seedPage.waitForFunction(
    () => typeof (globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } })
      .chrome?.runtime?.sendMessage === 'function',
    undefined,
    { polling: 100 },
  );

  await seedAlbyAccount(seedPage);
  await shot(seedPage, '00-after-seed');
  // Seeding done: signing goes through the in-page provider + real popup.
  await seedPage.close();
});

test.afterAll(async () => {
  await context?.close();
});

test('mint a cube via Alby: fill form → sign in the REAL Alby popup → broadcast → ord indexes the HTML byte-for-byte', async () => {
  // Fails the test on any console.error or uncaught exception from an app page
  // this context opens from here on; wallet extension pages are skipped by design.
  const errorGuard = installContextErrorGuard(context);
  const cubes = await context.newPage();

  // Auto-approve every Alby popup (enable permission + the REAL
  // ConfirmSignPsbt at mint time) with the shared state-based handler.
  installAlbyAutoApprove(context);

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

  await openDetails(cubes, 'configurator-advanced');
  await fillCubeSides(cubes, CUBE_SIDE_IDS);
  await shot(cubes, '02a-form-filled');

  // Pre-connect: this click opens the WALLET PICKER, not the checkout drawer,
  // so it must not wait for a drawer that cannot appear yet.
  await expect(cubes.locator('[data-testid="mint-cta"]')).toBeEnabled();

  // HYPOTHESIS UNDER TEST: this click is being swallowed. `mint-cta` is bound
  // to funding state that settles after first paint, so it can re-render
  // between the locator resolving and the event landing; nothing fails at the
  // click and the picker simply never appears. `clicks` is logged so the
  // result is readable either way: >1 means the click really was swallowed,
  // ===1 means it was not and this helper is not what fixed the lane.
  const ctaClick = await clickUntilEffect(
    cubes.locator('[data-testid="mint-cta"]'),
    cubes.locator('[data-testid="wallet-picker-detected"]'),
    { label: 'mint-cta -> wallet picker' },
  );
  console.log(`[alby-mint] mint-cta took ${ctaClick.clicks} click(s) to open the picker`);

  const connectLink = cubes.locator('[data-testid="wallet-connect-alby"]');
  await expect(connectLink).toBeVisible();
  await shot(cubes, '02b-wallet-picker-open');
  await connectLink.click();
  // alby.enable() + webbtc.getAddress() may open a permission popup.
  // Auto-clicker (installed above) handles it.

  await expect(cubes.locator('[data-testid="wallet-connected"]')).toBeVisible();

  const paymentAddr = await readWalletPopoverAddress(cubes, 'wallet-popover-payment-address');
  // Alby is Taproot-only on regtest: bcrt1p prefix, and specifically
  // the pinned BIP-86 derivation of the test seed.
  expect(paymentAddr).toBe(EXPECTED_REGTEST_TAPROOT);
  console.log(`[alby-mint] payment address: ${paymentAddr}`);
  await cubes.locator('[data-testid="wallet-connected-btn"]').click();

  await fundCommonSats(paymentAddr, FUND_AMOUNT_BTC);

  await cubes.reload({ waitUntil: 'domcontentloaded' });

  await cubes.bringToFront();
  await expect(cubes.locator('[data-testid="wallet-connected-btn"]')).toBeVisible();

  await openDetails(cubes, 'configurator-advanced');
  await fillCubeSides(cubes, CUBE_SIDE_IDS);
  await expect(cubes.locator('[data-testid="mint-cta"]')).toBeEnabled();
  // Same control, same swallow: measured at 2 clicks on the pre-connect one,
  // and this post-connect click failed at `mint-checkout` in the same run that
  // proved it. Both clicks on `mint-cta` go through the guard.
  const drawerClick = await clickUntilEffect(
    cubes.locator('[data-testid="mint-cta"]'),
    cubes.locator('[data-testid="mint-checkout"]'),
    { label: 'mint-cta -> checkout drawer' },
  );
  console.log(`[alby-mint] mint-cta took ${drawerClick.clicks} click(s) to open the drawer`);
  await expect(cubes.locator('[data-testid="cube-fee-rate"]')).toBeVisible();
  await cubes.locator('[data-testid="cube-fee-rate"]').fill('5');
  await shot(cubes, '04-drawer-open');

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

  const mintBtn = cubes.locator('[data-testid="mint-btn"]');
  await expect(mintBtn).toBeEnabled();
  await mintBtn.click();
  // Sign step: cubes' orchestrator calls the SDK Alby signer →
  // alby.webbtc.signPsbt(hex) → Alby's REAL ConfirmSignPsbt popup →
  // auto-approved state-based → wire-tx hex returned → cubes broadcasts.

  await expectMintSuccess(cubes);
  await shot(cubes, '06-success');

  const commitTxId = (await cubes.locator('[data-testid="mint-commit-txid"]').textContent())?.trim() ?? '';
  const revealTxId = (await cubes.locator('[data-testid="mint-reveal-txid"]').getAttribute('aria-label'))?.trim() ?? '';
  expect(commitTxId).toMatch(/^[0-9a-f]{64}$/);
  expect(revealTxId).toMatch(/^[0-9a-f]{64}$/);
  console.log(`[alby-mint] commit=${commitTxId.slice(0, 12)}… reveal=${revealTxId.slice(0, 12)}…`);

  await waitForElectrsSync(mineBlocks(1));
  const commitTx = await waitForTxConfirmed(commitTxId);
  await waitForElectrsSync(mineBlocks(1));
  const revealTx = await waitForTxConfirmed(revealTxId);
  expectTipPaid(commitTx, revealTx);
  expect(revealTx.status.block_hash).toBeTruthy();

  await waitForOrdStockSync(Number(rpc('getblockcount').trim()));
  const inscriptionId = `${revealTxId}i0`;
  const { bytes: onChainBytes, contentType } = await getStockOrdContent(inscriptionId);
  expect(contentType).toBe('text/html;charset=utf-8');

  const onChainHtml = new TextDecoder().decode(onChainBytes);
  expect(onChainHtml).toBe(expectedCubeHtml);

  const parsed = parseRegtestCube(onChainHtml);
  expect(parsed).toBeTruthy();
  const parsedSides = parsed!
    .filter((t) => /^Side \d$/.test(t.trait_type))
    .sort((a, b) => a.trait_type.localeCompare(b.trait_type))
    .map((t) => t.value);
  expect(parsedSides).toEqual(CUBE_SIDE_IDS);

  errorGuard.assertClean();
});
