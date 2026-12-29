/**
 * @test-kind e2e
 * Real:   cubes app on the Angular dev server (ng serve -c regtest), regtest stack (bitcoind
 *         30, rbitcoin, cat21-ord, stock ord, ordpool-backend); no wallet extension, a
 *         per-run watch-only xpub account
 * Faked:  nothing
 * Proves: a one-address wallet whose only coin carries an inscription off the coin's first
 *         sat, or a rune, keeps the mint button disabled, shows the named-assets warning and a
 *         coin picker naming the seeded asset, and enables only after an explicit pick; after
 *         picking the inscription coin, the coin's other block-start sats are each named once
 *         (the notice for what comes home, one box for what leaves, which the CTA waits for),
 *         and the notice names the inscription that comes home as change in the SDK's words;
 *         a coin whose cat, rare sat or inscription sits on its first sat with nothing else on
 *         it (read from stock ord) is used without a pick, with the SDK's information line and
 *         Mint enabled; an inscription on the coin's last sat goes to the miner as fee, and
 *         after the pick Mint waits for the one box whose statement says so; a coin whose
 *         inscriptions go twelve to the tip address and twelve to the miner is told as counts,
 *         and each count opens the list of its own twelve before the box is ticked, on a
 *         phone too
 */
import { test, expect, Browser, Locator, Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { randomBytes } from '@noble/hashes/utils';
import { environment } from '../../../src/environments/environment.regtest';
import { formatRunePile, keepNumbersOnOneLine, shortenIdentifier } from 'ordpool-sdk';

import {
  blockStartSatsOf,
  whereNamed,
  connectWatchOnly,
  CUBES_URL,
  fillCubeSides,
  openDetails,
  openMintCheckout,
  RENDERABLE_SIDE_IDS,
  stateShots,
  STATE_SHOTS,
} from '../regtest-helpers';
import { assetLinesOutside, identifierBreaks, numberBreaks } from '../form-alignment';
import {
  getOrdInscription,
  getStockOrdOutput,
  makeWatchOnlyTestAccount,
  seedDirtyCoin,
  seedInscribedCoin,
  seedRuneCoin,
  type DirtyCoinAsset,
  mineBlocks,
  rpc,
  waitForEsploraSync,
  installContextErrorGuard,
  launchOfflineBrowser,
  fundOrdStockWallet,
  getStockOrdOutputInscriptions,
  ordStockWalletBatch,
  ordStockWalletReceive,
  postTx,
  sendFromWalletChangeFirst,
  waitForOrdStockSync,
  waitForTxConfirmed,
  writeOrdStockFile,
} from 'ordpool-sdk/e2e';

/**
 * What the reader is TOLD when the only coin that can fund the mint carries
 * something they would lose by spending it.
 *
 * Every other spec here funds with a clean coin, so the guard resolves to
 * `auto` and says nothing, which is the correct silent default and proves
 * nothing about this path. Here the wallet holds a dirty coin and NOTHING
 * ELSE, so the guard has to choose between informing and blocking.
 *
 * Watch-only derives one address and uses it for both payment and ordinals, so
 * `isOneAddressWallet` is true and this is the BLOCKING case: assets and
 * spending money share a lane, an accidental spend is easy and invisible, and
 * the CTA must stay disabled until the reader picks a coin explicitly.
 *
 * The notice case (a wallet with a separate payment address, informed and
 * allowed to proceed) needs an extension wallet and lives with those specs.
 */

const CUBE_SIDE_IDS = RENDERABLE_SIDE_IDS;

/** Covers the ~6 300-sat requirement many times over, so nothing here turns on size. */
const DIRTY_SATS = 300_000;

/**
 * All four classes, which watch-only makes safe to loop: it derives a FRESH
 * account per case, so no case inherits the previous one's coin. The sibling
 * notice spec cannot do this, because Leather's seed is fixed and its address
 * accumulates across runs.
 */
const ASSETS: DirtyCoinAsset[] = ['inscription', 'cat', 'rune', 'rareSat'];

/**
 * Where the blocked case's inscription sits: the coin's middle sat, off the
 * first sat the cube lands on, so the coin is not used without a pick. The
 * commit fills its outputs from the coin's first sat on and the fee takes its
 * last sats, so the middle lies in the change and comes home.
 */
const INSCRIPTION_AT = DIRTY_SATS / 2;

/**
 * The SDK's information line for the landing sat when it carries `asset`
 * (`landing`: the rare sat that first sat is, from stock ord, or null). The
 * words are pinned here, not read from the code under test.
 */
async function landingLine(asset: 'inscription' | 'cat' | 'rareSat', assetId: string, landing: string | null): Promise<string> {
  if (asset === 'rareSat') {
    if (!landing) throw new Error(`stock ord reports no block-start sat on the first sat of the rare-sat coin (${assetId})`);
    return `The new inscription is inscribed on ${landing}. The rare sat is not lost: it stays yours and now carries the new inscription.`;
  }
  if (asset === 'cat') {
    const { number } = await getOrdInscription(assetId);
    if (landing) throw new Error(`the cat coin's first sat is also ${landing}; this spec pins no sentence for a cat on a rare sat`);
    return `The new inscription is inscribed on the sat of Cat #${number}. Cat #${number} is not lost: it stays yours and now also carries the new inscription.`;
  }
  const carried = `a sat that already carries Inscription ${shortenIdentifier(assetId)}`;
  return landing
    ? `The new inscription is inscribed on ${carried}, which is also ${landing}. Both stay yours.`
    : `The new inscription is inscribed on ${carried}. Both stay yours.`;
}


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
  browser = await launchOfflineBrowser({ name: 'funding-warning' });
});

