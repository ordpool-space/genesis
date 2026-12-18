/**
 * @test-kind e2e
 * Real:   cubes app on the Angular dev server (ng serve -c regtest) built with the rare palindrome
 *         check ON (CUBES_RARE_PALINDROMES=on, the funding-palindrome lane), regtest stack
 *         (bitcoind 30, ordpool-electrs, cat21-ord, stock ord, ordpool-backend); no wallet
 *         extension, a per-run watch-only xpub account
 * Faked:  nothing
 * Proves: a one-address wallet whose only coin holds a rare palindrome sat keeps Mint disabled,
 *         and the warning above it and the coin list both name that sat as a rare sat, linked to
 *         its sat page. The sat comes from the SDK's e2e seed (seedPalindromeCoin), which finds
 *         it on the coin from the palindrome definition (isFewDigitPalindrome), not through
 *         the content scan this spec checks.
 */
import { test, expect, Browser, Page } from '@playwright/test';
import { randomBytes } from '@noble/hashes/utils';

import {
  connectWatchOnly,
  CUBES_URL,
  fillCubeSides,
  openDetails,
  openMintCheckout,
  RENDERABLE_SIDE_IDS,
  stateShots,
} from '../regtest-helpers';
import {
  makeWatchOnlyTestAccount,
  mineBlocks,
  seedPalindromeCoin,
  rpc,
  waitForElectrsSync,
  installContextErrorGuard,
  launchOfflineBrowser,
} from 'ordpool-sdk/e2e';

/** Covers the mint many times over, so nothing here turns on size. */
const COIN_SATS = 300_000;

let browser: Browser;

test.beforeAll(async () => {
  const tip = Number(rpc('getblockcount').trim());
  if (tip < 101) {
    throw new Error(`regtest tip is ${tip} (<101). Run: bash e2e/regtest/regtest-bootstrap.sh`);
  }
  browser = await launchOfflineBrowser({ name: 'funding-palindrome' });
});

test.afterAll(async () => {
  await browser?.close();
});

test('funding-palindrome: a coin holding a rare palindrome sat is named, linked, above a disabled Mint', async () => {
  const account = makeWatchOnlyTestAccount({ seed: randomBytes(32) });
  const address = account.addressAt(0);
  const coin = await seedPalindromeCoin({ address, valueSats: COIN_SATS });
  await waitForElectrsSync(mineBlocks(1));

  const context = await browser.newContext();
  // Fails the test on any console.error or uncaught exception from a page of this context.
  const errorGuard = installContextErrorGuard(context);
  const page: Page = await context.newPage();

  await page.goto(CUBES_URL, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();
  await connectWatchOnly(page, account.accountExtendedPublicKey);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();
  await openDetails(page, 'configurator-advanced');
  await fillCubeSides(page, RENDERABLE_SIDE_IDS);
  await openMintCheckout(page);

  // One address for everything and a coin that is not clean: blocked, with the
  // warning naming what is on it.
  const warning = page.locator('[data-testid="mint-expert-required"]');
  await expect(warning).toBeVisible();
  await expect(warning).toHaveAttribute('data-cause', 'named-assets');
  const mint = page.locator('[data-testid="mint-btn"]');
  await expect(mint).toBeDisabled();
  expect(
    await warning.evaluate((w, b) => (w.compareDocumentPosition(b as Node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, await mint.elementHandle()),
    'the warning stands before the Mint button',
  ).toBe(true);

  // The sat this spec found on the coin, named as a rare palindrome sat and
  // linked to its sat page, in the warning and in the coin list.
  const satLine = (root: typeof warning) => root.locator(`a[href$="/sat/${coin.sat}"]`).filter({ hasText: /^Rare sat: .*palindrome/ });
  await expect(satLine(warning).first()).toContainText(String(coin.sat));
  const list = page.locator('[data-testid="mint-expert-details"]');
  await expect(list).toBeVisible();
  await expect(satLine(list).first()).toContainText(String(coin.sat));

  await stateShots(page, warning, 'funding-palindrome-warning');
  errorGuard.assertClean();
  await context.close();
});
