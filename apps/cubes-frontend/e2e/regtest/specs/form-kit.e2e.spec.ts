/**
 * @test-kind e2e
 * Real:   cubes app on the Angular dev server (ng serve -c regtest), regtest stack (bitcoind
 *         30, rbitcoin, cat21-ord, stock ord, ordpool-backend); no wallet extension, a
 *         per-run watch-only xpub account holding one plain coin
 * Faked:  nothing
 * Proves: the form and the connect dialog as a visitor sees them, before a wallet, with a
 *         clean coin, with Details open and with the coin list open (HQ FORM-CONCEPT.md,
 *         "One family, one kit"); in each state the checkout keeps one left edge, one right
 *         edge and its two gaps, and the dialog's row buttons keep one width; and the check
 *         turns red when one element is pushed 4 px off its line; the ledger's row labels are
 *         the SDK's LEDGER_LABELS; the backend's cold-start price answer (USD -1) renders as
 *         sats only, without an error
 */
import { test, expect, Browser, Page } from '@playwright/test';
import { randomBytes } from '@noble/hashes/utils';

import {
  makeWatchOnlyTestAccount,
  fundCommonSats,
  rpc,
  waitForUtxoAt,
  installContextErrorGuard,
  launchOfflineBrowser,
  ordpoolPricesFixture,
} from 'ordpool-sdk/e2e';
import { COST_LINE_LABELS, FEE_TIER_LABELS, feeRateInputError, feeTierMarkerPosition, formatFiatAmount, LEDGER_LABELS, matchFeeTiers, parseFeeRateInput, satsWithFiat } from 'ordpool-sdk';
import { coinCardOverflows, connectDialogViolations, costLineReading, feeStripReading, ledgerFitReading, ledgerSum, formColumnViolations, ledgerSizeViolations, ledgerTextEdgeViolations, numberBreaks } from '../form-alignment';
import {
  openWalletPopover,
  readWalletPopoverAddress,
  connectWatchOnly,
  CUBES_URL,
  fillCubeSides,
  openDetails,
  openMintCheckout,
  RENDERABLE_SIDE_IDS,
  STATE_SHOTS,
  stateShots,
} from '../regtest-helpers';

/** The pieces of the checkout that start on the column's left edge, per state. */
const LEFT_CLEAN = [
  'mint-checkout-title', 'wallet-connected', 'mint-fee-label', 'mint-fee-bar', 'mint-fee-field',
  'mint-found-funds', 'mint-advanced-summary', 'mint-btn', 'mint-cancel',
];
const LEFT_DETAILS = [...LEFT_CLEAN, 'mint-ledger', 'mint-paid-from-label', 'mint-reveal-weight-bar', 'mint-reveal-weight'];
const LEFT_PICKER = [...LEFT_DETAILS, 'mint-coin-list-title', 'mint-expert-details', 'mint-expert-row-*'];

/** The pieces that end on its right edge: fields, the cost figure, the ledger, the cards, the button. */
const RIGHT_CLEAN = ['mint-fee-bar', 'mint-fee-field', 'mint-total-vsize', 'mint-btn'];
// "Paid from" is the ledger's last row: the outpoint and "Change" end on the
// right edge, on the numbers' edge (HQ FORM-CONCEPT.md, "One left edge").
const RIGHT_DETAILS = [...RIGHT_CLEAN, 'mint-ledger', 'mint-reveal-weight', 'mint-reveal-weight-bar', 'mint-paid-from', 'mint-change-coin'];
const RIGHT_PICKER = [...RIGHT_DETAILS, 'mint-expert-details', 'mint-expert-row-*'];

/** The fee bar comes from the backend's fee estimate, so it is checked where it renders, not required. */
const REQUIRED_CLEAN = LEFT_CLEAN.filter((id) => id !== 'mint-fee-bar');

const COIN_BTC = 0.02;
const COIN_SATS = 2_000_000;

let browser: Browser;

/**
 * The header's wallet button at phone and desktop width: its height, its right
 * edge, and how far it reaches into the wordmark (positive is an overlap).
 */
async function headerButton(page: Page, testId: string): Promise<Record<390 | 1280, { height: number; right: number; overlap: number }>> {
  const out = {} as Record<390 | 1280, { height: number; right: number; overlap: number }>;
  for (const width of [390, 1280] as const) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const button = await page.getByTestId(testId).boundingBox();
    const logo = await page.locator('.header-bar .logo').boundingBox();
    if (!button || !logo) throw new Error(`${testId} or the wordmark is not laid out at ${width} px`);
    out[width] = { height: button.height, right: button.x + button.width, overlap: logo.x + logo.width - button.x };
  }
  return out;
}

test.beforeAll(async () => {
  const tip = Number(rpc('getblockcount').trim());
  if (tip < 101) {
    throw new Error(`regtest tip is ${tip} (<101). Run: bash e2e/regtest/regtest-bootstrap.sh`);
  }
  browser = await launchOfflineBrowser({ name: 'form-kit' });
});

test.afterAll(async () => {
  await browser?.close();
});