test.afterAll(async () => {
  await browser?.close();
});

/** The computed font family of one element: the identifier face ends in the generic `monospace`. */
const faceOf = (el: Locator): Promise<string> => el.evaluate((node) => getComputedStyle(node).fontFamily);

for (const asset of ASSETS) {
  test(`funding-warning: a one-address wallet whose only coin carries ${asset} is BLOCKED and told why, unless all of it stays on the landing sat`, async () => {
  const account = makeWatchOnlyTestAccount({ seed: randomBytes(32) });
  const address = account.addressAt(0);

  // The ONLY coin. No clean coin anywhere, which is what forces the decision.
  // The inscription sits mid-coin (INSCRIPTION_AT), so it is no landing-sat
  // asset; the case with it on the first sat is its own test below.
  const dirty = asset === 'inscription'
    ? await (async () => {
      const c = await seedInscribedCoin({ address, valueSats: DIRTY_SATS, inscriptionAt: INSCRIPTION_AT });
      return { txid: c.txid, vout: c.vout, value: c.value, assetId: c.inscriptionId };
    })()
    : await seedDirtyCoin({ asset, address, valueSats: DIRTY_SATS });

  // For the rune: the line a reader must see, built from what the stock ord
  // itself reports for this coin (the rune's balance on it, divisibility 2 as
  // seedRuneCoin etches it), so the expectation does not come from the code
  // under test.
  let runeLine = '';
  if (asset === 'rune') {
    const balance = (await getStockOrdOutput(`${dirty.txid}:${dirty.vout}`)).runes?.[dirty.assetId];
    if (!balance) throw new Error(`stock ord reports no ${dirty.assetId} on ${dirty.txid}:${dirty.vout}`);
    expect(balance.divisibility).toBeGreaterThan(0);
    runeLine = `Rune ${dirty.assetId} ${formatRunePile({ amount: BigInt(balance.amount), divisibility: balance.divisibility, symbol: balance.symbol })}`;
  }
  await waitForEsploraSync(mineBlocks(1));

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
  await fillCubeSides(page, CUBE_SIDE_IDS);
  await openMintCheckout(page);

  // A cat or rare sat on the coin's first sat, the one the cube lands on and
  // keeps at this wallet's own address: with nothing else on the coin (stock
  // ord's sat ranges list no other block-start sat) the SDK uses it without a
  // pick, the information line is the whole story, and Mint is enabled.
  const sats = await blockStartSatsOf(`${dirty.txid}:${dirty.vout}`);
  // A seeded cat or rare sat sits on the coin's first sat, a rune on no sat.
  if ((asset === 'cat' || asset === 'rareSat') && sats.others.length === 0) {
    await expect(page.locator('[data-testid="mint-landing-info-line"]')).toHaveText([await landingLine(asset, dirty.assetId, sats.landing)]);
    await expect(page.locator('[data-testid="mint-expert-required"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="mint-asset-notice"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="mint-consents"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="mint-btn"]')).toBeEnabled();
    errorGuard.assertClean();
    await context.close();
    return;
  }

  // The warning, not the notice: this wallet cannot separate the two lanes.
  const warning = page.locator('[data-testid="mint-expert-required"]');
  await expect(warning).toBeVisible();
  await expect(page.locator('[data-testid="mint-asset-notice"]')).toHaveCount(0);
  // Worded for THIS cause: the scan named the asset, and the wallet keeps it on
  // the address that pays. The page passes the SDK's cause through to the
  // warning, so a wrong or fixed cause shows the reader another reason.
  await expect(warning).toHaveAttribute('data-cause', 'named-assets');
  // The SDK's notice for the recommended coin (fundingNoticeView): its heading,
  // and the line saying this wallet keeps everything at one address.
  await expect(warning.getByTestId('mint-expert-required-heading')).toHaveText('Choose a coin for this payment');
  await expect(warning).toContainText(/at one address\./);
  // Its action brings the coin list, which stands open above it, into view.
  await expect(warning.getByTestId('mint-expert-required-choose')).toHaveText('Choose a coin');

  // BLOCKED. The whole point: an asset-bearing coin is never spent by default.
  await expect(page.locator('[data-testid="mint-btn"]')).toBeDisabled();

  // The picker opens itself and offers the coin, so the block is a decision the
  // reader can make rather than a dead end.
  await expect(page.locator('[data-testid="mint-expert-details"]')).toBeVisible();
  if (asset === 'inscription') {
    await stateShots(page, page.locator('[data-testid="mint-expert-details"]'), 'checkout-picker-open');
  }

  // At 320 px, the narrowest screen the form must hold, the open coin list
  // scrolls nowhere sideways, its card names the asset with the identifier in
  // one piece (the card may break before it, never inside it), and no number
  // leaves its unit.
  const coinList = page.getByTestId('mint-expert-details');
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 844 });
  await coinList.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `sideways scroll at 320 px with the ${asset} coin listed`).toBe(0);
  expect(await identifierBreaks(coinList), `an identifier broke at 320 px (${asset})`).toEqual([]);
  expect(await assetLinesOutside(page.getByTestId('mint-checkout')), `an asset line ran out of its box at 320 px (${asset})`).toEqual([]);
  expect(await numberBreaks(coinList), `a number broke from its unit at 320 px (${asset})`).toEqual([]);
  if (asset === 'inscription') {
    // The check itself can fail: an identifier in a column narrower than it,
    // set to break anywhere, is named.
    await coinList.evaluate((el) => {
      const probe = document.createElement('p');
      probe.setAttribute('data-testid', 'identifier-break-probe');
      probe.style.width = '4ch';
      probe.style.wordBreak = 'break-all';
      probe.textContent = 'ab12cd34\u2026ef56ab78i0';
      el.appendChild(probe);
    });
    expect(await identifierBreaks(coinList)).toContainEqual('"ab12cd34\u2026ef56ab78i0" breaks across lines');
    await page.getByTestId('identifier-break-probe').evaluate((el) => el.remove());
  }
  fs.mkdirSync(STATE_SHOTS, { recursive: true });
  await page.screenshot({ path: path.resolve(STATE_SHOTS, `coin-list-${asset}-320.png`) });
  if (viewport) await page.setViewportSize(viewport);

  // Framed so the WARNING and the DISABLED button are in one viewport. A
  // screenshot of the right page scrolled to the wrong place documents nothing,
  // and if the two cannot be seen together that is a finding about the layout
  // rather than about the framing.
  await warning.scrollIntoViewIfNeeded();
  const shot = page.locator('[data-testid="mint-checkout"]');
  if (asset === 'inscription') {
    fs.mkdirSync(STATE_SHOTS, { recursive: true });
    await shot.screenshot({ path: path.resolve(STATE_SHOTS, 'funding-warning-one-address.png') });
    await stateShots(page, warning, 'funding-warning-one-address');
  }

  // Names the SPECIFIC asset, which is the difference between a warning and a
  // useful one. Asserting that "a warning appeared" would pass against a panel
  // describing a different coin, which is exactly the two-source failure the
  // SDK removed by putting the assets on the recommendation.
  // What identifies a coin's contents differs BY CLASS, so assert what that
  // class actually shows rather than forcing one shape on all four.
  //
  // A cat is named by its cat NUMBER, the one a holder knows, linked to its
  // cat page. The number is read here from the regtest cat21-ord, the index
  // the app's scan reads too, so the assertion names THIS cat rather than "a
  // cat", without taking the expected value from the code under test. A fresh
  // chain's first cat is #0, which also keeps the falsy-number trap in view.
  // Both places a reader meets the coin name it the same way: its card in the
  // coin list, and the warning box above the disabled button. A warning that
  // only says "assets" while the list names them would still be no warning.
  const picker = page.locator('[data-testid="mint-expert-details"]');
  for (const [where, box] of [['coin list', picker], ['warning', warning]] as const) {
    if (asset === 'cat') {
      const { number } = await getOrdInscription(dirty.assetId);
      await expect(box).toContainText(`Cat #${number}`);
      await expect(box.locator(`a[href$="/cat/${number}"]`)).toHaveCount(1);
    } else if (asset === 'rune') {
      // The rune and how much of it this coin holds, as ord renders the pile.
      // The amount is read from the stock ord's own /output answer, not from
      // the code under test.
      await expect(box).toContainText(runeLine);
    } else if (asset === 'rareSat') {
      // The SDK's line names rarity and block; the sat number that identifies
      // it is in the title and in the link to its sat page.
      await expect(box).toContainText(/sat from block\u00a0\d+/);
      await expect(box.locator(`a[href$="/sat/${dirty.assetId}"]`)).toHaveCount(1);
      await expect(box.locator(`[title*="sat\u00a0${dirty.assetId}\u00a0from"]`)).toHaveCount(1);
    } else {
      // An inscription id is shortened the family's way (the SDK's
      // shortenIdentifier), the full id in title.
      await expect(box).toContainText(`Inscription ${shortenIdentifier(dirty.assetId)}`);
      await expect(box.locator(`[title="${dirty.assetId}"]`)).toHaveCount(1);
      // The id is what a person compares character by character, so it stands
      // in the monospace face; "Inscription" before it stays in the text face.
      const line = box.locator(`[title="${dirty.assetId}"]`);
      const id = line.locator('[data-role="asset-id"]');
      await expect(id).toHaveText(shortenIdentifier(dirty.assetId));
      expect(await faceOf(id), `the inscription id in the ${where}`).toMatch(/monospace$/);
      expect(await faceOf(line), `the words of the asset line in the ${where}`).not.toMatch(/monospace$/);
    }
  }

  // THE FEE LINE. Per-coin cost is a consequence of picking that coin exactly
  // as its assets are, so it belongs on the card: the SDK's fee line in the
  // family amount shape, and under it the coin's outpoint, the full outpoint
  // in title.
  if (asset === 'inscription') {
    const fee = page.locator('[data-testid^="mint-row-fee-"]').first();
    await expect(fee).toBeVisible();
    await expect(fee).toHaveText(/^Fee\u00a0\d{1,3}(\u00a0\d{3})*\u00a0sats(, including\u00a0\d{1,3}(\u00a0\d{3})*\u00a0sats of change too small to send back)?$/);
    const outpointLine = page.locator('[data-testid^="mint-row-outpoint-"]').first();
    await expect(outpointLine).toHaveText(/^[0-9a-f]{8}…[0-9a-f]{8}:\d+$/);
    await expect(outpointLine).toHaveAttribute('title', /^[0-9a-f]{64}:\d+$/);
    const outpointId = outpointLine.locator('.form-id');
    await expect(outpointId, 'the outpoint on its coin card stands in the identifier face').toHaveText(/^[0-9a-f]{8}…[0-9a-f]{8}:\d+$/);
    expect(await faceOf(outpointId), 'the outpoint on its coin card').toMatch(/monospace$/);
  }

  // The EXPERT state: the reader overrides the block by picking the coin the
  // guard refused. Asserted, not just photographed: after the explicit pick the
  // CTA must become usable, or picking the card is a choice that does nothing.
  if (asset === 'inscription') {
    await page.locator('[data-testid="mint-expert-details"] label.coin-card')
      .filter({ has: page.locator('.coin-card-asset') }).first()
      .locator('input[type="radio"]').check();
    await expect(page.locator('[data-testid="mint-checkout"]')).toContainText(/You picked this coin/i);
    // The coin's other block-start sats (stock ord's sat ranges) are each named
    // once: in the notice when they return home as change, in one box's
    // statement when the build sends them out of the wallet. The box is the
    // last decision; once it is ticked the CTA is usable.
    const named: ('notice' | 'box')[] = [];
    for (const o of sats.others) named.push(await whereNamed(page, o.sentence));
    const home = named.filter((w) => w === 'notice').length;
    if (home < named.length) {
      await expect(page.locator('[data-testid="mint-btn"]')).toBeDisabled();
      await expect(page.locator('input[type="checkbox"][data-testid^="mint-consent-input-"]')).toHaveCount(1);
      await page.getByTestId('mint-consent-input-0').check();
    }
    await expect(page.locator('[data-testid="mint-btn"]')).toBeEnabled();
    // The picked coin is named by outpoint under "Paid from" in Details, the
    // txid shortened in the middle and the full outpoint in title.
    const paidFrom = page.locator('[data-testid="mint-found-funds-source"]');
    await expect(paidFrom).toHaveText(/^[0-9a-f]{8}…[0-9a-f]{8}:\d+$/);
    await expect(paidFrom).toHaveAttribute('title', /^[0-9a-f]{64}:\d+$/);
    // The inscription sits mid-coin, inside the change, so it comes home: the
    // notice names it with the block-start sats that come home too, and says
    // in the SDK's words that they stay the reader's. The first sat, the one
    // the cube lands on, is an information line when it is a rare sat and not
    // mentioned when it is common.
    const notice = page.locator('[data-testid="mint-asset-notice"]');
    await expect(notice.locator('[data-testid="mint-asset-notice-item"]')).toHaveCount(1 + home);
    await expect(notice).toContainText(`Inscription ${shortenIdentifier(dirty.assetId)}`);
    await expect(notice.getByTestId('mint-asset-notice-destination')).toHaveText('They leave the coin and come back to you, so they stay yours.');
    const infoLines = page.locator('[data-testid="mint-landing-info-line"]');
    if (sats.landing) {
      await expect(infoLines).toHaveText([
        `The new inscription is inscribed on ${sats.landing}. The rare sat is not lost: it stays yours and now carries the new inscription.`,
      ]);
    } else {
      await expect(infoLines).toHaveCount(0);
    }
    fs.mkdirSync(STATE_SHOTS, { recursive: true });
    await page.locator('[data-testid="mint-checkout"]').screenshot({
      path: path.resolve(STATE_SHOTS, 'funding-expert-picked.png'),
    });
    await stateShots(page, notice, 'funding-expert-picked');
  }

  // The rune coin picked deliberately: the notice names the rune with the
  // amount this coin holds, the same line as its card.
  if (asset === 'rune') {
    await page.locator('[data-testid="mint-expert-details"] label.coin-card')
      .filter({ has: page.locator('.coin-card-asset') }).first()
      .locator('input[type="radio"]').check();
    const notice = page.getByTestId('mint-asset-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(runeLine);
  }

  // After the inscription pick the coin list is measured; after the rune pick
  // the notice too, which names the rune there on every chain.
  if (asset === 'inscription' || asset === 'rune') {
    const targets: [string, string][] = [['assetLine', '[data-testid="mint-expert-details"] .coin-card-asset']];
    // Measured after the pick: the notice's title, in the box's amber.
    if (asset === 'rune') targets.push(['noticeTitle', '[data-testid="mint-asset-notice"] strong']);
    const contrast = await page.evaluate((targets) => {
      // A measurement is code and can be wrong in the same shape as the thing
      // it measures. This one reads colours as OPAQUE: given rgba() it would
      // ignore the alpha and compute a confident ratio for a colour nobody
      // sees. Rather than composite (which needs the full stack and is its own
      // source of error), refuse to answer, so a translucent layer surfaces as
      // an explicit gap instead of a number that looks fine.
      const lum = (c: string) => {
        const m = c.match(/\d+(\.\d+)?/g)!.map(Number);
        if (m.length > 3 && m[3] < 1) throw new Error(`translucent colour ${c}: this measurement assumes opaque`);
        const [r, g, b] = m.slice(0, 3).map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const groundOf = (el: Element): string => {
        let n: Element | null = el;
        while (n) {
          const bg = getComputedStyle(n).backgroundColor;
          if (bg && !/rgba\(0, 0, 0, 0\)|transparent/.test(bg)) return bg;
          n = n.parentElement;
        }
        return 'rgb(255,255,255)';
      };
      const out: Record<string, unknown> = {};
      for (const [k, sel] of targets) {
        const el = document.querySelector(sel);
        if (!el) { out[k] = 'ABSENT'; continue; }
        const cs = getComputedStyle(el);
        const fg = cs.color;
        const bg = /rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor) ? groundOf(el.parentElement!) : cs.backgroundColor;
        const l1 = lum(fg), l2 = lum(bg);
        out[k] = { text: (el as HTMLElement).innerText.trim().slice(0, 20), fg, bg,
                   ratio: Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2)) };
      }
      return out;
    }, targets);
    // WCAG AA: 4.5:1 for normal text. Asserted, not logged, because the
    // failure mode is a pairing rather than a value: every colour involved is
    // individually valid and only the combination fails, so it survives being
    // looked at. The asset line is the card's one signal that the coin
    // carries something; the notice's title is the first thing the box says.
    for (const [key, m] of Object.entries(contrast as Record<string, { text: string; fg: string; bg: string; ratio: number }>)) {
      expect(
        m.ratio,
        `${key} ("${m.text}") renders ${m.fg} on ${m.bg} at ${m.ratio}:1, under the 4.5:1 AA floor`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  }

  errorGuard.assertClean();
  await context.close();
  });
}

