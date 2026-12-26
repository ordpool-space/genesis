/**
 * @test-kind e2e
 * Real:   cubes app on the Angular dev server (ng serve -c regtest), regtest stack (bitcoind
 *         30, rbitcoin, cat21-ord, stock ord, ordpool-backend); no wallet extension, a
 *         per-run xpub account (makeWatchOnlyTestAccount, ordpool-sdk) signed offline
 * Faked:  nothing in the round trip; in the reload tests, before the reload, the two answers
 *         that keep the pair off the network (the package submit and the single sends); in the outage
 *         tests the answer to the check of the pair
 * Proves: the watch-only path (paste xpub, download the unsigned PSBT, upload it back signed)
 *         confirms a cube whose ord-indexed body equals getCubeHtml() for the typed sides,
 *         parses back to the typed side ids and the typed title, pays the tip once, and the
 *         mint preview paints dark; with only the commit on the network and the page reloaded, the
 *         stored reveal goes out by itself, confirms and stands in the list; with neither out,
 *         nothing is sent and the pair is kept until the commit is out; a payment the reader sent
 *         from their own wallet, mined or signed differently, gets its reveal too, also when the
 *         check of the pair does not answer; an unknown payment then gives Mint back
 */
import { test, expect, Browser, Page } from '@playwright/test';
import { randomBytes } from '@noble/hashes/utils';
import { Transaction } from '@scure/btc-signer';
import { REPEAT_INSCRIBE } from 'ordpool-sdk';

import {
  fundCommonSats,
  getStockOrdContent,
  makeWatchOnlyTestAccount,
  mineBlocks,
  rpc,
  rpcRawTransaction,
  waitForEsploraSync,
  waitForRelay,
  waitForOrdStockSync,
  waitForTxConfirmed,
  waitForUtxoAt,
  installContextErrorGuard,
  type WatchOnlyTestAccount,
  launchOfflineBrowser,
} from 'ordpool-sdk/e2e';
import {
  connectWatchOnly,
  CUBES_URL,
  downloadUnsignedPsbt,
  expectMintSuccess,
  fillCubeSides,
  expectedRegtestCubeHtml,
  parseRegtestCube,
  openDetails,
  openMintCheckout,
  RENDERABLE_SIDE_IDS,
  expectTipPaid,
  openWalletPopover,
  OWN_PREVIEW_BASE_HREF,
} from '../regtest-helpers';

/**
 * The SECOND way to mint a cube, proven end to end by clicking it.
 *
 * cubes has two mint paths, not one. Seven specs beside this one cover the
 * first: an injected browser wallet signs in its own popup. This covers the
 * other: a watch-only connection, where the reader pastes an account extended
 * public key, the app hands them an unsigned PSBT, they sign it in a wallet
 * this browser never sees (Sparrow, Electrum, Coldcard, a hardware device) and
 * paste the signed one back.
 *
 * It had no click-through coverage at all. `ordpool-sdk` proves the watch-only
 * pipeline three times over on its own regtest stack, which says the SDK works
 * and says nothing about whether this app wires it up: the xpub form, the
 * address the connect derives, the modal that carries the PSBT out and back,
 * and the submit that resumes the mint are all cubes' own code.
 *
 * What stands in for the offline wallet is deliberately NOT the app's code.
 * `makeWatchOnlyTestAccount` derives and signs through `@scure/bip32` and
 * `@scure/btc-signer` directly, not through the connector the app uses, so the
 * address this test funds is an independent answer to the same derivation
 * question the app answers, and step 3 asserts the two agree. If the
 * app ever derives a different address, the mint would silently be funded from
 * a coin the reader does not own, and that assertion is what catches it.
 *
 *   1. Derive a fresh taproot account offline; keep the private half.
 *   2. Fund its receive address (index 0) on regtest.
 *   3. Paste the account tpub into the connect modal; assert the app derives
 *      the same address the coin was sent to.
 *   4. Fill the six sides, open the drawer, click the confirm button.
 *   5. The watch-only modal carries the commit's unsigned PSBT out. Sign it
 *      offline, upload the signed file, submit.
 *   6. Read the commit and reveal txids off the success panel, mine both.
 *   7. Fetch the inscription from stock ord and byte-compare the content
 *      against the exact bytes the preview said it would inscribe.
 *
 * No browser extension is involved, which is the point: the signature comes
 * from outside the browser by construction.
 */

const CUBE_SIDE_IDS = RENDERABLE_SIDE_IDS;
/**
 * In BTC, because that is what `fundCommonSats` takes. Worth stating: the
 * parameter is a number either way, so passing sats compiles and funds the
 * address with two hundred thousand bitcoin, which regtest will cheerfully
 * refuse in a way that looks like a wallet bug.
 */
