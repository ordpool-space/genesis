/**
 * @test-kind e2e
 * Real:   cubes app on the Angular dev server (ng serve -c regtest), regtest stack (bitcoind
 *         30, ordpool-electrs, cat21-ord, stock ord, ordpool-backend)
 * Faked:  nothing
 * Proves: the start page shows its title, the configurator heading, the six side inputs,
 *         the preview and its controls, the banner and an FAQ link to /faq; what the page makes of
 *         ord's and the cubes index's answers for what they have and do not have; /faq and an unknown
 *         route render; the detail route drops the banner; a long title makes no page wider than
 *         the screen; a tap on the wallet dialog the moment it opens reaches the dialog, and a
 *         clicked cube gets the keyboard; any console.error
 *         or uncaught exception on an app page fails it
 */
import { test, expect, Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { installContextErrorGuard, launchOfflineBrowser, phoneContextOptions, regtestServiceUrls } from 'ordpool-sdk/e2e';

import { CUBES_URL, openDetails, RENDERABLE_SIDE_IDS } from '../regtest-helpers';

/**
 * The pages and routes of the app that need no wallet and no minted cube: the
 * start page's fixed structure, the FAQ, the wildcard route and the banner's
 * route-driven visibility.
 *
 * The minted gallery, a cube's detail data and the keyboard navigation between
 * cubes need cubes in the index, which cube-navigation.e2e.spec.ts mints and
 * indexes. The presskit is not tested.
 */

let browser: Browser;

test.beforeAll(async () => {
  // No wallet extension, so launchOfflineBrowser instead of launchWalletContext,
  // with the same guarantees: the dead proxy is checked first, nothing but
  // loopback and the regtest stack resolves, and with ORDPOOL_E2E_NET_LOG_DIR
  // set the net log records what the browser sent.
  browser = await launchOfflineBrowser({ name: 'site-routes' });
});

test.afterAll(async () => {
  await browser?.close();
});

/** A fresh context with the browser-error guard, and one page in it. */
async function openPage(): Promise<{ context: BrowserContext; page: Page; guard: ReturnType<typeof installContextErrorGuard>; assertClean: () => void }> {
  const context = await browser.newContext();
  const guard = installContextErrorGuard(context);
  const page = await context.newPage();
  return { context, page, guard, assertClean: () => guard.assertClean() };
}

function url(route: string): string {
  return new URL(route, CUBES_URL).href;
}

test('site-routes: the start page shows the title, the configurator and the banner', async () => {
  const { context, page, assertClean } = await openPage();
  await page.goto(CUBES_URL);

  await expect(page.getByRole('heading', { name: 'Ordinal Cubes', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Craft your cube', exact: true })).toBeVisible();
  // The six side inputs sit behind the "Customize" disclosure, beside the
  // preview and its controls.
  await openDetails(page, 'configurator-advanced');
  for (let side = 1; side <= 6; side++) {
    await expect(page.getByTestId(`cube-side-${side}`)).toBeVisible();
  }
  await expect(page.locator('app-cube-preview')).toBeVisible();
  await expect(page.getByTestId('craft-another-cube')).toBeVisible();
  await expect(page.getByTestId('mint-cta')).toBeVisible();
  await expect(page.locator('app-banner')).toBeVisible();

  // A real link, so the router and a new tab both reach the FAQ.
  const faqLink = page.getByRole('link', { name: /please refer to our FAQ/i });
  await expect(faqLink).toBeVisible();
  await expect(faqLink).toHaveAttribute('href', '/faq');

  assertClean();
  await context.close();
});

test('site-routes: /faq renders its questions without a Hiro link', async () => {
  const { context, page, assertClean } = await openPage();
  await page.goto(url('faq'));

  await expect(page.getByRole('heading', { level: 1, name: 'Frequently Asked Questions' })).toBeVisible();
  await expect(page.getByText(/inscriptions with images/i)).toBeVisible();
  await expect(page.getByRole('link', { name: /Hiro/ })).toHaveCount(0);

  assertClean();
  await context.close();
});

test('site-routes: /collection/<symbol> names the collection and lists its cubes', async () => {
  const { context, page, assertClean } = await openPage();
  // The regtest chain's Magic Eden archive is empty, so no cube there belongs
  // to a collection: the page says so instead of showing an empty grid.
  await page.goto(url('collection/no-such-collection'));

  await expect(page.getByRole('heading', { level: 1, name: 'no-such-collection' })).toBeVisible();
  await expect(page.getByTestId('collection-empty')).toHaveText('No minted cube has all six sides from this collection yet.');
  await expect(page.getByTestId('collection-all-cubes')).toHaveAttribute('href', '/#latest');

  assertClean();
  await context.close();
});

test('site-routes: an unknown route falls through to the start page', async () => {
  const { context, page, assertClean } = await openPage();
  await page.goto(url('this-route-does-not-exist-xyz789'));

  await expect(page.getByRole('heading', { name: 'Ordinal Cubes', exact: true })).toBeVisible();
  await expect(page.getByTestId('page-title')).toBeVisible();

  assertClean();
  await context.close();
});

test('site-routes: the detail route drops the banner the start page shows', async () => {
  const { context, page, assertClean } = await openPage();
  await page.goto(CUBES_URL);
  await expect(page.locator('app-banner')).toBeVisible();

  // The route carries `data: { hideBanner: true }`; which cube it names does not
  // matter for the banner, so a fixture inscribed on this chain stands in.
  await page.goto(url(`inscription/${RENDERABLE_SIDE_IDS[0]}`));
  await expect(page.locator('app-details')).toBeAttached();
  await expect(page.locator('app-banner')).toHaveCount(0);

  assertClean();
  await context.close();
});

/** Well formed, and no transaction on this chain. */
const UNKNOWN_CUBE_ID = `${'ab'.repeat(32)}i0`;

/** Collects each answer to the page under `prefix`: its status and its path. */
function answersTo(page: Page, prefix: string): string[] {
  const seen: string[] = [];
  page.on('response', (r) => {
    const { pathname } = new URL(r.url());
    if (pathname.startsWith(prefix)) seen.push(`${r.status()} ${pathname}`);
  });
  return seen;
}

test('site-routes: a typed inscription number becomes the id ord gives it, and one ord does not know or cannot read stays as typed', async () => {
  const { context, page, guard, assertClean } = await openPage();
  guard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the lookup of a number no inscription has');
  guard.expectBrowserError(/Failed to load resource: the server responded with a status of 400/, 'the lookup of a number ord cannot read');
  const first = await fetch(`${regtestServiceUrls().ordStock}/inscription/0`, { headers: { Accept: 'application/json' } });
  const { id } = await first.json() as { id: string };
  expect(id).toMatch(/^[0-9a-f]{64}i\d+$/);

  const lookups = answersTo(page, '/inscription/');
  await page.goto(CUBES_URL);
  await openDetails(page, 'configurator-advanced');
  await page.getByTestId('cube-side-1').fill('#999999999');
  await page.getByTestId('cube-side-2').fill('99999999999999999999');
  await page.getByTestId('cube-side-3').fill('#0');

  await expect.poll(() => [...lookups].sort()).toEqual([
    '200 /inscription/0', '400 /inscription/99999999999999999999', '404 /inscription/999999999',
  ]);
  await expect(page.getByTestId('cube-side-3')).toHaveValue(id);
  await expect(page.getByTestId('cube-side-1')).toHaveValue('#999999999');
  await expect(page.getByTestId('cube-side-2')).toHaveValue('99999999999999999999');

  assertClean();
  await context.close();
});

test('site-routes: the start page names the block the cubes index has read up to', async () => {
  const { context, page, assertClean } = await openPage();
  const cursor = await (await fetch(url('regtest-cubes-index/cursor.json'))).json() as { lastScannedBlockHeight: number };
  expect(cursor.lastScannedBlockHeight).toBeGreaterThan(0);
  await page.goto(CUBES_URL);
  await expect(page.locator(`a[href="https://ordpool.space/block/${cursor.lastScannedBlockHeight}"]`)).toHaveText(`#${cursor.lastScannedBlockHeight}`);

  assertClean();
  await context.close();
});

test('site-routes: a cube the index does not name says so and offers to retry', async () => {
  const { context, page, assertClean } = await openPage();
  await page.goto(url(`inscription/${UNKNOWN_CUBE_ID}`));
  await expect(page.locator('app-details')).toContainText('Failed to load cube details.');
  await expect(page.locator('app-details').getByRole('button', { name: 'Retry' })).toBeVisible();

  assertClean();
  await context.close();
});

test('site-routes: a cube the index names and ord does not have keeps the dark stage while the page asks again', async () => {
  const { context, page, guard, assertClean } = await openPage();
  guard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the cube content ord does not have');
  // A row as the index writes it, for an inscription this chain does not have: an index ahead of ord.
  await page.route('**/regtest-cubes-index/cubes.json', (route) => route.fulfill({ json: [{
    inscriptionId: UNKNOWN_CUBE_ID, inscriptionNumber: 1, blockHeight: 1, timestamp: 1687527225, contentLength: 557, attributes: [], name: 'Ordinal Cube #0',
  }] }));
  const asked = answersTo(page, `/content/${UNKNOWN_CUBE_ID}`);
  await page.goto(url(`inscription/${UNKNOWN_CUBE_ID}`));
  await expect(page.locator('app-details h3')).toHaveText('Ordinal Cube #0');

  // The first request and eight more, a second apart (MAX_FETCH_RETRIES in toggle-iframe.directive.ts).
  await expect.poll(() => asked.length).toBe(9);
  expect(new Set(asked)).toEqual(new Set([`404 /content/${UNKNOWN_CUBE_ID}`]));
  // The dark stage: the scheme and the stage colours, and nothing on it.
  const srcdoc = await page.locator('app-details iframe[apptoggleiframe]').getAttribute('srcdoc');
  expect(srcdoc).toContain('content="dark"');
  expect(srcdoc).toContain('<body></body>');

  assertClean();
  await context.close();
});

test('site-routes: a title of one long word fits the screen, in the form and on the detail page', async () => {
  const { context, page, guard, assertClean } = await openPage();
  const title = 'W'.repeat(60);
  guard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the cube content ord does not have');
  const fits = async (shown: Locator, where: string) => {
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(shown).toBeVisible();
      const box = await shown.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= width, `the title ${where} at ${width} px`).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `sideways scroll ${where} at ${width} px`).toBe(0);
    }
  };

  await page.goto(CUBES_URL);
  await openDetails(page, 'configurator-advanced');
  await page.getByTestId('cube-title').fill(title);
  await fits(page.locator('app-cube-preview-title cite').getByText(title, { exact: true }), 'in the form');

  // A row as the index writes it, for an inscription this chain does not have.
  await page.route('**/regtest-cubes-index/cubes.json', (route) => route.fulfill({ json: [{
    inscriptionId: UNKNOWN_CUBE_ID, inscriptionNumber: 1, blockHeight: 1, timestamp: 1687527225, contentLength: 557 + title.length,
    attributes: [{ trait_type: 'Title', value: title }], name: `Ordinal Cube #0 (${title})`,
  }] }));
  await page.goto(url(`inscription/${UNKNOWN_CUBE_ID}`));
  await fits(page.locator('app-details').getByRole('heading', { name: `Ordinal Cube #0 (${title})`, exact: true }), 'in the heading of the detail page');
  await fits(page.locator('app-details').getByRole('cell', { name: title, exact: true }), 'in the attributes of the detail page');

  assertClean();
  await context.close();
});

test('site-routes: the quote marks beside a title stay on the screen, however long its last line is', async () => {
  const { context, page, assertClean } = await openPage();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(CUBES_URL);
  await openDetails(page, 'configurator-advanced');
  // One short word more each time, so the last line takes every length from nearly empty to full.
  for (let words = 10; words <= 30; words++) {
    const title = Array(words).fill('cube').join(' ');
    await page.getByTestId('cube-title').fill(title);
    await expect(page.locator('app-cube-preview-title cite')).toHaveText(title);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `sideways scroll with ${words} words`).toBe(0);
  }

  assertClean();
  await context.close();
});