/** A fresh one-address watch-only wallet whose only coin is `seed`'s, with the mint checkout open. */
async function checkoutWithOnlyCoin(seed: (address: string) => Promise<{ txid: string; vout: number; inscriptionId: string }>) {
  const account = makeWatchOnlyTestAccount({ seed: randomBytes(32) });
  const coin = await seed(account.addressAt(0));
  await waitForEsploraSync(mineBlocks(1));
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
  await fillCubeSides(page, CUBE_SIDE_IDS);
  await openMintCheckout(page);
  return { coin, context, errorGuard, page, sats: await blockStartSatsOf(`${coin.txid}:${coin.vout}`) };
}

/**
 * One address for everything, and the inscription on the coin's first sat,
 * the one the cube lands on and keeps at the wallet's own address (HQ
 * CLAUDE.md gate table, the information row): with nothing else on the coin
 * the SDK uses it without a pick and says so in one information line. With
 * another block-start sat on the coin (stock ord's sat ranges) it stays
 * blocked, as every coin with something elsewhere on it does.
 */
test('funding-warning: a one-address wallet whose only coin carries an inscription on its first sat uses it, with the information line', async () => {
  const { coin, context, errorGuard, page, sats } = await checkoutWithOnlyCoin(
    (address) => seedInscribedCoin({ address, valueSats: DIRTY_SATS }),
  );
  if (sats.others.length === 0) {
    await expect(page.locator('[data-testid="mint-landing-info-line"]')).toHaveText([await landingLine('inscription', coin.inscriptionId, sats.landing)]);
    await expect(page.locator('[data-testid="mint-expert-required"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="mint-asset-notice"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="mint-consents"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="mint-btn"]')).toBeEnabled();
    await stateShots(page, page.locator('[data-testid="mint-landing-info"]'), 'funding-one-address-landing');
  } else {
    await expect(page.locator('[data-testid="mint-expert-required"]')).toBeVisible();
    await expect(page.locator('[data-testid="mint-btn"]')).toBeDisabled();
  }
  errorGuard.assertClean();
  await context.close();
});

