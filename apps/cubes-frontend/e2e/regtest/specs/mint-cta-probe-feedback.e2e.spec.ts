/**
 * @test-kind e2e
 * Real:   cubes app on the Angular dev server (ng serve -c regtest), regtest stack (bitcoind
 *         30, ordpool-electrs, cat21-ord, stock ord, ordpool-backend)
 * Faked:  nothing; the side probe's ord /content/** requests are held, then continued
 *         unchanged
 * Proves: while the side-image probe is pending the mint CTA is disabled, looks disabled and
 *         the page says why; once the probe answers the reason disappears and the CTA enables
 */
import { test, expect, Browser } from '@playwright/test';
import { installContextErrorGuard, launchOfflineBrowser } from 'ordpool-sdk/e2e';

import { environment as regtestEnvironment } from '../../../src/environments/environment.regtest';
import { CUBES_URL, fillCubeSides, openDetails, RENDERABLE_SIDE_IDS } from '../regtest-helpers';

/**
 * The disabled Mint button has to say why it is disabled.
 *
 * `canOpenCheckout` requires every side to decode as an image, because a side
 * that does not renders as a black face and curses the cube. So the button is
 * correctly off while the probe runs. What was wrong is that every explanatory
 * branch beside it is suppressed for exactly that window, so a reader saw a
 * dead control and nothing accounting for it, which is indistinguishable from
 * a broken page and was reported as a dead first click.
 *
 * Proving it needs the probe held open, because it normally answers in well
 * under a second and the window is not reliably observable. The spec delays the
 * probe's own image requests, asserts the state a reader would see, then
 * releases them and asserts the button becomes usable. Without the delay this
 * spec would pass against a build that shows nothing at all, since it would
 * only ever sample the settled state.
 */

// Read from the regtest environment rather than repeated here: the probe host
// moved to the stack's own ord when the mainnet reaches were removed, and a
// hardcoded copy silently stopped intercepting anything, so the state this
// spec exists to observe never appeared.
const PROBE_HOST = regtestEnvironment.sideImageProbeBase;

/** Largest gap between the red, green and blue of a colour that still reads as grey. */
const GREY_BELOW = 40;

let browser: Browser;

test.beforeAll(async () => {
  // No wallet extension, so launchOfflineBrowser instead of launchWalletContext,
  // with the same guarantees: the dead proxy is checked first, nothing but
  // loopback and the regtest stack resolves, and with ORDPOOL_E2E_NET_LOG_DIR
  // set the net log records what the browser sent.
  browser = await launchOfflineBrowser({ name: 'mint-cta' });
});

test.afterAll(async () => {
  await browser?.close();
});

test('mint-cta: while the side probe runs, the page says why the button is off', async () => {
  const context = await browser.newContext();
  // Fails the test on any console.error or uncaught exception from a page of this context.
  const errorGuard = installContextErrorGuard(context);
  const page = await context.newPage();

  // Installed BEFORE navigation: the suggestion pre-fills six ids on load and
  // the probe resolves them at once, so a route installed after goto arrives
  // when the results are already cached and the "checking" state never
  // appears. The probe host is the stack's own ord, which serves none of the
  // page's own assets, so holding it cannot block the page's load.
  //
  // `domcontentloaded` because this spec deliberately leaves requests
  // outstanding while it observes the checking state.
  //
  // Each held request is CONTINUED on release, never aborted: an aborted image
  // logs "Failed to load resource" as a console error, which the guard above
  // fails on, and the released sides must load for real so the button can
  // become usable.
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`${PROBE_HOST}/content/**`, async (route) => {
    await held;
    await route.continue();
  });

  await page.goto(CUBES_URL, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();

  await openDetails(page, 'configurator-advanced');
  await fillCubeSides(page, RENDERABLE_SIDE_IDS);

  // The state a reader meets: button off, and a reason on screen.
  const cta = page.locator('[data-testid="mint-cta"]');
  const checking = page.locator('[data-testid="mint-checking-sides"]');
  await expect(checking).toBeVisible();
  await expect(cta).toBeDisabled();
  await expect(checking).toHaveText(/checking that all six sides render/i);

  // The button must also LOOK unavailable, not merely be inert. On this dark
  // page a dimmed orange still reads as a button to press, so the locked one is
  // grey: its background has next to no colour, while the usable one does.
  // Polled, because the button fades between the two.
  const colourfulness = () => cta.evaluate((el) => {
    const [r, g, b] = (getComputedStyle(el).backgroundColor.match(/[\d.]+/g) ?? []).map(Number);
    return Math.max(r, g, b) - Math.min(r, g, b);
  });
  await expect.poll(colourfulness).toBeLessThan(GREY_BELOW);
  await expect(cta).toHaveCSS('cursor', 'not-allowed');

  // Released, the probe answers and the button becomes usable. Asserted so the
  // message cannot be a permanent fixture that merely happens to be present.
  release();
  await expect(checking).toBeHidden();
  await expect(cta).toBeEnabled();
  await expect.poll(colourfulness).toBeGreaterThan(GREY_BELOW);

  errorGuard.assertClean();
  await context.close();
});