/**
 * The one field a person types that the chain stores back, so it carries every
 * shape that is known to survive a generator and still arrive wrong:
 *
 * - `$$` and `$&`, the SILENT substitution patterns of `String.replace`. They
 *   corrupt the title while leaving a structurally valid cube, so they reach
 *   the chain and are paid for.
 * - `&`, `<`, `>`, `"`, the four characters `escapeCubeTitle` encodes and
 *   `parseCube` decodes. Asymmetry between those two maps is invisible to any
 *   assertion that does not start from typed input.
 * - `&lt;` written out literally, which must come back as those four
 *   characters and not as `<`. It is the case that forces `&amp;` to decode
 *   last, and the one a sequential-replace implementation gets wrong.
 * - Non-ASCII (`café`, an emoji), which passes through unescaped and dies to
 *   byte-vs-character length handling rather than to escaping.
 *
 * `$'` is deliberately absent. It splices the rest of the template into the
 * title, which breaks `parseCube`, trips the Warning sentinel and refuses the
 * mint: unpleasant, but loud, and it would fail this spec at its own setup
 * rather than at the assertion that matters.
 *
 * This is the one thing the byte comparison below CANNOT catch on its own. It
 * compares the chain against `getCubeHtml`, which is the app's own generator,
 * so a bug inside that function corrupts both sides equally and they agree. A
 * dollar sign in a title did exactly that, and shipped: "Worth $$$" was
 * inscribed as "Worth $$". The guard that works is the round-trip below, which
 * compares the chain against what was TYPED into the form.
 */
const CUBE_TITLE = 'Worth $$$ & A $& B <b> "q" &lt; café 🧊';

const FUND_AMOUNT_BTC = 0.002;
const FUND_SATS = 200_000;

let browser: Browser;
let cubes: Page;

/** The offline wallet. Its private half never reaches the browser. */
let offline: WatchOnlyTestAccount;
let fundedAddress: string;

// Assigned when the page is created (below); the assertion is in the test
// body, a different scope from the setup that installs it.
let errorGuard: ReturnType<typeof installContextErrorGuard>;

/**
 * Mean luminance of a PNG screenshot, 0 (black) to 255 (white).
 *
 * Decoded without an image library: a Playwright screenshot is a PNG, and
 * sampling it needs pixels. `sharp` is not a dependency here and adding one to
 * read brightness would be the heavier answer, so the bytes are averaged
 * through the browser instead, which already has a decoder.
 */
async function meanLuminanceInPage(page: Page, pngBase64: string): Promise<number> {
  return page.evaluate(async (b64: string) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    }
    return sum / (data.length / 4);
  }, pngBase64);
}



test.beforeAll(async () => {
  const tip = Number(rpc('getblockcount').trim());
  if (tip < 101) {
    throw new Error(`regtest tip is ${tip} (<101). Run: bash e2e/regtest/regtest-bootstrap.sh`);
  }

  // A fresh account every run: nothing is pinned to a committed key, and a
  // leftover UTXO from a previous run cannot make a broken derivation pass.
  offline = makeWatchOnlyTestAccount({ seed: randomBytes(32) });
  fundedAddress = offline.addressAt(0);

  // No wallet extension, so launchOfflineBrowser instead of launchWalletContext,
  // with the same guarantees: the dead proxy is checked first, nothing but
  // loopback and the regtest stack resolves, and with ORDPOOL_E2E_NET_LOG_DIR
  // set the net log records what the browser sent.
  browser = await launchOfflineBrowser({ name: 'watchonly', headless: false });
  const context = await browser.newContext();
  // Fails the test on any console.error or uncaught exception from a page of this context.
  errorGuard = installContextErrorGuard(context);
  cubes = await context.newPage();
});

test.afterAll(async () => {
  await browser?.close();
});