/**
 * An inscription on the coin's last sat: the commit's fee takes the coin's
 * last sats, so it goes to the miner. After the explicit pick the SDK names it
 * in one box's statement, in its words with every number kept on one line
 * (keepNumbersOnOneLine), and Mint waits for that box.
 */
test('funding-warning: an inscription the fee takes needs its box after the pick, and Mint waits for it', async () => {
  const { coin, context, errorGuard, page, sats } = await checkoutWithOnlyCoin(
    (address) => seedInscribedCoin({ address, valueSats: DIRTY_SATS, inscriptionAt: DIRTY_SATS - 1 }),
  );
  await expect(page.locator('[data-testid="mint-expert-required"]')).toBeVisible();
  await expect(page.locator('[data-testid="mint-btn"]')).toBeDisabled();
  await page.locator('[data-testid="mint-expert-details"] label.coin-card')
    .filter({ has: page.locator('.coin-card-asset') }).first()
    .locator('input[type="radio"]').check();

  const consents = page.locator('[data-testid="mint-consents"]');
  await expect(consents).toBeVisible();
  const statements = await page.locator('[data-testid="mint-consent-statement"]').allTextContents();
  expect(statements).toContain(keepNumbersOnOneLine(`I know that Inscription ${shortenIdentifier(coin.inscriptionId)} goes to the miner as fee and is lost.`));
  // The whole id stands beside the shortened one, before the box.
  await expect(page.locator(`[data-testid="mint-consent-0"] a[title="${coin.inscriptionId}"]`)).toHaveCount(1);
  // The coin's other block-start sats are each named once, in the notice or the same box.
  for (const o of sats.others) await whereNamed(page, o.sentence);
  if (statements.length === 1) {
    await expect(page.getByTestId('mint-consent-intro')).toHaveText(
      `The coin paying for this inscription carries Inscription ${shortenIdentifier(coin.inscriptionId)}, `
      + 'which leaves your wallet with this transaction. Confirm it below to use this coin.',
    );
  }
  await expect(page.locator('input[type="checkbox"][data-testid^="mint-consent-input-"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="mint-btn"]')).toBeDisabled();
  await stateShots(page, consents, 'funding-box-to-miner');

  await page.getByTestId('mint-consent-input-0').check();
  await expect(page.locator('[data-testid="mint-btn"]')).toBeEnabled();
  errorGuard.assertClean();
  await context.close();
});