test('form-kit: the form and the connect dialog in each state a visitor meets', async () => {
  const account = makeWatchOnlyTestAccount({ seed: randomBytes(32) });
  const address = account.addressAt(0);
  await fundCommonSats(address, COIN_BTC);
  await waitForUtxoAt(address, COIN_SATS);

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  // Fails the test on any console.error or uncaught exception from a page of this context.
  const errorGuard = installContextErrorGuard(context);
  const page: Page = await context.newPage();
  // The app asks the stack's ordpool-backend for the BTC rate on load. The body
  // is read the moment the response arrives, because Playwright cannot read it
  // after the page has navigated on.
  const pricesAnswer = page
    .waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/prices')
    .then(async (r) => ({ status: r.status(), body: (await r.json()) as { USD?: number } }));

  await page.goto(CUBES_URL, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();
  await openDetails(page, 'configurator-advanced');
  await fillCubeSides(page, RENDERABLE_SIDE_IDS);
  await expect(page.getByTestId('mint-cta')).toBeEnabled();
  await stateShots(page, page.getByTestId('mint-cta'), 'form-no-wallet');

  // Before a wallet the page says what a cube costs: an estimate in the
  // family money shape, at the fee rate it names.
  await expect(page.getByTestId('mint-cost-estimate-amount')).toHaveText(/^\d{1,3}(\u00a0\d{3})*\u00a0sats( \(.+\))?$/);
  await expect(page.getByTestId('mint-cost-estimate-rate')).toHaveText(/^at\u00a0\d+(\.\d+)?\u00a0sat\/vB$/);
  // One line of words with a space between its parts, as a person reads it.
  await expect(page.getByTestId('mint-cost-estimate')).toHaveText(new RegExp(`^${COST_LINE_LABELS.payEstimate} \\d{1,3}(\u00a0\\d{3})*\u00a0sats( \\(.+\\))? at\u00a0\\d+(\\.\\d+)?\u00a0sat/vB$`));
  await expect(page.getByTestId('mint-cost-estimate-note')).toHaveText(COST_LINE_LABELS.estimateNote);
  // The intro opens the page, above "Craft your cube"; in the form the button
  // comes last: "Craft another cube", "Customize", the estimate, then the CTA.
  const tops = async (ids: string[]) => Promise.all(ids.map(async (id) => (await page.getByTestId(id).boundingBox())?.y ?? NaN));
  const [intro, story] = await tops(['page-intro', 'page-story']);
  const heading = (await page.locator('#mint').boundingBox())?.y ?? NaN;
  expect(intro < story && story < heading, `intro ${intro}, story ${story}, "Craft your cube" ${heading}`).toBe(true);
  const order = ['craft-another-cube', 'configurator-advanced', 'mint-cost-estimate', 'mint-cta'];
  const ys = await tops(order);
  expect(ys.every((y, i) => i === 0 || y > ys[i - 1]), `top to bottom: ${order.map((id, i) => `${id} ${ys[i]}`).join(', ')}`).toBe(true);

  const unconnected = await headerButton(page, 'wallet-connect-btn');

  await page.getByTestId('wallet-connect-btn').click();
  const dialog = page.locator('.modal-content');
  await expect(page.getByTestId('wallet-picker-list')).toBeVisible();
  await stateShots(page, dialog, 'connect-dialog');
  expect(await connectDialogViolations(dialog)).toEqual([]);
  // The check itself can fail: one row button 4 px narrower is named. Narrower,
  // because a wider one widens the shared button column and every button with
  // it, which is the layout doing its job; its least width goes too, or the
  // stylesheet's minimum holds it at full size.
  await dialog.locator('.connect-action').first().evaluate((el: HTMLElement) => {
    el.style.minWidth = '0';
    el.style.maxWidth = `${el.getBoundingClientRect().width - 4}px`;
  });
  expect(await connectDialogViolations(dialog)).toContainEqual(expect.stringContaining('not one width'));
  await dialog.locator('.connect-action').first().evaluate((el: HTMLElement) => { el.style.minWidth = ''; el.style.maxWidth = ''; });
  expect(await connectDialogViolations(dialog)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await connectWatchOnly(page, account.accountExtendedPublicKey);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();
  await openDetails(page, 'configurator-advanced');
  await fillCubeSides(page, RENDERABLE_SIDE_IDS);

  // Connected, the header button shows the wallet's logo and name, at the
  // height of "Connect" on every width, and the wordmark makes room for it.
  await expect(page.getByTestId('wallet-connected-name')).toHaveText('Watch-only (xpub)');
  const connected = await headerButton(page, 'wallet-connected-btn');
  for (const width of [390, 1280] as const) {
    expect(Math.abs(connected[width].height - unconnected[width].height), `header button at ${width} px: ${connected[width].height} px connected, ${unconnected[width].height} px unconnected`).toBeLessThanOrEqual(0.5);
    expect(connected[width].overlap, `the connected header button overlaps the wordmark at ${width} px`).toBeLessThanOrEqual(0);
    expect(connected[width].right, `the connected header button runs past the screen at ${width} px`).toBeLessThanOrEqual(width);
  }

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  // The menu under that button lies above the banner cube: its buttons take a
  // click on every width, and Disconnect brings "Connect" back.
  for (const width of [390, 1280] as const) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await openWalletPopover(page);
    const menu = page.locator('.wallet-popover');
    // Plain clicks: Playwright refuses one that would land on something above the button.
    for (const field of ['wallet-popover-ordinals-address', 'wallet-popover-payment-address'] as const) {
      const address = await readWalletPopoverAddress(page, field);
      await page.evaluate(() => navigator.clipboard.writeText('nothing copied yet'));
      await page.getByTestId(field).locator('[data-role="copy"]').click();
      await expect(page.getByTestId(field).locator('[data-role="copy"]')).toHaveText('Copied');
      expect(await page.evaluate(() => navigator.clipboard.readText()), `${field} on the clipboard at ${width} px`).toBe(address);
      expect(address).toMatch(/^bcrt1p[a-z0-9]{58}$/);
    }
    await page.getByTestId('wallet-disconnect').click({ trial: true });
    const box = await menu.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= width, `the wallet menu at ${width} px: ${JSON.stringify(box)}`).toBe(true);
    if (width === 1280) await stateShots(page, menu, 'wallet-menu');
    await page.getByTestId('wallet-connected-btn').click();
    await expect(menu).toHaveCount(0);
  }
  await openWalletPopover(page);
  await page.getByTestId('wallet-disconnect').click();
  await expect(page.getByTestId('wallet-connected-btn')).toHaveCount(0);
  await connectWatchOnly(page, account.accountExtendedPublicKey);
  await expect(page.getByTestId('wallet-connected-name')).toHaveText('Watch-only (xpub)');

  // With the wallet, the line before the checkout carries the exact price of
  // the coin the SDK picked: the plain lead, no estimate note, and the same
  // amount the checkout then shows.
  const exactBefore = page.getByTestId('mint-cost-estimate');
  await expect(exactBefore).toHaveText(new RegExp(`^${COST_LINE_LABELS.pay} \\d{1,3}(\u00a0\\d{3})*\u00a0sats( \\(.+\\))? at\u00a0\\d+(\\.\\d+)?\u00a0sat/vB$`), { timeout: 30_000 });
  await expect(page.getByTestId('mint-cost-estimate-note')).toHaveCount(0);
  const exactBeforeSats = (await page.getByTestId('mint-cost-estimate-amount').textContent())?.match(/^[\d\u00a0]+(?=\u00a0sats)/)?.[0];
  await openMintCheckout(page);
  const checkout = page.getByTestId('mint-checkout');
  await expect(page.getByTestId('mint-total-cost')).toHaveText(`${exactBeforeSats}\u00a0sats`);
  await expect(page.getByTestId('mint-total-cost')).toBeVisible();
  await expect(page.getByTestId('mint-btn')).toBeEnabled();
  // The regtest backend has no rate: it answers with its cold-start sentinel
  // (every currency -1), as api.ordpool.space does right after a start. The
  // app shows sats only, with no fiat half on the cost line and no fiat
  // column in Details, and logs no error (the context's error guard).
  const prices = await pricesAnswer;
  expect(prices.status).toBe(200);
  expect(prices.body.USD, 'the regtest backend answers the cold-start sentinel').toBe(-1);
  await expect(page.getByTestId('mint-total-fiat')).toHaveText('');
  await expect(page.getByTestId('mint-ledger')).toHaveClass(/\bledger-no-fiat\b/);
  await stateShots(page, checkout, 'form-clean');
  // The fee field is text, read the SDK's way, so it reads like the strip in
  // every locale. It starts at the live High rate, the active tier.
  const feeField = page.getByTestId('cube-fee-rate');
  const fastTier = page.getByTestId('fee-tier-fast');
  const fastRate = (await fastTier.locator('strong').textContent())?.trim() ?? '';
  await expect(feeField).toHaveAttribute('type', 'text');
  await expect(feeField).toHaveValue(fastRate);
  await expect(fastTier).toHaveAttribute('aria-pressed', 'true');
  // Tiles and marker follow the field's value as the SDK places it: the
  // pressed tiles are matchFeeTiers' keys, and the marker's middle sits at
  // feeTierMarkerPosition along the gradient, within a hundredth.
  const tierTestIds = { economyFee: 'fee-tier-eco', hourFee: 'fee-tier-hour', halfHourFee: 'fee-tier-half', fastestFee: 'fee-tier-fast' } as const;
  const shownTiers = { minimumFee: 0 } as Record<keyof typeof tierTestIds | 'minimumFee', number>;
  for (const { key } of FEE_TIER_LABELS) {
    shownTiers[key] = Number((await page.getByTestId(tierTestIds[key]).locator('strong').textContent())?.trim());
  }
  const expectTilesAndMarker = async (text: string) => {
    const rate = parseFeeRateInput(text);
    const pressed = matchFeeTiers(rate, shownTiers);
    for (const { key } of FEE_TIER_LABELS) {
      await expect(page.getByTestId(tierTestIds[key]), `${key} at "${text}"`).toHaveAttribute('aria-pressed', String(pressed.includes(key)));
    }
    const at = feeTierMarkerPosition(rate, shownTiers);
    expect(at, `the SDK places "${text}" on the strip`).not.toBeNull();
    await expect.poll(async () => {
      const track = await page.getByTestId('mint-fee-track').boundingBox();
      const marker = await page.getByTestId('mint-fee-marker').boundingBox();
      if (!track || !marker) return Number.NaN;
      return Math.abs((marker.x + marker.width / 2 - track.x) / track.width - (at ?? Number.NaN));
    }, { message: `the marker at "${text}"` }).toBeLessThan(0.01);
  };
  await expectTilesAndMarker(fastRate);
  // A rate under the relay floor: the SDK's message, the text as typed, Mint off.
  await feeField.fill('0,05');
  await expectTilesAndMarker('0,05');
  await expect(page.getByTestId('cube-fee-rate-error')).toHaveText(feeRateInputError(0.05) ?? '');
  await expect(feeField).toHaveValue('0,05');
  await expect(page.getByTestId('mint-btn')).toBeDisabled();
  // The active tier clicked again restores the field, though the rate is unchanged.
  await fastTier.click();
  await expect(feeField).toHaveValue(fastRate);
  await expect(page.getByTestId('cube-fee-rate-error')).toHaveCount(0);
  await expect(page.getByTestId('mint-btn')).toBeEnabled();
  // A comma rate is a rate: it stands as typed and Mint takes it.
  await feeField.fill('1,5');
  await expect(feeField).toHaveValue('1,5');
  await expectTilesAndMarker('1,5');
  await expect(page.getByTestId('cube-fee-rate-error')).toHaveCount(0);
  await expect(page.getByTestId('mint-btn')).toBeEnabled();
  await fastTier.click();
  await expect(feeField).toHaveValue(fastRate);
  await expect(page.getByTestId('mint-btn')).toBeEnabled();
  // The fee strip names its tiers with the SDK's words, slowest first.
  await expect(page.getByTestId('mint-fee-bar').locator('.fee-bar-label')).toHaveText(FEE_TIER_LABELS.map((tier) => tier.label));
  // Its words and rates fit their segments at every width, 320 px included,
  // with the widest rates a live mempool shows (two decimals, the widest a
  // whole-number regtest rate hides). The strip clips, so a word pushed out
  // would be hidden, not scrolled.
  const feeBar = page.getByTestId('mint-fee-bar');
  const regtestRates = await feeBar.evaluate((el) => [...el.querySelectorAll('strong')].map((r) => r.textContent));
  await feeBar.evaluate((el) => {
    const widest: Record<string, string> = { 'fee-tier-eco': '0.12', 'fee-tier-hour': '8.76', 'fee-tier-half': '10.12', 'fee-tier-fast': '12.34' };
    for (const segment of el.querySelectorAll<HTMLElement>('.fee-bar-segment')) {
      const rate = segment.querySelector('strong');
      if (rate) rate.textContent = widest[segment.getAttribute('data-testid') ?? ''] ?? rate.textContent;
    }
  });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 });
    const reading = await feeStripReading(feeBar);
    console.log(`fee strip reserves at ${width} px: ${JSON.stringify(reading.reserves)}`);
    expect(reading.violations, `the fee strip at ${width} px`).toEqual([]);
    if (width === 320) {
      await feeBar.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${STATE_SHOTS}/form-clean-fee-strip-320.png` });
    }
  }
  // The check itself can fail. Less room is a narrower screen: at 300 px the
  // tightest segment keeps under 4 px beside its text (sweep on the CI
  // runner: "Medium" with 10.12 keeps 6.9 px at 320 and drops below 4 at
  // about 306 px). And one rate set 2 px lower than its row is named.
  await page.setViewportSize({ width: 300, height: 844 });
  expect((await feeStripReading(feeBar)).violations).toContainEqual(expect.stringMatching(/ keeps [0-3]\.\d px beside its text, under 4$/));
  await page.setViewportSize({ width: 320, height: 844 });
  const highRate = page.getByTestId('fee-tier-fast').locator('strong');
  await highRate.evaluate((el: HTMLElement) => { el.style.position = 'relative'; el.style.top = '2px'; });
  expect((await feeStripReading(feeBar)).violations).toContainEqual(expect.stringMatching(/^the rates of the row at .* stand 2\.0 px apart/));
  await highRate.evaluate((el: HTMLElement) => { el.style.position = ''; el.style.top = ''; });
  await feeBar.evaluate((el, rates) => el.querySelectorAll('strong').forEach((r, i) => { r.textContent = rates[i]; }), regtestRates);
  await page.setViewportSize({ width: 1280, height: 900 });
  const clean = { leftEdge: LEFT_CLEAN, rightEdge: RIGHT_CLEAN, required: REQUIRED_CLEAN };
  expect(await formColumnViolations(checkout, clean)).toEqual([]);

  // The check itself can fail, for each of its two rules: the cost line pushed
  // 4 px off the left edge, and the fee rate pushed 4 px down from the section
  // above it. Each is named, and the page is whole again afterwards.
  const costLine = page.getByTestId('mint-found-funds');
  // The cost line's words are the SDK's, so every family form reads the same:
  // the lead, the Details toggle, and the toggle's accessible name.
  await expect(page.getByTestId('mint-total-price')).toHaveText(new RegExp(`^${COST_LINE_LABELS.pay} \\S`));
  const detailsToggle = page.getByTestId('mint-advanced-summary');
  await expect(detailsToggle).toHaveText(COST_LINE_LABELS.details);
  await expect(detailsToggle).toHaveAccessibleName(COST_LINE_LABELS.payDetailsAria);
  await costLine.evaluate((el: HTMLElement) => { el.style.marginLeft = '4px'; });
  expect(await formColumnViolations(checkout, clean)).toContainEqual(expect.stringContaining('mint-found-funds starts 4.0 px off the left edge'));
  await costLine.evaluate((el: HTMLElement) => { el.style.marginLeft = ''; });
  const fee = page.getByTestId('mint-fee');
  await fee.evaluate((el: HTMLElement) => { el.style.marginTop = '4px'; });
  expect(await formColumnViolations(checkout, clean)).toContainEqual(expect.stringMatching(/^section gap: .* and mint-fee,/));
  await fee.evaluate((el: HTMLElement) => { el.style.marginTop = ''; });
  expect(await formColumnViolations(checkout, clean)).toEqual([]);

  await openDetails(page, 'mint-advanced');
  await expect(page.getByTestId('mint-found-funds-source')).toBeVisible();
  await stateShots(page, page.getByTestId('mint-advanced'), 'form-details-open');
  // The main rows add up to "You pay" (the change comes back and is not part of it).
  const ledgerTotal = await ledgerSum(page);
  expect(Object.values(ledgerTotal.parts).reduce((a, b) => a + b, 0), `${JSON.stringify(ledgerTotal.parts)} against You pay ${ledgerTotal.total}`).toBe(ledgerTotal.total);
  // The ledger names its rows with the SDK's labels, word for word, so cubes,
  // cat21.space and ordpool.space call the same row the same thing. The clean
  // coin leaves change above the dust floor, so the change row is the SDK's too.
  await expect(page.getByTestId('mint-ledger').locator('.ledger-label')).toHaveText([
    LEDGER_LABELS.commit,
    LEDGER_LABELS.reveal,
    LEDGER_LABELS.newAsset('cube'),
    LEDGER_LABELS.change,
    LEDGER_LABELS.paidFrom,
  ]);
  // "Paid from" takes one of the layouts HQ FORM-CONCEPT.md allows ("One left
  // edge"), and no ledger value runs out of its cell: the edge checks measure
  // boxes, and text spilling out of a box is not a box moving.
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 });
    // No sideways scroll, and the ledger's box stands on the column's edges.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `sideways scroll at ${width} px`).toBe(0);
    const column = await checkout.boundingBox();
    const ledgerBox = await page.getByTestId('mint-ledger').boundingBox();
    expect(column && ledgerBox && Math.abs(ledgerBox.x - column.x), `the ledger's left edge at ${width} px`).toBeLessThanOrEqual(0.5);
    expect(column && ledgerBox && Math.abs(ledgerBox.x + ledgerBox.width - (column.x + column.width)), `the ledger's right edge at ${width} px`).toBeLessThanOrEqual(0.5);
    // The outpoint keeps its full 8…8 form at every width.
    await expect(page.getByTestId('mint-found-funds-source')).toHaveText(/^[0-9a-f]{8}…[0-9a-f]{8}:\d+$/);
    const paidFrom = await paidFromReading(page);
    console.log(`Paid from at ${width} px: ${paidFrom.layout}`);
    expect(paidFrom.violations, `Paid from at ${width} px`).toEqual([]);
    // Where the column is wide, all of it stands on one line.
    if (width === 1280) expect(paidFrom.layout, 'Paid from at 1280 px').toBe('one line');
    if (width === 320) {
      // The third layout, on a ledger narrowed below the pair's width: "Change"
      // under the outpoint, both on the right edge, the outpoint still 8…8.
      const pair = await page.getByTestId('mint-paid-from').evaluate((el) => el.getBoundingClientRect().width);
      await page.getByTestId('mint-ledger').evaluate((el: HTMLElement, w) => { el.style.width = `${w}px`; }, pair - 1);
      const narrow = await paidFromReading(page);
      expect(narrow, `Paid from on a ledger 1 px narrower than the pair`).toEqual({ layout: '"Change" under the outpoint', violations: [] });
      await expect(page.getByTestId('mint-found-funds-source')).toHaveText(/^[0-9a-f]{8}…[0-9a-f]{8}:\d+$/);
      await page.getByTestId('mint-ledger').evaluate((el: HTMLElement) => { el.style.width = ''; });
    }
    // Every other ledger row on one line, as on ordpool.space: no cell (label
    // or value) wraps, and none is wider than its cell.
    const cells = await page.getByTestId('mint-ledger').evaluate((ledger) =>
      [...ledger.querySelectorAll('.ledger-label, .ledger-value')].filter((cell) => !cell.closest('.ledger-wide')).flatMap((cell) => {
        const name = cell.getAttribute('data-testid') ?? (cell.textContent ?? '').trim();
        const lineHeight = parseFloat(getComputedStyle(cell).lineHeight);
        const out: string[] = [];
        if (cell.scrollWidth > cell.clientWidth + 0.5) out.push(`${name} is ${cell.scrollWidth} px in a ${cell.clientWidth} px cell`);
        if (cell.getBoundingClientRect().height > lineHeight * 1.5) out.push(`${name} wraps onto a second line`);
        return out;
      }));
    expect(cells, `ledger rows not on one line at ${width} px`).toEqual([]);
    // The vB column only from 576 px up (HQ FORM-CONCEPT.md, as ordpool.space).
    if (width < 576) await expect(page.getByTestId('mint-found-funds-commit-vsize')).toBeHidden();
    else await expect(page.getByTestId('mint-found-funds-commit-vsize')).toBeVisible();
    expect(await numberBreaks(checkout), `a number broke from its unit at ${width} px`).toEqual([]);
    if (width === 390) {
      // The check itself can fail: a pair with a plain space in a column
      // narrower than the pair is named.
      for (const amount of ['12 345 sats', '0.02000000 BTC']) {
        await checkout.evaluate((el, text) => {
          const probe = document.createElement('p');
          probe.setAttribute('data-testid', 'number-break-probe');
          probe.style.width = '4ch';
          probe.textContent = text;
          el.appendChild(probe);
        }, amount);
        expect(await numberBreaks(checkout)).toContainEqual(`"${amount}" in number-break-probe breaks across lines`);
        await page.getByTestId('number-break-probe').evaluate((el) => el.remove());
      }
    }
    // The numbers end on the right edge, where the cost line, the fee field
    // and "Change" end; and the check turns red when they stop 4 px short.
    const ledgerEl = page.getByTestId('mint-ledger');
    expect(await ledgerTextEdgeViolations(ledgerEl), `ledger numbers at ${width} px`).toEqual([]);
    await ledgerEl.evaluate((el: HTMLElement) => { el.style.paddingRight = '4px'; });
    expect(await ledgerTextEdgeViolations(ledgerEl)).toContainEqual(expect.stringContaining('end 4.0 px before its right edge'));
    await ledgerEl.evaluate((el: HTMLElement) => { el.style.paddingRight = ''; });
    // Main rows in body size, "Paid from" in small; and the check turns red
    // when a main row is set in the small size.
    expect(await ledgerSizeViolations(ledgerEl), `ledger sizes at ${width} px`).toEqual([]);
    await page.getByTestId('mint-found-funds-commit-fee').evaluate((el: HTMLElement) => { el.style.fontSize = 'var(--form-text-small)'; });
    expect(await ledgerSizeViolations(ledgerEl)).toContainEqual(expect.stringContaining('mint-found-funds-commit-fee is'));
    await page.getByTestId('mint-found-funds-commit-fee').evaluate((el: HTMLElement) => { el.style.fontSize = ''; });
    const ledger = await ledgerEl.boundingBox();
    const paid = await page.getByTestId('mint-paid-from').boundingBox();
    expect(ledger && paid && paid.x + paid.width - (ledger.x + ledger.width), `Paid from at ${width} px runs past the ledger's right edge`).toBeLessThanOrEqual(0.5);
  }
  // The cost line as rendered here, sats only (the regtest backend has no
  // rate), holds at every width; the next test renders it with a rate.
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 });
    expect((await costLineReading(costLine)).violations, `the cost line at ${width} px`).toEqual([]);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await formColumnViolations(checkout, {
    leftEdge: LEFT_DETAILS, rightEdge: RIGHT_DETAILS, required: [...REQUIRED_CLEAN, 'mint-ledger', 'mint-paid-from-label', 'mint-paid-from', 'mint-change-coin'],
  })).toEqual([]);

  // The Paid from row's link and the coin list's heading are the SDK's words;
  // the link keeps its label while the list is open.
  const changeCoin = page.getByTestId('mint-change-coin');
  await expect(changeCoin).toHaveText(COST_LINE_LABELS.changeCoin);
  await changeCoin.click();
  await expect(page.locator('[data-testid^="mint-expert-row-"]').first()).toBeVisible();
  await expect(page.getByTestId('mint-coin-list-title')).toHaveText(COST_LINE_LABELS.payFromHeading);
  await expect(changeCoin).toHaveText(COST_LINE_LABELS.changeCoin);
  // The coin's amount lives on its card, in bitcoin from 0.01 BTC on, and
  // alone: regtest has no rate.
  await expect(page.getByTestId('mint-row-value-0')).toHaveText('0.02000000\u00a0BTC');
  await stateShots(page, page.getByTestId('mint-expert-details'), 'picker-open');
  // The coin cards at phone width: their strings are the SDK's, and a number
  // in them stays with its unit too.
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await numberBreaks(checkout), 'a number broke from its unit at 390 px with the coin list open').toEqual([]);
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await formColumnViolations(checkout, {
    leftEdge: LEFT_PICKER, rightEdge: RIGHT_PICKER, required: [...REQUIRED_CLEAN, 'mint-ledger', 'mint-paid-from-label', 'mint-paid-from', 'mint-change-coin', 'mint-coin-list-title', 'mint-expert-row-*'],
  })).toEqual([]);

  errorGuard.assertClean();
  await context.close();
});