test('watchonly: mint a cube by pasting an xpub → sign the PSBT offline → paste it back → ord indexes the HTML byte-for-byte', async () => {
  // ─── Step 1: fund the offline wallet's receive address ─────────
  // fundCommonSats, not a raw coinbase: a block's first sat reads as an
  // uncommon rare sat, which correctly forces expert mode and would take this
  // test somewhere it is not trying to go.
  await fundCommonSats(fundedAddress, FUND_AMOUNT_BTC);
  await waitForUtxoAt(fundedAddress, FUND_SATS);

  // ─── Step 2: connect watch-only, through the real form ─────────
  await cubes.goto(CUBES_URL);
  await expect(cubes.locator('[data-testid="page-title"]')).toBeVisible();

  await connectWatchOnly(cubes, offline.accountExtendedPublicKey);

  // ─── Step 3: the app's derivation must equal the offline one ───
  // The load-bearing assertion of this spec. If these disagree, the app is
  // watching an address the reader does not control.
  // The trigger carries a SHORTENED address, so the full one is read from the
  // popover it opens. Both addresses are asserted: a watch-only taproot account
  // is single-address by construction, and if the app ever derived a different
  // one for either role, a mint would be funded from, or land on, a coin the
  // reader does not control.
  await openWalletPopover(cubes);
  const paymentLocator = cubes.locator('[data-testid="wallet-popover-payment-address"]');
  const ordinalsLocator = cubes.locator('[data-testid="wallet-popover-ordinals-address"]');
  // The popover renders after the click, so read only once it is on screen.
  // Without the wait, textContent returns '' and the comparison fails on an
  // empty string, which reads like a derivation mismatch and is not one.
  await expect(paymentLocator).toBeVisible();
  await expect(ordinalsLocator).toBeVisible();
  // The VISIBLE text is elided in the middle for width ("bcrt1p…l6dj"), so the
  // comparison reads the title, which carries the address in full. Comparing
  // the elided form would pass on any address sharing six characters at each
  // end, which is exactly the kind of assertion that looks strict and is not.
  const paymentAddress = (await paymentLocator.getAttribute('title'))?.trim();
  const ordinalsAddress = (await ordinalsLocator.getAttribute('title'))?.trim();
  expect(paymentAddress).toBe(fundedAddress);
  expect(ordinalsAddress).toBe(fundedAddress);
  await cubes.keyboard.press('Escape');

  // ─── Step 4: fill the form and open the drawer ─────────────────
  await cubes.reload();
  await expect(cubes.locator('[data-testid="page-title"]')).toBeVisible();
  // Same helper the seven wallet specs use: a <details> is opened by setting
  // its `open` property, because clicking the summary is subject to the
  // element being scrolled into view and not covered, and this one sits below
  // a live preview whose height changes while the page settles.
  await openDetails(cubes, 'configurator-advanced');
  await fillCubeSides(cubes, CUBE_SIDE_IDS);
  await cubes.locator('[data-testid="cube-title"]').fill(CUBE_TITLE);

  await openMintCheckout(cubes);

  const mintBtn = cubes.locator('[data-testid="mint-btn"]');
  await expect(mintBtn).toBeEnabled();

  // The exact bytes this form will inscribe. `getCubeHtml` is the pure
  // function the component encodes as the inscription body, so this is an
  // independent statement of what the on-chain content must be, made before
  // anything is signed.
  const expectedCubeHtml = expectedRegtestCubeHtml({
    inscriptionIds: {
      inscriptionId1: CUBE_SIDE_IDS[0],
      inscriptionId2: CUBE_SIDE_IDS[1],
      inscriptionId3: CUBE_SIDE_IDS[2],
      inscriptionId4: CUBE_SIDE_IDS[3],
      inscriptionId5: CUBE_SIDE_IDS[4],
      inscriptionId6: CUBE_SIDE_IDS[5],
    },
    title: CUBE_TITLE,
    rotationSpeedX: '',
    rotationSpeedY: '',
    colorPane: '',
    bgColor1: '',
    bgColor2: '',
  });
  expect(expectedCubeHtml).toContain('cubes.haushoppe.art');

  // Once the payment is handed out the page asks the node about it.
  errorGuard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the lookup of the handed out payment before it is sent');
  await mintBtn.click();

  // ─── Step 5: the PSBT goes out, gets signed offline, comes back ─
  const unsignedPsbt = await downloadUnsignedPsbt(cubes);

  // The offline wallet's half: parse, sign input 0 key-path, re-serialise.
  // None of it is the app's code, which is the whole point of the path.
  const signedPsbt = offline.signExportedPsbt(unsignedPsbt);
  expect(signedPsbt).not.toBe(unsignedPsbt);

  const choosing = cubes.waitForEvent('filechooser');
  await cubes.getByTestId('watch-only-upload').click();
  await (await choosing).setFiles({ name: 'signed.psbt', mimeType: 'application/octet-stream', buffer: Buffer.from(signedPsbt, 'base64') });
  await expect(cubes.getByTestId('watch-only-signed-psbt')).toHaveValue(signedPsbt);
  await cubes.locator('[data-testid="watch-only-submit"]').click();

  // ─── Step 6: the mint resumes and broadcasts ───────────────────
  await expectMintSuccess(cubes);
  const commitTxId = (await cubes.locator('[data-testid="mint-commit-txid"]').textContent())?.trim() ?? '';
  const revealTxId = (await cubes.locator('[data-testid="mint-reveal-txid"]').getAttribute('aria-label'))?.trim() ?? '';
  expect(commitTxId).toMatch(/^[0-9a-f]{64}$/);
  expect(revealTxId).toMatch(/^[0-9a-f]{64}$/);

  // ─── Step 6b: the success preview actually paints ──────────────
  //
  // What is and is not provable here, stated plainly so nobody reads more
  // into a green than it carries.
  //
  // PROVEN: the iframe's document loads and paints its dark stage. That is
  // the srcdoc mechanism this app calls load-bearing (see CLAUDE.md, "Cube
  // iframes"), and the regression it guards against was a white flash, so
  // the measurement is the same one that rule demands: sample the rendered
  // pixels rather than trust an attribute.
  //
  // NOT PROVABLE ON REGTEST: a painted CUBE. The renderer is itself a
  // MAINNET inscription, loaded through the document's base href, which on
  // this chain resolves to the regtest content host and 404s. So no spec
  // here can assert that a cube appears, and one claiming to would be
  // asserting the stage and calling it the cube.
  const preview = cubes.locator('[data-testid="mint-success-preview"]');
  // Waits for the cube document's BASE, not for the dark meta: the placeholder
  // document carries that same meta by design, and the cube document then
  // replaces the iframe element, so a wait on the meta is met by a placeholder
  // that is about to be swapped out and the box read below finds nothing.
  // The iframe loads its bytes on intersection, so the success panel around it
  // is scrolled in first. The panel, not the iframe: the iframe element is
  // replaced when the cube document arrives, and a scroll that resolved the
  // old element fails on a detached node.
  await cubes.locator('[data-testid="mint-success"]').scrollIntoViewIfNeeded();
  await expect(preview).toHaveAttribute('srcdoc', OWN_PREVIEW_BASE_HREF);
  await expect(preview).toHaveAttribute('srcdoc', /<meta name="color-scheme" content="dark">/);
  await expect(preview).toBeVisible();

  const box = await preview.boundingBox();
  expect(box, 'the preview must have a rendered box, not zero height').toBeTruthy();
  const shot = await preview.screenshot();
  const luminance = await meanLuminanceInPage(cubes, shot.toString('base64'));
  // A blank or white frame reads near 255; the dark stage sits far below it.
  // The window this catches is real: the frame was white for seconds before
  // the srcdoc mechanism existed.
  expect(luminance, `preview mean luminance was ${luminance}`).toBeLessThan(120);
  expect(luminance, 'a fully black box would mean nothing painted at all').toBeGreaterThan(0);

  // ─── Step 7: both confirm, ord indexes, bytes match ────────────
  await waitForEsploraSync(mineBlocks(1));
  const commitTx = await waitForTxConfirmed(commitTxId);
  await waitForEsploraSync(mineBlocks(1));
  const revealTx = await waitForTxConfirmed(revealTxId);
  expect(revealTx.status.block_hash).toBeTruthy();

  expectTipPaid(commitTx, revealTx);

  await waitForOrdStockSync(Number(rpc('getblockcount').trim()));
  const { bytes, contentType } = await getStockOrdContent(`${revealTxId}i0`);
  expect(contentType).toBe('text/html;charset=utf-8');

  const onChainHtml = new TextDecoder().decode(bytes);
  expect(onChainHtml).toBe(expectedCubeHtml);

  // The parser the gallery uses must read the on-chain bytes back as the same
  // six sides the form was filled with.
  const parsed = parseRegtestCube(onChainHtml);
  expect(parsed).toBeTruthy();
  const parsedSides = parsed!
    .filter((t) => /^Side \d$/.test(t.trait_type))
    .sort((a, b) => a.trait_type.localeCompare(b.trait_type))
    .map((t) => t.value);
  expect(parsedSides).toEqual(CUBE_SIDE_IDS);

  // The independent half. Everything above compares the chain against the
  // app's own generator, so a bug inside it agrees with itself. This compares
  // the chain against the string a person typed, decoded by a different
  // function, and it is the assertion that a dollar sign in a title would have
  // failed before today's fix.
  const parsedTitle = parsed!.find((t) => t.trait_type === 'Title')?.value;
  expect(parsedTitle).toBe(CUBE_TITLE);

  errorGuard.assertClean();
});