/**
 * A rune name is joined by "•" and has no break opportunity, so a long one is
 * wider than a coin card at 320 px. The asset line breaks it inside the card
 * (overflow-wrap: anywhere) rather than letting it run out, in the coin list
 * and in the warning above it. The name is etched here: 26 letters, 32
 * characters with the bullets, longer than the 23 a 320 px card holds.
 */
test('funding-warning: a long rune name stays inside its card and the warning at 320 px', async () => {
  const account = makeWatchOnlyTestAccount({ seed: randomBytes(32) });
  const address = account.addressAt(0);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let n = Date.now();
  let suffix = '';
  while (suffix.length < 7) { suffix = alphabet[n % 26] + suffix; n = Math.floor(n / 26); }
  const runeName = `LONG\u2022RUNE\u2022NAME\u2022ON\u2022A\u2022CARD\u2022${suffix}`;
  const rune = await seedRuneCoin({ address, runeName, valueSats: DIRTY_SATS });
  expect(rune.runeName).toBe(runeName);
  await waitForEsploraSync(mineBlocks(1));

  const context = await browser.newContext();
  const errorGuard = installContextErrorGuard(context);
  const page: Page = await context.newPage();
  await page.goto(CUBES_URL, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();
  await connectWatchOnly(page, account.accountExtendedPublicKey);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();
  await openDetails(page, 'configurator-advanced');
  await fillCubeSides(page, CUBE_SIDE_IDS);
  await openMintCheckout(page);

  const coinList = page.getByTestId('mint-expert-details');
  await expect(coinList).toContainText(runeName);
  await expect(page.getByTestId('mint-expert-required')).toContainText(runeName);
  await page.setViewportSize({ width: 320, height: 844 });
  await coinList.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'sideways scroll at 320 px with a long rune name').toBe(0);
  expect(await assetLinesOutside(page.getByTestId('mint-checkout')), 'a long rune name ran out of its box at 320 px').toEqual([]);
  // The probe is only evidence if the name did have to break.
  const nameLines = await coinList.evaluate((el, name) => {
    const range = document.createRange();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.textContent ?? '').indexOf(name);
      if (at < 0) continue;
      range.setStart(node, at);
      range.setEnd(node, at + name.length);
      return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
    }
    return 0;
  }, runeName);
  expect(nameLines, 'the long rune name did not need to break at 320 px').toBeGreaterThan(1);
  fs.mkdirSync(STATE_SHOTS, { recursive: true });
  await page.screenshot({ path: path.resolve(STATE_SHOTS, 'coin-list-long-rune-320.png') });

  errorGuard.assertClean();
  await context.close();
});

