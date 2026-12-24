/**
 * @test-kind e2e
 * Real:   cubes app on the Angular dev server (ng serve -c regtest), regtest stack (bitcoind
 *         30, ordpool-electrs, cat21-ord, stock ord, ordpool-backend); no wallet extension, a
 *         per-run watch-only xpub account
 * Faked:  nothing
 * Proves: a coin just above the measured funding requirement is reported as over-paying, by
 *         what it pays beyond the rate (its leftover plus the fee of the change output it
 *         lacks), on its card and in the ledger row once picked
 */
import { test, expect, Browser, Page } from '@playwright/test';
import { randomBytes } from '@noble/hashes/utils';

import {
  changeDustFloor,
  formatFiatAmount,
  formatSatAmount,
  satsWithFiat,
  LEDGER_LABELS,
  getDummyKeypair,
  Network,
  prepareInscribeFundingInput,
  simulateInscribeFees,
  toScureNetwork,
} from 'ordpool-sdk';
import {
  makeWatchOnlyTestAccount,
  seedDirtyCoin,
  fundCommonSats,
  mineBlocks,
  rpc,
  waitForElectrsSync,
  waitForUtxoAt,
  installContextErrorGuard,
  launchOfflineBrowser,
  ordpoolPricesFixture,
} from 'ordpool-sdk/e2e';
import {
  connectWatchOnly,
  CUBES_URL,
  fillCubeSides,
  expectedRegtestCubeHtml,
  openDetails,
  openMintCheckout,
  RENDERABLE_SIDE_IDS,
  stateShots,
} from '../regtest-helpers';
import { ledgerFitReading, ledgerSizeViolations, ledgerSum, leftoverSubLineViolations } from '../form-alignment';

/**
 * The THIRD funding state: a coin that can fund AND over-pays.
 *
 * Between "this coin works" and "this coin cannot pay" sits the dust-cliff
 * band. A coin barely above the funding requirement leaves change too small to
 * be worth its own output, so the commit folds that leftover into the miner fee
 * instead. The coin is usable and the reader is worse off for using it, which
 * neither of the other two states can express.
 *
 * Only the COMMIT can do this on the inscribe path. The reveal's fee is
 * reserved inside the commit output rather than funded by a coin whose change
 * could fall below dust, so there is exactly one fold to report and calling it
 * the commit's is the honest label.
 *
 * Sized from the MEASURED requirement plus half the change dust floor, so the
 * leftover lands under that floor by construction rather than by a number
 * someone guessed once and never re-checked.
 */

const CUBE_SIDE_IDS = RENDERABLE_SIDE_IDS;
const APP_FEE_RATE = 10;
const TIP_ADDRESS = 'bcrt1pgnmqsy3m04999vwvczfuuualuptlcwnlqx7yrf7y2xwzyswdxpvq92zqwq';
const TIP_SATS = 1000;
const ROOMY_SATS = 2_000_000;
const ROOMY_BTC = 0.02;

let browser: Browser;

test.beforeAll(async () => {
  const tip = Number(rpc('getblockcount').trim());
  if (tip < 101) {
    throw new Error(`regtest tip is ${tip} (<101). Run: bash e2e/regtest/regtest-bootstrap.sh`);
  }
  // No wallet extension, so launchOfflineBrowser instead of launchWalletContext,
  // with the same guarantees: the dead proxy is checked first, nothing but
  // loopback and the regtest stack resolves, and with ORDPOOL_E2E_NET_LOG_DIR
  // set the net log records what the browser sent.
  browser = await launchOfflineBrowser({ name: 'funding-dust-band' });
});

test.afterAll(async () => {
  await browser?.close();
});