/** The page's own lookup, answered by rbitcoin through the dev server's proxy. */
const txLookup = async (page: Page, txid: string) => (await page.request.get(`${CUBES_URL}api/tx/${txid}`)).status();
/** What bitcoind holds, once it knows everything rbitcoin has accepted: "not in there" then means nobody sent it. */
const mempool = () => { waitForRelay(); return JSON.parse(rpc('getrawmempool')) as string[]; };

/** A fresh funded account on a page of its own, one click on Mint away from its signing window. */
async function readyToMint(coins = 1) {
  errorGuard.resetPerTest();
  const account = makeWatchOnlyTestAccount({ seed: randomBytes(32) });
  // Each coin has a value of its own, so the wait sees every one of them.
  for (const sats of Array.from({ length: coins }, (_, i) => FUND_SATS + i * 10_000)) {
    await fundCommonSats(account.addressAt(0), sats / 100_000_000);
    await waitForUtxoAt(account.addressAt(0), sats);
  }

  const context = await browser.newContext();
  const guard = installContextErrorGuard(context);
  const page = await context.newPage();
  await page.goto(CUBES_URL);
  await connectWatchOnly(page, account.accountExtendedPublicKey);
  await openDetails(page, 'configurator-advanced');
  await fillCubeSides(page, CUBE_SIDE_IDS);
  await openMintCheckout(page);
  return { account, context, guard, page };
}

const NOT_CONFIRMED_YET = 'A transaction you sent from this page is not confirmed yet, and your other coins do not cover this one. Wait for the next block, then try again.';

interface SentMint { commitTxId: string; revealTxId: string; spends: string[]; change: string[] }

/** Clicks Mint, signs offline and waits until both transactions are in the mempool. */
async function signAndSend(page: Page, account: WatchOnlyTestAccount): Promise<SentMint> {
  await expect(page.getByTestId('mint-btn')).toBeEnabled();
  await page.getByTestId('mint-btn').click();
  await page.getByTestId('watch-only-signed-psbt').fill(account.signExportedPsbt(await downloadUnsignedPsbt(page)));
  await page.getByTestId('watch-only-submit').click();
  await expectMintSuccess(page);
  const commitTxId = (await page.getByTestId('mint-commit-txid').textContent())!.trim();
  const revealTxId = (await page.getByTestId('mint-reveal-txid').getAttribute('aria-label'))!.trim();
  await expect.poll(mempool).toEqual(expect.arrayContaining([commitTxId, revealTxId]));
  const commit = rpcRawTransaction(commitTxId);
  return {
    commitTxId, revealTxId,
    spends: commit.vin.map((i) => `${i.txid}:${i.vout}`),
    change: commit.vout.filter((o) => o.scriptPubKey.address === account.addressAt(0)).map((o) => `${commitTxId}:${o.n}`),
  };
}

/** From the success panel to a checkout for the next cube, at the given rate. */
async function nextCheckout(page: Page, feeRate: string): Promise<void> {
  // The signing window takes every click until it has faded out.
  await expect(page.locator('ngb-modal-window')).toHaveCount(0);
  await page.getByTestId('mint-another').click();
  await openDetails(page, 'configurator-advanced');
  await fillCubeSides(page, CUBE_SIDE_IDS);
  await openMintCheckout(page);
  await page.getByTestId('cube-fee-rate').fill(feeRate);
}