/** Inscriptions per destination in the case below: more than the SDK names one by one. */
const PER_DESTINATION = 12;
/** One inscription every this many sats: twelve of them fit into the tip and into the commit fee. */
const SPACING = 60;
/** The rate of the case below: its commit fee is larger than the last twelve inscriptions' span. */
const TWO_DESTINATIONS_FEE_RATE = 20;

/**
 * One coin at `address` with twelve inscriptions from `firstAt` on and twelve
 * on its last sats. ord inscribes both dozens, each on one coin of its own
 * wallet (`shared-output`), and that wallet spends them between plain coins in
 * this order, so ord's first-in-first-out assignment puts every one at its
 * offset. nLockTime 0: 21 would mint a cat on the coin's first sat.
 */
async function seedTwoDozens(address: string, valueSats: number, firstAt: number): Promise<{ outpoint: string; first: string[]; last: string[] }> {
  const wallet = `two-dozens-${process.pid}-${Date.now().toString(36)}`;
  await fundOrdStockWallet(wallet);
  const span = PER_DESTINATION * SPACING;
  const dozen = async (name: string) => {
    const files = Array.from({ length: PER_DESTINATION }, (_, i) => `/tmp/${wallet}-${name}-${i}.txt`);
    files.forEach((file, i) => writeOrdStockFile(file, new TextEncoder().encode(`${name} ${i} of ${wallet}`)));
    const batch = ordStockWalletBatch(wallet, ['mode: shared-output', `postage: ${SPACING}`, 'inscriptions:', ...files.map((f) => `  - file: ${f}`)].join('\n'), 2);
    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
    await waitForOrdStockSync(tip);
    return { txid: batch.reveal, vout: 0, value: span, ids: batch.inscriptions.map((i) => i.id) };
  };
  const plain = async (value: number) => {
    const owner = ordStockWalletReceive(wallet);
    const txid = sendFromWalletChangeFirst(owner, Number((value / 1e8).toFixed(8)));
    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
    // ord's wallet refuses every call while it holds a coin its server has not indexed.
    await waitForOrdStockSync(tip);
    return { txid, vout: 1, value };
  };
  const first = await dozen('first');
  const last = await dozen('last');
  const feeCoin = 100_000;
  const inputs = [await plain(firstAt), first, await plain(valueSats - firstAt - 2 * span), last, await plain(feeCoin)];
  const btcOf = (sats: number) => Number((sats / 1e8).toFixed(8));
  const raw = rpc('createrawtransaction',
    JSON.stringify(inputs.map(({ txid, vout }) => ({ txid, vout }))),
    JSON.stringify([{ [address]: btcOf(valueSats) }, { [ordStockWalletReceive(wallet)]: btcOf(feeCoin - 5_000) }]));
  const signed = JSON.parse(rpc(`-rpcwallet=${wallet}`, 'signrawtransactionwithwallet', raw)) as { hex: string; complete: boolean };
  if (!signed.complete) throw new Error(`seedTwoDozens: ${wallet} could not sign every input`);
  const txid = await postTx(signed.hex);
  const tip = mineBlocks(1);
  await waitForEsploraSync(tip);
  await waitForTxConfirmed(txid);
  await waitForOrdStockSync(tip);
  const outpoint = `${txid}:0`;
  const onCoin = await getStockOrdOutputInscriptions(outpoint);
  if ([...onCoin].sort().join() !== [...first.ids, ...last.ids].sort().join()) {
    throw new Error(`seedTwoDozens: stock ord reports ${onCoin.length} inscriptions on ${outpoint}, not the ${2 * PER_DESTINATION} seeded`);
  }
  return { outpoint, first: first.ids, last: last.ids };
}