test('funding-dust-band: a coin just above the requirement says it over-pays, and by how much', async () => {
  const account = makeWatchOnlyTestAccount({ seed: randomBytes(32) });
  const address = account.addressAt(0);

  // A roomy coin first, so the wallet can mint at all and the band coin is a
  // CHOICE rather than the only option.
  await fundCommonSats(address, ROOMY_BTC);
  await waitForUtxoAt(address, ROOMY_SATS);

  // Measure the requirement the same way the app does, through the prepared
  // simulation path, so the band is derived rather than guessed.
  const dummy = getDummyKeypair(toScureNetwork(Network.Regtest));
  const body = new TextEncoder().encode(expectedRegtestCubeHtml({
    inscriptionIds: {
      inscriptionId1: CUBE_SIDE_IDS[0], inscriptionId2: CUBE_SIDE_IDS[1],
      inscriptionId3: CUBE_SIDE_IDS[2], inscriptionId4: CUBE_SIDE_IDS[3],
      inscriptionId5: CUBE_SIDE_IDS[4], inscriptionId6: CUBE_SIDE_IDS[5],
    },
    title: '', rotationSpeedX: '', rotationSpeedY: '',
    colorPane: '', bgColor1: '', bgColor2: '',
  } as never));
  const simulate = (valueSats: number) => simulateInscribeFees({
    feeRatePerVbyte: APP_FEE_RATE,
    body,
    contentType: 'text/html;charset=utf-8',
    fundingInput: prepareInscribeFundingInput({
      utxo: { txid: 'a'.repeat(64), vout: 0, value: valueSats, status: { confirmed: true } },
      paymentPublicKey: account.p2trAt(0).tapInternalKey,
      paymentAddress: address,
      isSimulation: true,
      network: Network.Regtest,
    } as never),
    senderChangeAddress: address,
    recipientAddress: address,
    ephemeralPubkeyXonly: dummy.xOnlyDummyPublicKey,
    network: 'regtest',
    // The tip is part of what the coin must cover, so a simulation without it
    // measures a DIFFERENT flow: 4 866 instead of 6 296, and a "band" coin
    // sized from it cannot fund the real mint at all.
    tip: { address: TIP_ADDRESS, value: TIP_SATS },
  } as never);
  const roomy = simulate(ROOMY_SATS);
  const fundingRequirementSats = roomy.fundingRequirementSats;

  const floor = changeDustFloor(address);
  const bandSats = fundingRequirementSats + Math.floor(floor / 2);
  const band = await seedDirtyCoin({ asset: 'inscription', address, valueSats: bandSats });
  expect(band.value).toBe(bandSats);
  await waitForElectrsSync(mineBlocks(1));

  const context = await browser.newContext();
  // Fails the test on any console.error or uncaught exception from a page of this context.
  const errorGuard = installContextErrorGuard(context);
  const page: Page = await context.newPage();
  // Regtest has no rate: /api/v1/prices answers with ordpool.space's own
  // captured answer (ordpool-sdk's ordpoolPricesFixture), so the leftover row
  // carries its fiat amount as it does in production. Dated now, because a
  // rate older than 3 hours counts as none.
  const usdRate = ordpoolPricesFixture().body.USD;
  await page.route('**/api/v1/prices', (route) => route.fulfill({ json: { ...ordpoolPricesFixture().body, time: Math.floor(Date.now() / 1000) } }));

  await page.goto(CUBES_URL, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();
  await connectWatchOnly(page, account.accountExtendedPublicKey);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();
  await openDetails(page, 'configurator-advanced');
  await fillCubeSides(page, CUBE_SIDE_IDS);

  await openMintCheckout(page);
  // The requirement above was measured at APP_FEE_RATE; the reader sets that
  // rate, and a rate the reader sets stands against the live default.
  await page.getByTestId('cube-fee-rate').fill(String(APP_FEE_RATE));
  await expect(page.getByTestId('cube-fee-rate')).toHaveValue(String(APP_FEE_RATE));
  await openDetails(page, 'mint-advanced');
  // The coin list opens from "Change" beside the coin under Details.
  await page.locator('[data-testid="mint-change-coin"]').click();

  // Wait for the picker to HAVE rows before reading them: querying straight
  // after opening samples an empty list and reports the badge missing, which
  // looks like the feature is absent rather than not rendered yet.
  await expect(page.locator('[data-testid^="mint-expert-row-"]').first()).toBeVisible();

  // The over-pay reads in the card's fee line, in the SDK's words.
  const overpay = page.locator('[data-testid^="mint-row-fee-"]', { hasText: 'change too small to send back' }).first();
  await expect(
    overpay,
    `a coin at ${bandSats} sat (measured requirement ${fundingRequirementSats} + half the ${floor}-sat dust floor) must land in the fold band`,
  ).toBeVisible();

  // The AMOUNT, not just the badge. What goes to the miners beyond the rate is
  // the leftover above the requirement (half the dust floor, as the coin was
  // sized) plus the fee the commit no longer pays for a change output it does
  // not have: the rate times the size a change output adds, read from the
  // simulated commits with and without one. Derived from sizes, not from the
  // SDK's own absorbedSubDustSats, so it names a real quantity.
  const bandBuild = simulate(bandSats);
  expect(bandBuild.commitChangeSats, 'the band coin emits no change').toBe(0);
  expect(roomy.commitChangeSats).toBeGreaterThan(0);
  const changeOutputVsize = roomy.commitVsize - bandBuild.commitVsize;
  expect(changeOutputVsize).toBeGreaterThan(0);
  const folded = Math.floor(floor / 2) + APP_FEE_RATE * changeOutputVsize;
  await expect(overpay).toContainText(`including\u00a0${satsWithFiat(folded, { rate: usdRate, currency: 'USD' })} of change too small to send back`);
  await stateShots(page, overpay, 'funding-dust-band');

  // Picked, the coin's fold is its own ledger row, named with the SDK's label
  // and carrying the same amount the card's fee line names.
  await page.locator('[data-testid^="mint-expert-row-"]', { has: page.locator('[data-testid^="mint-row-fee-"]', { hasText: 'change too small to send back' }) })
    .first().locator('input[type="radio"]').check();
  await expect(page.getByTestId('mint-dust-fold-label')).toHaveText(LEDGER_LABELS.leftoverToMiners);
  await expect(page.getByTestId('mint-found-funds-dust-fold')).toHaveText(formatSatAmount(folded));
  // The leftover is inside the commit fee, so it is a sub-line under Commit,
  // and the main rows (Commit, Reveal, the new cube) add up to "You pay"
  // without it.
  await openDetails(page, 'mint-advanced');
  expect(await leftoverSubLineViolations(page)).toEqual([]);
  // The leftover is a sub-row in the small size, Commit and Reveal in body.
  expect(await ledgerSizeViolations(page.getByTestId('mint-ledger'))).toEqual([]);
  // Its fiat amount is the SDK's figure for the folded sats at the rate, and
  // on a phone it stands under the sat amount like every other row's.
  await expect(page.getByTestId('mint-found-funds-dust-fold-fiat')).toHaveText(formatFiatAmount(folded, usdRate, { currency: 'USD' }) ?? '');
  await page.setViewportSize({ width: 390, height: 844 });
  const fit = await ledgerFitReading(page.getByTestId('mint-ledger'));
  expect(fit.violations, 'the ledger with the leftover row at 390 px').toEqual([]);
  // Commit, the leftover, Reveal and the new cube each carry a fiat amount.
  expect(fit.stacked, 'fiat amounts under their sat amount at 390 px').toBe(4);
  expect(await ledgerSizeViolations(page.getByTestId('mint-ledger')), 'ledger sizes at 390 px').toEqual([]);
  // Back to the context's default viewport for the pictures below.
  await page.setViewportSize({ width: 1280, height: 720 });
  const { parts, total } = await ledgerSum(page);
  expect(Object.values(parts).reduce((a, b) => a + b, 0), `${JSON.stringify(parts)} against You pay ${total}`).toBe(total);
  await stateShots(page, page.getByTestId('mint-ledger'), 'funding-dust-band-ledger');

  errorGuard.assertClean();
  await context.close();
});