/** Every transaction of both mints confirms, and ord has both cubes. */
async function expectBothCubes(mints: SentMint[]): Promise<void> {
  await waitForEsploraSync(mineBlocks(1));
  for (const { commitTxId, revealTxId } of mints) expectTipPaid(await waitForTxConfirmed(commitTxId), await waitForTxConfirmed(revealTxId));
  await waitForOrdStockSync(Number(rpc('getblockcount').trim()));
  expect(new Set(mints.map((m) => m.revealTxId)).size).toBe(2);
  for (const { revealTxId } of mints) {
    const parsed = parseRegtestCube(new TextDecoder().decode((await getStockOrdContent(`${revealTxId}i0`)).bytes));
    expect(parsed!.filter((t) => /^Side \d$/.test(t.trait_type)).map((t) => t.value).sort()).toEqual([...CUBE_SIDE_IDS].sort());
  }
}

/**
 * A cube minted up to the first send, which `onPackage` answers for the node;
 * the page's other sends end without an answer, so it holds a signed pair and
 * lists the mint as open. Afterwards every request reaches the real services again.
 * With `leave` the page is gone by then: a page that finds the commit sends the reveal at once.
 */
async function mintHeldBack(onPackage: (commitHex: string) => void, { leave = false, coins = 1 } = {}) {
  const { account, context, guard, page } = await readyToMint(coins);

  let pair: string[] = [];
  await page.route('**/api/txs/package', async (route) => {
    pair = route.request().postDataJSON() as string[];
    onPackage(pair[0]);
    await route.fulfill({ status: 502, body: 'no answer' });
  });
  await page.route('**/api/tx', (route) => route.fulfill({ status: 502, body: 'no answer' }));
  guard.expectBrowserError(/Failed to load resource: the server responded with a status of 502/, 'the sends this test leaves unanswered');
  guard.expectBrowserError(/\[cubes\] mint failed/, 'the mint whose sends this test holds back');

  await expect(page.getByTestId('mint-btn')).toBeEnabled();
  await page.getByTestId('mint-btn').click();
  await page.getByTestId('watch-only-signed-psbt').fill(account.signExportedPsbt(await downloadUnsignedPsbt(page)));
  const gaveUp = page.waitForEvent('console', (message) => message.text().includes('[cubes] mint failed'));
  await page.getByTestId('watch-only-submit').click();
  await expect.poll(() => pair.length, { message: 'the page sends the signed pair' }).toBe(2);
  const [commitTxId, revealTxId] = pair.map((raw) => (JSON.parse(rpc('decoderawtransaction', raw)) as { txid: string }).txid);

  // The page tries each transaction on its own after the package. The routes
  // stay until it has given up, or its last tries reach the real node.
  await gaveUp;
  // A row, not a tile: the page has asked the node about this mint and got its answer.
  await expect(listedMint(page, revealTxId).locator('[data-role="sentence"]')).toBeVisible();
  if (leave) await page.goto('about:blank');
  await page.unrouteAll();
  guard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the lookup of a transaction the network does not have');
  return { account, context, guard, page, commitHex: pair[0], commitTxId, revealTxId };
}

/** The same cube again while the first payment may be out: Mint is off until the reader ticks the box under the warning. */
async function confirmRepeat(page: Page): Promise<void> {
  await expect(page.getByTestId('mint-repeat-warning')).toHaveText(REPEAT_INSCRIBE.cube.warning);
  await expect(page.getByTestId('mint-btn')).toBeDisabled();
  await page.getByTestId('mint-repeat-input').check();
  await expect(page.getByTestId('mint-btn')).toBeEnabled();
}

/** The mint in "Your past mints", tile or row. */
const listedMint = (page: Page, revealTxId: string) => page.locator(`[data-testid="my-cube"][data-reveal="${revealTxId}"]`);

/** What the page keeps about its mints, and what it kept under the key before. */
const keptMints = (page: Page) => page.evaluate(() => ['cube_wallet_history_regtest', 'cube_signed_reveals_regtest'].map((key) =>
  (JSON.parse(localStorage.getItem(key) ?? '[]') as { status: string; commit: { txid: string }; reveal: { txid: string } }[])
    .map((r) => [r.status, r.commit.txid, r.reveal.txid])));

/** The page has sent the reveal by itself: it confirms as the cube that was asked for, and stands in the list. */
async function expectSentAndConfirmed(page: Page, commitTxId: string, revealTxId: string): Promise<void> {
  await expect.poll(mempool).toContain(revealTxId);
  const listed = listedMint(page, revealTxId);
  await expect(listed.getByTestId('my-cube-status-waiting')).toHaveText('Waiting for a block');

  await waitForEsploraSync(mineBlocks(1));
  const revealTx = await waitForTxConfirmed(revealTxId);
  expectTipPaid(await waitForTxConfirmed(commitTxId), revealTx);
  await waitForOrdStockSync(Number(rpc('getblockcount').trim()));
  const parsed = parseRegtestCube(new TextDecoder().decode((await getStockOrdContent(`${revealTxId}i0`)).bytes));
  expect(parsed!.filter((t) => /^Side \d$/.test(t.trait_type)).map((t) => t.value).sort()).toEqual([...CUBE_SIDE_IDS].sort());

  await page.reload();
  // The first look may come before the page has counted the block. It looks again every 30 seconds.
  await expect(listed.getByTestId('my-cube-status-done')).toHaveText('Confirmed', { timeout: 60_000 });
  await expect(listed.locator('[data-role="block"]')).toHaveText(`block ${revealTx.status.block_height}`);
}

