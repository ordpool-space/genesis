/**
 * @test-kind e2e
 * Real:   cubes app on the Angular dev server (ng serve -c regtest), regtest stack (bitcoind
 *         30, rbitcoin, cat21-ord, stock ord, ordpool-backend), the signatures
 * Faked:  the wallet app's own browser on the phone: createXverseAppWallet (ordpool-sdk) puts its
 *         provider on the page and signs with a key of this run
 * Proves: on an Android phone and an iPhone the link into the wallet app opens exactly the address
 *         the reader was on; a declined connect and a declined signature are told as such and send
 *         nothing, and the next try goes through; the mint confirms a cube whose ord-indexed body
 *         equals getCubeHtml() for the typed sides and pays the tip once; any other console.error or
 *         uncaught exception fails it. Not proven: that the real app opens the link, and Safari
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import {
  createXverseAppWallet,
  fundCommonSats,
  getStockOrdContent,
  installContextErrorGuard,
  launchOfflineBrowser,
  mineBlocks,
  openInXverseApp,
  phoneContextOptions,
  rpc,
  waitForEsploraSync,
  waitForOrdStockSync,
  waitForTxConfirmed,
  waitForUtxoAt,
} from 'ordpool-sdk/e2e';

import {
  CUBES_URL,
  expectedRegtestCubeHtml,
  expectMintSuccess,
  expectTipPaid,
  fillCubeSides,
  openDetails,
  openMintCheckout,
  RENDERABLE_SIDE_IDS,
} from '../regtest-helpers';

// The lanes pick their specs by a word in the title or the file name, so the
// wallet's name stands in neither: its own lane would run this spec too.

/** Two parameters: an address that loses its second one on the way is another address. */
const ADDRESS = `${CUBES_URL}?sort=newest&ref=phone`;
const FUND_AMOUNT_BTC = 0.002;
const FUND_SATS = 200_000;

let browser: Browser;
test.beforeAll(async () => { browser = await launchOfflineBrowser({ name: 'phone' }); });
test.afterAll(async () => { await browser?.close(); });

async function openPicker(page: Page): Promise<void> {
  await page.getByTestId('wallet-connect-btn').click();
  await expect(page.getByTestId('wallet-picker-list')).toBeVisible();
}

for (const device of ['android', 'iphone'] as const) {
  test(`phone-app-mint on ${device}: the link into the wallet app, declined twice, then a confirmed cube`, async () => {
    const wallet = createXverseAppWallet();
    await fundCommonSats(wallet.paymentAddress, FUND_AMOUNT_BTC);
    await waitForUtxoAt(wallet.paymentAddress, FUND_SATS);

    // The phone's own browser has no wallet, so the picker offers the way into the app.
    const phone = await browser.newContext(phoneContextOptions(device));
    const phoneErrors = installContextErrorGuard(phone);
    const outside = await phone.newPage();
    await outside.goto(ADDRESS);
    await openPicker(outside);
    const link = outside.getByTestId('wallet-row-xverse').getByRole('link', { name: 'Open in Xverse' });
    await expect(link).toBeVisible();
    const { context, page, errors } = await openInXverseApp(link, { browser, wallet, expectedUrl: ADDRESS, device });
    phoneErrors.assertClean();
    await phone.close();

    // Everything the page hands to a server, from the first click on.
    const posts: string[] = [];
    page.on('request', (request) => { if (request.method() === 'POST') posts.push(new URL(request.url()).pathname); });
    expect(page.url()).toBe(ADDRESS);

    // Declined, the dialog says so in the SDK's sentence, and asks again.
    await openPicker(page);
    const connect = page.getByTestId('wallet-connect-xverse');
    wallet.decline('connect');
    await connect.click();
    await expect(page.getByRole('dialog').getByRole('alert')).toHaveText('You declined the connection in your wallet.');
    await expect(page.getByTestId('wallet-connected-btn')).toHaveCount(0);
    await connect.click();
    await expect(page.getByTestId('wallet-connected-name')).toHaveText('Xverse');

    await openDetails(page, 'configurator-advanced');
    await fillCubeSides(page, RENDERABLE_SIDE_IDS);
    await openMintCheckout(page);
    await expect(page.getByTestId('mint-payment-address')).toHaveAttribute('title', wallet.paymentAddress);
    const mint = page.getByTestId('mint-btn');
    await expect(mint).toBeEnabled();

    wallet.decline('transaction');
    await mint.click();
    await expect(page.getByTestId('mint-error-message')).toHaveText('❌ The signature was declined in the wallet. Nothing was sent.');
    await expect(page.getByTestId('mint-error')).toHaveAttribute('data-failure-code', 'wallet-declined');
    await expect(mint).toBeEnabled();
    expect(posts).toEqual([]);

    await mint.click();
    await expectMintSuccess(page);
    expect(wallet.requests.map(({ method }) => method)).toEqual(['connect', 'connect', 'signTransaction', 'signTransaction']);
    // The same listener that saw nothing after the refusal sees this mint go out.
    expect(posts.length).toBeGreaterThan(0);

    const commitTxId = (await page.getByTestId('mint-commit-txid').textContent())?.trim() ?? '';
    const revealTxId = (await page.getByTestId('mint-reveal-txid').getAttribute('title')) ?? '';
    await waitForEsploraSync(mineBlocks(1));
    const commitTx = await waitForTxConfirmed(commitTxId);
    const revealTx = await waitForTxConfirmed(revealTxId);
    expectTipPaid(commitTx, revealTx);
    expect(revealTx.vout[0].scriptpubkey_address).toBe(wallet.ordinalsAddress);

    await waitForOrdStockSync(Number(rpc('getblockcount').trim()));
    const { bytes } = await getStockOrdContent(`${revealTxId}i0`);
    const [inscriptionId1, inscriptionId2, inscriptionId3, inscriptionId4, inscriptionId5, inscriptionId6] = RENDERABLE_SIDE_IDS;
    expect(new TextDecoder().decode(bytes)).toBe(expectedRegtestCubeHtml({
      inscriptionIds: { inscriptionId1, inscriptionId2, inscriptionId3, inscriptionId4, inscriptionId5, inscriptionId6 },
      title: '', rotationSpeedX: '', rotationSpeedY: '', colorPane: '', bgColor1: '', bgColor2: '',
    }));
    // The two refusals as the console has them, sats-connect's lines and the page's own, and nothing else.
    errors.expectBrowserError(/^\[console\.error\] \[Connect\] Error during address request cancel$/, 'the connect declined in the wallet');
    errors.expectBrowserError(/^\[console\.error\] \[cubes\] connect failed: User rejected the request, without a message from the wallet$/, 'the connect declined in the wallet');
    errors.expectBrowserError(/^\[console\.error\] \[Connect\] Error during sign transaction request cancel$/, 'the signature declined in the wallet');
    errors.expectBrowserError(/^\[console\.error\] \[cubes\] mint failed \(wallet-declined\): User rejected the request, without a message from the wallet$/, 'the mint whose signature was declined');
    errors.assertClean();
    await context.close();
  });
}