/** Which of the allowed layouts "Paid from" takes, and what breaks them. */
interface PaidFromReading {
  layout: 'one line' | 'pair under the label' | '"Change" under the outpoint' | 'none';
  violations: string[];
}

/**
 * "Paid from" (HQ FORM-CONCEPT.md, "One left edge"): the label on the left
 * edge, the outpoint and "Change" after it on the right edge, on one line
 * where the column holds it; else the outpoint and "Change" as one unit on a
 * second line; else "Change" under the outpoint. Two boxes share a line when
 * they overlap vertically by more than half the smaller one. On every layout
 * "Change" ends on the ledger's right edge, the outpoint does on its own line,
 * and "Change" stands apart from the outpoint.
 */
async function paidFromReading(page: Page): Promise<PaidFromReading> {
  const box = async (id: string) => {
    const b = await page.getByTestId(id).boundingBox();
    if (!b) throw new Error(`${id} has no box`);
    return b;
  };
  const [ledger, label, source, change] = await Promise.all(['mint-ledger', 'mint-paid-from-label', 'mint-found-funds-source', 'mint-change-coin'].map(box));
  const shareLine = (a: typeof label, b: typeof label) =>
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > Math.min(a.height, b.height) / 2;
  const below = (a: typeof label, b: typeof label) => a.y >= b.y + b.height - 0.5;
  const right = ledger.x + ledger.width;
  const violations: string[] = [];
  let layout: PaidFromReading['layout'] = 'none';
  if (shareLine(source, change)) {
    if (shareLine(label, source)) layout = 'one line';
    else if (below(source, label)) layout = 'pair under the label';
    if (!(change.x - (source.x + source.width) > 0)) violations.push('"Change" is not set apart from the outpoint');
  } else if (below(change, source) && (shareLine(label, source) || below(source, label))) {
    layout = '"Change" under the outpoint';
    if (Math.abs(source.x + source.width - right) > 0.5) violations.push(`the outpoint ends ${(right - source.x - source.width).toFixed(1)} px before the right edge`);
  }
  if (layout === 'none') violations.push('not a layout FORM-CONCEPT allows');
  if (Math.abs(change.x + change.width - right) > 0.5) violations.push(`"Change" ends ${(right - change.x - change.width).toFixed(1)} px before the right edge`);
  if (label.x - ledger.x > 0.5) violations.push('the label is off the left edge');
  const labelLines = await page.getByTestId('mint-paid-from-label').evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
  });
  if (labelLines !== 1) violations.push(`the label takes ${labelLines} lines`);
  return { layout, violations };
}