test('watchonly: the commit is out, the reveal is not, the page is opened again → the stored reveal goes out, confirms and stands in the list', async () => {
  // The node takes the commit and never hears of the reveal.
  const { context, guard, page, commitTxId, revealTxId } = await mintHeldBack((commitHex) => rpc('sendrawtransaction', commitHex), { leave: true });
  expect(mempool()).toContain(commitTxId);
  expect(mempool()).not.toContain(revealTxId);
  // rbitcoin has to know the commit, or the page rightly finds neither.
  await expect.poll(() => txLookup(page, commitTxId)).toBe(200);

  // The page comes back without everything it held in memory.
  await page.goto(CUBES_URL);
  await expectSentAndConfirmed(page, commitTxId, revealTxId);
  guard.assertClean();
  await context.close();
});

test('watchonly: neither transaction is out, the page is reloaded → nothing is sent and the pair is kept; once the commit is out, the reveal follows', async () => {
  const { context, guard, page, commitHex, commitTxId, revealTxId } = await mintHeldBack(() => undefined);
  expect(await Promise.all([commitTxId, revealTxId].map((txid) => txLookup(page, txid)))).toEqual([404, 404]);

  const sends: string[] = [];
  const askedAbout: string[][] = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !/\/api\/tx/.test(request.url())) return;
    // `/txs/test` asks what the node would say and sends nothing.
    if (request.url().endsWith('/api/txs/test')) askedAbout.push(request.postDataJSON() as string[]);
    else sends.push(request.url());
  });
  await page.reload();
  // The page has looked and settled: its own record says that the network has neither.
  await expect.poll(() => keptMints(page)).toEqual([[['commit-missing', commitTxId, revealTxId]], []]);
  await expect(listedMint(page, revealTxId).locator('[data-role="action"]')).toHaveText('Send again');
  expect(sends).toEqual([]);
  // "Not found" stands there only after the node itself was asked about the payment.
  expect(askedAbout[0]).toEqual([commitHex]);
  expect(mempool()).not.toContain(commitTxId);
  expect(mempool()).not.toContain(revealTxId);

  // Sent from somewhere else after all, the commit finds its reveal still here.
  rpc('sendrawtransaction', commitHex);
  await expect.poll(() => txLookup(page, commitTxId)).toBe(200);
  await page.reload();
  await expectSentAndConfirmed(page, commitTxId, revealTxId);
  expect(sends).toHaveLength(1);
  guard.assertClean();
  await context.close();
});

/**
 * The payment goes out from the reader's own wallet, and only then does its
 * signed PSBT come back to the page. Each signing makes a signature of its
 * own, so what the page gets is the same payment signed a second time.
 */
for (const [where, answers] of [
  ['in a block', ['txn-already-known', 'bad-txns-inputs-missingorspent', 'missing-inputs']],
  ['in the mempool, signed differently', ['txn-same-nonwitness-data-in-mempool']],
] as const) {
  test(`watchonly: the payment was sent from the own wallet and is ${where} → the page keeps the reveal, sends it, and it confirms`, async () => {
    const { account, context, guard, page } = await readyToMint();
    guard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the lookup of the handed out payment before it is sent');

    await expect(page.getByTestId('mint-btn')).toBeEnabled();
    await page.getByTestId('mint-btn').click();
    const unsigned = await downloadUnsignedPsbt(page);
    const own = Transaction.fromPSBT(Buffer.from(account.signExportedPsbt(unsigned), 'base64'));
    own.finalize();
    const commitTxId = rpc('sendrawtransaction', own.hex);
    if (where === 'in a block') await waitForEsploraSync(mineBlocks(1));
    await expect.poll(() => txLookup(page, commitTxId)).toBe(200);

    const checked = page.waitForResponse('**/api/txs/test');
    await page.getByTestId('watch-only-signed-psbt').fill(account.signExportedPsbt(unsigned));
    await page.getByTestId('watch-only-submit').click();
    const response = await checked;
    const pair = response.request().postDataJSON() as string[];
    expect(pair[0]).not.toBe(own.hex);
    const [payment] = await response.json() as { txid: string; allowed: boolean; 'reject-reason': string }[];
    expect([payment.txid, payment.allowed]).toEqual([commitTxId, false]);
    expect(answers).toContain(payment['reject-reason']);

    await expectMintSuccess(page);
    await expect(page.getByTestId('mint-error')).toHaveCount(0);
    const revealTxId = (JSON.parse(rpc('decoderawtransaction', pair[1])) as { txid: string }).txid;
    await expectSentAndConfirmed(page, commitTxId, revealTxId);
    guard.assertClean();
    await context.close();
  });
}