/**
 * More than ten assets of one kind are told as a count. Twelve inscriptions
 * leave to the tip address, twelve more to the miner: each statement's count
 * opens the twelve it stands for, separately and before the box is ticked,
 * so nobody confirms the loss of something they cannot look up.
 */
test('funding-warning: twelve inscriptions to the tip and twelve to the miner, each count opens its own list before the box', async () => {
  const account = makeWatchOnlyTestAccount({ seed: randomBytes(32) });
  // The commit's first 546 sats or more stay under the cube; the tip's 1 000 follow, which hold the first dozen.
  const coin = await seedTwoDozens(account.addressAt(0), DIRTY_SATS, 600);

  // Headless Playwright hides every scrollbar; people see them, and the lists
  // rely on theirs.
  const withScrollbars = await launchOfflineBrowser({
    name: 'funding-warning-scrollbars',
    options: { ignoreDefaultArgs: ['--hide-scrollbars'] },
  });
  const context = await withScrollbars.newContext();
  const errorGuard = installContextErrorGuard(context);
  const page: Page = await context.newPage();
  await page.goto(CUBES_URL, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();
  await connectWatchOnly(page, account.accountExtendedPublicKey);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-testid="page-title"]')).toBeVisible();
  await openDetails(page, 'configurator-advanced');
  await fillCubeSides(page, CUBE_SIDE_IDS);
  await openMintCheckout(page);
  await page.getByTestId('cube-fee-rate').fill(String(TWO_DESTINATIONS_FEE_RATE));

  const warning = page.getByTestId('mint-expert-required');
  await expect(warning).toHaveAttribute('data-cause', 'many-assets');
  await expect(page.getByTestId('mint-btn')).toBeDisabled();
  await stateShots(page, warning, 'many-assets-warning');
  await page.locator('[data-testid="mint-expert-details"] label.coin-card input[type="radio"]').first().check();

  const consents = page.getByTestId('mint-consents');
  await expect(consents).toBeVisible();
  const box = page.getByTestId('mint-consent-input-0');
  const statements = [
    { text: `I know that 12 inscriptions on this coin go to an address that is not yours (${environment.haushoppeTipAddress}).`, ids: coin.first },
    { text: 'I know that 12 inscriptions on this coin go to the miner as fee and are lost.', ids: coin.last },
  ];
  for (const { text, ids } of statements) {
    const statement = page.getByTestId('mint-consent-statement').filter({ hasText: text });
    await expect(statement).toHaveCount(1);
    // The list directly under this statement, not another one's.
    const lists = statement.locator('xpath=following-sibling::*[1][self::app-sentence-counts]');
    const count = lists.locator('[data-role="asset-count"]');
    await expect(count).toHaveText('12\u00a0inscriptions');
    await count.click();
    const links = lists.locator('[data-role="asset-items"] a');
    await expect(links).toHaveCount(PER_DESTINATION);
    const titles = await links.evaluateAll((all) => all.map((a) => a.getAttribute('title')));
    expect([...titles].sort(), text).toEqual([...ids].sort());
    // A list too long for its frame shows that it goes on: the page's own
    // 0.6rem scrollbar takes its room beside the entries without a hover. An
    // overlay bar takes none, the browser's own one takes another width.
    const bar = await lists.locator('[data-role="asset-items"]').evaluate((el: HTMLElement) => ({
      cut: el.scrollHeight > el.clientHeight,
      width: el.offsetWidth - el.clientWidth - 2 * parseFloat(getComputedStyle(el).borderLeftWidth),
      styled: 0.6 * parseFloat(getComputedStyle(document.documentElement).fontSize),
    }));
    expect(bar.cut, 'the dozen fits, so this checks nothing').toBe(true);
    expect(Math.abs(bar.width - bar.styled), JSON.stringify(bar)).toBeLessThanOrEqual(1);
  }
  // Reading the lists confirms nothing.
  await expect(box).not.toBeChecked();
  await expect(page.getByTestId('mint-btn')).toBeDisabled();
  await stateShots(page, consents, 'consent-lists-two-destinations');
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 844 });
  expect(await assetLinesOutside(page.getByTestId('mint-checkout')), 'an asset line ran out of its box at 320 px').toEqual([]);
  if (viewport) await page.setViewportSize(viewport);

  await box.check();
  await expect(page.getByTestId('mint-btn')).toBeEnabled();
  errorGuard.assertClean();
  await withScrollbars.close();
});