/**
 * The ledger cells that carry a fiat amount, by the test id of their sat cell.
 * Change is there because the clean coin leaves change above the dust floor.
 */
const FIAT_CELLS = [
  ['mint-found-funds-commit-fee', 'mint-found-funds-commit-fiat'],
  ['mint-found-funds-reveal-fee', 'mint-found-funds-reveal-fiat'],
  ['mint-found-funds-postage', 'mint-found-funds-postage-fiat'],
  ['mint-found-funds-change', 'mint-found-funds-change-fiat'],
] as const;

/** A rate high enough that the change's fiat amount ($199,370,400.00) is wider than any label beside it. */
const WIDE_USD_RATE = 10_000_000_000;

/** The sats a cell shows ("1 540 sats" -> 1540). */
async function satsIn(page: Page, testId: string): Promise<number> {
  const text = (await page.getByTestId(testId).textContent()) ?? '';
  const digits = text.replace(/\D/g, '');
  if (!digits) throw new Error(`${testId} shows no sat amount: "${text}"`);
  return Number(digits);
}

/** Opens the checkout with Details for the connected watch-only account, prices served by the route. */
async function openCheckoutWithDetails(page: Page): Promise<void> {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();
  await openDetails(page, 'configurator-advanced');
  await fillCubeSides(page, RENDERABLE_SIDE_IDS);
  await openMintCheckout(page);
  await expect(page.getByTestId('mint-btn')).toBeEnabled();
  await openDetails(page, 'mint-advanced');
  await expect(page.getByTestId('mint-found-funds-source')).toBeVisible();
}