/** Mint with the check of the pair cut off; `own` sends the payment from the reader's own wallet first. */
async function mintUnchecked(own: boolean) {
  const { account, context, guard, page } = await readyToMint();
  guard.expectBrowserError(/Failed to load resource: the server responded with a status of 502/, 'the check this test leaves unanswered');
  guard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the lookup of a transaction the network does not have');
  guard.expectBrowserError(/\[cubes\] mint failed \(package-check-unavailable\)/, 'the mint whose check this test cuts off');
  let pair: string[] = [];
  await page.route('**/api/txs/test', (route) => {
    pair = route.request().postDataJSON() as string[];
    return route.fulfill({ status: 502, body: 'no answer' });
  });

  await expect(page.getByTestId('mint-btn')).toBeEnabled();
  await page.getByTestId('mint-btn').click();
  const signed = account.signExportedPsbt(await downloadUnsignedPsbt(page));
  if (own) {
    const payment = Transaction.fromPSBT(Buffer.from(signed, 'base64'));
    payment.finalize();
    const txid = rpc('sendrawtransaction', payment.hex);
    await expect.poll(() => txLookup(page, txid)).toBe(200);
  }
  await page.getByTestId('watch-only-signed-psbt').fill(signed);
  await page.getByTestId('watch-only-submit').click();
  await expect.poll(() => pair.length).toBe(2);
  const [commitTxId, revealTxId] = pair.map((raw) => (JSON.parse(rpc('decoderawtransaction', raw)) as { txid: string }).txid);
  return { context, guard, page, commitTxId, revealTxId };
}

test('watchonly: the check does not answer and the payment was sent from the own wallet → the reveal follows and confirms', async () => {
  const { context, guard, page, commitTxId, revealTxId } = await mintUnchecked(true);
  await expect(page.getByTestId('mint-went-out')).toHaveText('Your inscription was sent. Waiting for it to be confirmed in a block.');
  await expect(page.getByTestId('mint-btn')).toBeDisabled();
  await expectSentAndConfirmed(page, commitTxId, revealTxId);
  guard.assertClean();
  await context.close();
});

test('watchonly: the check does not answer and the network does not know the payment → nothing is sent, Mint is back after "Start over" and the tick, and the export can be discarded', async () => {
  const { context, guard, page, commitTxId, revealTxId } = await mintUnchecked(false);
  await expect(page.getByTestId('mint-error-message')).toContainText('The network could not be reached to check the transactions.');
  await expect(page.getByTestId('mint-btn')).toBeDisabled();
  await page.getByTestId('mint-start-over').click();
  await confirmRepeat(page);
  expect(mempool()).not.toContain(commitTxId);
  expect(mempool()).not.toContain(revealTxId);

  const row = listedMint(page, revealTxId);
  await expect(row.locator('.past-mint-status')).toHaveText('Exported');
  // The cube is drawn from the kept transaction, no node has it. Its document
  // reaches neither the page around it nor what that page stores.
  await row.scrollIntoViewIfNeeded();
  await expect(row.locator('iframe')).toHaveAttribute('srcdoc', new RegExp(`${CUBE_SIDE_IDS[0]}`));
  const frame = await (await row.locator('iframe').elementHandle())!.contentFrame();
  expect(await frame!.evaluate(() => {
    const refused = (reach: () => unknown) => { try { reach(); return 'reached'; } catch (err) { return (err as DOMException).name; } };
    return [refused(() => localStorage.length), refused(() => parent.document.title), refused(() => parent.location.href), document.referrer, location.href];
  })).toEqual(['SecurityError', 'SecurityError', 'SecurityError', '', 'about:srcdoc']);

  await row.locator('[data-role="action"]').click();
  await expect(row.locator('[data-role="discard-no"]')).toBeFocused();
  await page.keyboard.press('Escape');
  expect(await keptMints(page)).toEqual([[['exported', commitTxId, revealTxId]], []]);
  await row.locator('[data-role="action"]').click();
  await row.locator('[data-role="discard-yes"]').click();
  await expect(row).toHaveCount(0);
  expect(await keptMints(page)).toEqual([[], []]);
  guard.assertClean();
  await context.close();
});

test('watchonly: neither transaction is out → "Send again" sends the same two transactions, and they confirm', async () => {
  const { context, guard, page, commitTxId, revealTxId } = await mintHeldBack(() => undefined);
  await listedMint(page, revealTxId).locator('[data-role="action"]').click();
  await expect.poll(mempool).toContain(commitTxId);
  await expectSentAndConfirmed(page, commitTxId, revealTxId);
  guard.assertClean();
  await context.close();
});

test('watchonly: a mint without an answer stays on every page until the reader closes it, and the same cube goes out again only after the tick', async () => {
  const { account, context, guard, page, commitTxId, revealTxId } = await mintHeldBack(() => undefined, { coins: 2 });
  const entry = page.getByTestId('open-send');
  await expect(entry).toHaveCount(1);
  await expect(entry).toHaveAttribute('data-state', 'unclear');
  await expect(entry.getByTestId('open-send-payment').getByRole('link')).toHaveAttribute('title', commitTxId);

  // Another page and back, without a reload: the form is empty again, the list is not.
  await page.locator('a[href="/faq"]').first().click();
  await expect(page).toHaveURL(/\/faq$/);
  await expect(entry).toHaveCount(1);
  await page.goBack();
  await openDetails(page, 'configurator-advanced');
  await fillCubeSides(page, CUBE_SIDE_IDS);
  await openMintCheckout(page);
  await confirmRepeat(page);
  const second = await signAndSend(page, account);
  expect(second.commitTxId).not.toBe(commitTxId);

  await expect(entry).toHaveCount(1);
  await expect(entry.getByTestId('open-send-payment').getByRole('link')).toHaveAttribute('title', commitTxId);
  await entry.getByTestId('open-send-close').click();
  await expect(entry).toHaveCount(0);
  expect(mempool()).not.toEqual(expect.arrayContaining([commitTxId]));
  expect(mempool()).not.toEqual(expect.arrayContaining([revealTxId]));
  await waitForEsploraSync(mineBlocks(1));
  expectTipPaid(await waitForTxConfirmed(second.commitTxId), await waitForTxConfirmed(second.revealTxId));
  guard.assertClean();
  await context.close();
});