test('site-routes: a tap on the wallet dialog the moment it opens reaches the dialog, twenty times in a row', async () => {
  const context = await browser.newContext(phoneContextOptions('iphone'));
  const guard = installContextErrorGuard(context);
  let spot: { x: number; y: number } | undefined;
  const reached: string[] = [];
  // A new page each time: the first opening is the one a reader taps into.
  for (let i = 0; i < 20; i++) {
    const page = await context.newPage();
    await page.goto(CUBES_URL);
    // The banner's cube runs behind the dialog's first row on a phone.
    await expect(page.locator('app-banner iframe')).toBeVisible();
    await page.evaluate(() => {
      const taps: string[] = [];
      Object.assign(window, { taps });
      document.addEventListener('pointerdown', (e) => {
        taps.push((e.target as Element).closest('[data-testid]')?.getAttribute('data-testid') ?? '');
      }, true);
    });
    await page.getByTestId('wallet-connect-btn').click();
    const row = page.getByTestId('wallet-row-xverse');
    // No wait for the dialog to stand still: a quick reader taps while it still slides in.
    await row.waitFor();
    if (!spot) {
      const box = (await row.boundingBox())!;
      spot = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }
    await page.mouse.click(spot.x, spot.y);
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    reached.push((await page.evaluate(() => (window as unknown as { taps: string[] }).taps))[1]);
    await page.close();
  }
  expect(reached).toEqual(Array(20).fill('wallet-row-xverse'));

  guard.assertClean();
  await context.close();
});

test('site-routes: a clicked cube gets the keyboard, for the key that stops it', async () => {
  const { context, page, assertClean } = await openPage();
  await page.goto(CUBES_URL);
  for (const place of ['app-banner', 'app-cube-preview']) {
    const cube = page.locator(`${place} iframe`);
    await cube.scrollIntoViewIfNeeded();
    await expect(cube, place).toHaveCSS('pointer-events', 'none');
    const box = (await cube.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(cube, place).toBeFocused();
  }

  assertClean();
  await context.close();
});