test('form-kit: with a BTC rate the fiat amounts render, and the cost line and the ledger hold at every width', async () => {
  const account = makeWatchOnlyTestAccount({ seed: randomBytes(32) });
  const address = account.addressAt(0);
  await fundCommonSats(address, COIN_BTC);
  await waitForUtxoAt(address, COIN_SATS);

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  // Fails the test on any console.error or uncaught exception from a page of this context.
  const errorGuard = installContextErrorGuard(context);
  const page: Page = await context.newPage();
  // Regtest has no rate, so /api/v1/prices is answered with ordpool.space's
  // own captured answer (ordpool-sdk's ordpoolPricesFixture), a fresh body
  // per request, dated now: a rate older than 3 hours counts as none. The next
  // request is minutes away, so a new rate needs a reload.
  let usdRate = ordpoolPricesFixture().body.USD;
  await page.route('**/api/v1/prices', (route) => route.fulfill({ json: { ...ordpoolPricesFixture().body, USD: usdRate, time: Math.floor(Date.now() / 1000) } }));

  await page.goto(CUBES_URL, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();
  await connectWatchOnly(page, account.accountExtendedPublicKey);

  // The captured rate: every fiat amount is the SDK's figure for its sats at
  // that rate, on the cost line and in each ledger row.
  await openCheckoutWithDetails(page);
  const total = await satsIn(page, 'mint-total-cost');
  await expect(page.getByTestId('mint-total-fiat')).toHaveText(`(${formatFiatAmount(total, usdRate, { currency: 'USD' })})`);
  await expect(page.getByTestId('mint-ledger')).not.toHaveClass(/\bledger-no-fiat\b/);
  for (const [satId, fiatId] of FIAT_CELLS) {
    await expect(page.getByTestId(fiatId), fiatId).toHaveText(formatFiatAmount(await satsIn(page, satId), usdRate, { currency: 'USD' }) ?? '');
  }

  // A wide rate on a copy of the captured body: the ledger and the cost line
  // as rendered, at each width. Below 576 px the fiat amounts stand under
  // their sat amounts and the cost line breaks between its units.
  usdRate = WIDE_USD_RATE;
  await openCheckoutWithDetails(page);
  const changeFiat = formatFiatAmount(await satsIn(page, 'mint-found-funds-change'), usdRate, { currency: 'USD' });
  await expect(page.getByTestId('mint-found-funds-change-fiat')).toHaveText(changeFiat ?? '');
  const ledger = page.getByTestId('mint-ledger');
  const costLine = page.getByTestId('mint-found-funds');
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 });
    const fit = await ledgerFitReading(ledger);
    console.log(`wide rate at ${width} px: ${fit.stacked} fiat amounts stacked, ${fit.wrapped} labels on two lines`);
    expect(fit.violations, `the ledger at ${width} px with a wide rate`).toEqual([]);
    const paidFrom = await paidFromReading(page);
    console.log(`Paid from at ${width} px with a wide rate: ${paidFrom.layout}`);
    expect(paidFrom.violations, `Paid from at ${width} px with a wide rate`).toEqual([]);
    // Stacking is only evidence where it happens: one fiat amount under each
    // sat amount of a main row (Commit, Reveal, the new cube, Change).
    if (width < 576) expect(fit.stacked, `fiat amounts under their sat amount at ${width} px`).toBe(FIAT_CELLS.length);
    else expect(fit.stacked, `fiat amounts in their own column at ${width} px`).toBe(0);
    expect(await ledgerSizeViolations(ledger), `ledger sizes at ${width} px with a wide rate`).toEqual([]);
    expect(await ledgerTextEdgeViolations(ledger), `ledger numbers at ${width} px with a wide rate`).toEqual([]);
    const reading = await costLineReading(costLine);
    console.log(`cost line at ${width} px with a wide rate: ${reading.lines} lines`);
    expect(reading.violations, `the cost line at ${width} px with a wide rate`).toEqual([]);
    // The cost line is only evidence at 320 px if it did have to break.
    if (width === 320) expect(reading.lines, 'the cost line with a wide rate fits on one line at 320 px').toBeGreaterThan(1);
    if (width < 1280) {
      await ledger.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${STATE_SHOTS}/form-wide-rate-${width}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await stateShots(page, page.getByTestId('mint-checkout'), 'form-wide-rate');

  // The coin list: the coin's amount and its fee with their value, the radio
  // named with the same words, and no amount apart from its value at any width.
  await page.getByTestId('mint-change-coin').click();
  const coin = satsWithFiat(COIN_SATS, { rate: usdRate, currency: 'USD' });
  await expect(page.getByTestId('mint-row-value-0')).toHaveText(coin);
  await expect(page.getByTestId('mint-expert-pick-0')).toHaveAttribute('aria-label', coin);
  await expect(page.getByTestId('mint-row-fee-0')).toHaveText(/^Fee\u00a0[\d\u00a0]+\u00a0sats\u00a0\(\$[\d,.]+\)$/);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 });
    expect(await coinCardOverflows(page.getByTestId('mint-expert-details')), `the coin cards at ${width} px with a wide rate`).toEqual([]);
    expect(await numberBreaks(page.getByTestId('mint-expert-details')), `the coin list at ${width} px with a wide rate`).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `the page at ${width} px with a wide rate`).toBeLessThanOrEqual(0);
  }

  errorGuard.assertClean();
  await context.close();
});