test('watchonly: a waiting pair kept under the earlier key is found after the update, sent and confirmed', async () => {
  const { context, guard, page, commitHex, commitTxId, revealTxId } = await mintHeldBack(() => undefined);
  // The same signed pair as the page without the list stored it.
  await page.evaluate(() => {
    const [entry] = JSON.parse(localStorage.getItem('cube_wallet_history_regtest')!) as Record<string, unknown>[];
    localStorage.setItem('cube_signed_reveals_regtest', JSON.stringify([{
      v: 1, createdAt: entry['createdAt'], commit: entry['commit'], reveal: entry['reveal'], inscriptionIds: entry['inscriptionIds'], status: 'pending',
    }]));
    localStorage.removeItem('cube_wallet_history_regtest');
  });
  rpc('sendrawtransaction', commitHex);
  await expect.poll(() => txLookup(page, commitTxId)).toBe(200);
  await page.reload();
  await expectSentAndConfirmed(page, commitTxId, revealTxId);
  // One block deep it keeps its transactions where they are.
  await expect.poll(() => keptMints(page)).toEqual([[], [['confirmed', commitTxId, revealTxId]]]);
  // Six deep it is settled. No reload: the page looks again every 30 seconds.
  await waitForEsploraSync(mineBlocks(5));
  await expect.poll(() => keptMints(page), { timeout: 60_000 }).toEqual([[['confirmed', commitTxId, revealTxId]], []]);
  guard.assertClean();
  await context.close();
});

test('watchonly: two cubes one after the other, the second at a higher rate → each pays with a coin of its own, and both confirm', async () => {
  const { account, context, guard, page } = await readyToMint(2);
  guard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the lookup of the handed out payment before it is sent');
  await page.getByTestId('cube-fee-rate').fill('2');
  const first = await signAndSend(page, account);
  await nextCheckout(page, '10');
  const second = await signAndSend(page, account);

  expect(second.spends.filter((coin) => [...first.spends, ...first.change].includes(coin))).toEqual([]);
  expect(mempool()).toEqual(expect.arrayContaining([first.commitTxId, first.revealTxId, second.commitTxId, second.revealTxId]));
  await expectBothCubes([first, second]);
  guard.assertClean();
  await context.close();
});

test('watchonly: a second cube from a wallet with one coin → Mint waits for the block, then both cubes are there', async () => {
  const { account, context, guard, page } = await readyToMint();
  guard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the lookup of the handed out payment before it is sent');
  await page.getByTestId('cube-fee-rate').fill('2');
  const first = await signAndSend(page, account);
  await nextCheckout(page, '10');
  await expect(page.getByTestId('mint-checkout')).toContainText(NOT_CONFIRMED_YET);
  await expect(page.getByTestId('mint-btn')).toBeDisabled();
  expect(mempool()).toEqual(expect.arrayContaining([first.commitTxId, first.revealTxId]));

  await waitForEsploraSync(mineBlocks(1));
  await waitForTxConfirmed(first.revealTxId);
  // No reload: the page reads the coins again by itself.
  await expect(page.getByTestId('mint-btn')).toBeEnabled({ timeout: 90_000 });
  await expect(page.getByTestId('mint-checkout')).not.toContainText(NOT_CONFIRMED_YET);
  const second = await signAndSend(page, account);
  expect(second.spends).toEqual(first.change);
  await expectBothCubes([first, second]);
  guard.assertClean();
  await context.close();
});

test('watchonly: the change of the first cube picked by hand for the second → the second follows the first, and both confirm', async () => {
  const { account, context, guard, page } = await readyToMint();
  guard.expectBrowserError(/Failed to load resource: the server responded with a status of 404/, 'the lookup of the handed out payment before it is sent');
  await page.getByTestId('cube-fee-rate').fill('2');
  const first = await signAndSend(page, account);
  expect(first.change).toHaveLength(1);
  // The page reads its coins for the next cube once, so the change has to be listed before that.
  await expect.poll(() => page.evaluate(async (address) => {
    const coins = await (await fetch(`/api/address/${address}/utxo`)).json() as { txid: string; vout: number }[];
    return coins.map((coin) => `${coin.txid}:${coin.vout}`);
  }, account.addressAt(0)), { timeout: 30_000 }).toContain(first.change[0]);
  await nextCheckout(page, '10');
  await expect(page.getByTestId('mint-checkout')).toContainText(NOT_CONFIRMED_YET);
  await expect(page.getByTestId('mint-btn')).toBeDisabled();
  await page.locator(`[data-outpoint="${first.change[0]}"] input[type="radio"]`).check();
  // No index reads a coin before its block, so the pick has to be confirmed.
  await expect(page.getByTestId('mint-checkout')).not.toContainText(NOT_CONFIRMED_YET);
  await expect(page.locator('input[type="checkbox"][data-testid^="mint-consent-input-"]')).toHaveCount(1);
  await expect(page.getByTestId('mint-btn')).toBeDisabled();
  await page.getByTestId('mint-consent-input-0').check();
  const second = await signAndSend(page, account);
  expect(second.spends).toEqual(first.change);
  expect(mempool()).toEqual(expect.arrayContaining([first.commitTxId, first.revealTxId]));
  await expectBothCubes([first, second]);
  guard.assertClean();
  await context.close();
});
