/**
 * @test-kind unit (rendered)
 * Real:   the page's list of open sends with AmountBack in it, MintHistoryService, the SDK's history,
 *         OpenSends, keys, signatures and content scan; every transaction is a real one
 * Faked:  the node and both ords (fetch): what they hold is what this file's transactions say;
 *         the price and the recommended fees
 * Proves: a page that is loaded later, without a wallet, offers the amount of an inscription that can
 *         no longer go through, shows amount, fee and address before the click, sends exactly that,
 *         and brings the button back when the network lost it; that a coin nobody could read, an asset
 *         that would go to the miner and a fee that leaves too little keep the click off; and that the
 *         stored key is nowhere on the page
 */
import '@angular/compiler';
import { Input, provideZonelessChangeDetection, ViewChild } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import { p2tr, p2wpkh, TEST_NETWORK, Transaction } from '@scure/btc-signer';
import { BehaviorSubject, firstValueFrom, of } from 'rxjs';
import {
  AMOUNT_BACK_SENT, ASK_FIRST_MS, Cat21Service, GET_AMOUNT_BACK, inscribeAndBroadcast, KnownOrdinalWalletType, Network, OPEN_INSCRIBE_AMOUNT_LEFT, OPEN_INSCRIBE_REPLACED, UtxoContentScanner,
} from 'ordpool-sdk';
import { builtCoinAnswers, preciseFeesFixture, routesForCoinAnswers } from 'ordpool-sdk/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// A loaded page starts without the memory of the one before it. The package does not export this, so the file is named.
import { forgetOwnSpendsForTests } from '../../../node_modules/ordpool-sdk/dist/cat21-core/own-spends';
import { AMOUNT_BACK_FEE_TOO_HIGH, AMOUNT_BACK_TOO_SMALL } from '../../../node_modules/ordpool-sdk/dist/inscribe/amount-back';
import { MintHistoryService } from '../services/mint-history.service';
import { OpenSendsService } from '../services/open-sends.service';
import { bitcoinNetwork } from '../shared/sdk-tokens';
import { AssetLine } from '../start/asset-line';
import { AssetLineText } from '../start/asset-line-text';
import { SentenceCounts } from '../start/sentence-counts';
import { AmountBack, READ_AGAIN_MS } from './amount-back';
import { OpenSendsList } from './open-sends';
import { CopyId } from './copy-id';
import { ShortId } from './short-id';

const NODE = 'http://node.test';
const ORD = 'http://ord.test';
const CAT21_ORD = 'http://cat21-ord.test';
const KEY = 'cube_wallet_history_regtest';
const REGTEST = { ...TEST_NETWORK, bech32: 'bcrt' };
const LENIENT = { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true };
const PAYER_KEY = new Uint8Array(32).fill(0xab);
const payerPublicKey = secp256k1.getPublicKey(PAYER_KEY, true);
const payer = p2wpkh(payerPublicKey, REGTEST);
const addressOf = ({ address }: { address?: string }) => { if (!address) throw new Error('no address'); return address; };
const PAYMENT = addressOf(payer);
const ORDINALS = addressOf(p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0xcd)), undefined, REGTEST));
const COIN = { txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value: 100_000 };
const BLOCK = 981_176;
/** What the replacement sets aside: too little for the second transaction, which asks for 10,000 sats of postage. */
const LEFT = 9_000;
const CAT = { key: `${'ca'.repeat(32)}i0`, number: 4711 };
/** A fee rate at which nothing of `LEFT` would arrive. */
const TOO_HIGH = '200';

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const parsed = (signed: string) => Transaction.fromRaw(hex.decode(signed), LENIENT);

/** One mempool and chain: a coin is spent by whatever known transaction spends it. */
function network() {
  const net = {
    known: new Map<string, { signed: string; block: number | null }>(),
    sent: [] as string[],
    refuses: null as string | null,
    /** The node answers nothing, a send included. */
    isDown: false,
    routes: {} as Record<string, unknown>,
    ordDown: false,
    asked: [] as string[],
  };
  const statusOf = (block: number | null) => (block === null ? { confirmed: false } : { confirmed: true, block_height: block, block_hash: '00'.repeat(32), block_time: 1797945704 });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(ORD) || url.startsWith(CAT21_ORD)) {
      net.asked.push(url);
      if (net.ordDown) return new Response('upstream down', { status: 502 });
      if (url in net.routes) return json(net.routes[url]);
      throw new Error(`unexpected request in spec: ${url}`);
    }
    if (net.isDown) return new Response('upstream down', { status: 502 });
    const path = url.replace(`${NODE}/api`, '');
    const of = /^\/tx\/([0-9a-f]{64})(\/hex|\/outspend\/(\d+))?$/.exec(path);
    if (of?.[3] !== undefined) {
      const by = [...net.known].find(([, { signed }]) => { const tx = parsed(signed); return Array.from({ length: tx.inputsLength }, (_, i) => tx.getInput(i)).some((i) => i.txid && hex.encode(i.txid) === of[1] && i.index === Number(of[3])); });
      return json(by ? { spent: true, txid: by[0], vin: 0, status: statusOf(by[1].block) } : { spent: false });
    }
    if (of) {
      const tx = net.known.get(of[1]);
      if (!tx) return new Response('Transaction not found', { status: 404 });
      return of[2] ? new Response(tx.signed) : json({ txid: of[1], status: statusOf(tx.block) });
    }
    if (path === '/blocks/tip/height') return new Response(String(BLOCK + 5));
    if (path === '/txs/test') return json((JSON.parse(String(init?.body)) as string[]).map(() => ({ allowed: false, 'reject-reason': 'missing-inputs' })));
    if (path === '/tx') {
      if (net.refuses !== null) return new Response(`sendrawtransaction RPC error: ${net.refuses}`, { status: 400 });
      const signed = String(init?.body);
      net.sent.push(signed);
      net.known.set(parsed(signed).id, { signed, block: null });
      return new Response(parsed(signed).id);
    }
    throw new Error(`unexpected request in spec: ${path}`);
  }));
  return net;
}

const fees$ = new BehaviorSubject(preciseFeesFixture());

/** A page load without a wallet: a fresh service and a fresh list over whatever the browser stored. */
function load() {
  forgetOwnSpendsForTests();
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [
    provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting(),
    { provide: bitcoinNetwork, useValue: Network.Regtest },
    { provide: Cat21Service, useValue: { mempoolApiUrl: NODE, recommendedFees$: fees$ } },
    { provide: UtxoContentScanner, useFactory: () => new UtxoContentScanner({
      mempoolApiUrl: NODE, cat21ApiUrl: NODE, ordApiUrl: ORD, cat21OrdApiUrl: CAT21_ORD, contentScan: { network: Network.Regtest, rarePalindromes: 'off' },
    }) },
  ] });
  return TestBed.inject(MintHistoryService);
}

/** A mint stored with its key, whose payment was then replaced by one that sets too little aside. Returns the coin that is left. */
async function amountLeft(net: ReturnType<typeof network>, left = LEFT): Promise<string> {
  const err = await firstValueFrom(inscribeAndBroadcast({
    walletType: KnownOrdinalWalletType.xpub, paymentOutput: COIN, paymentPublicKey: payerPublicKey, paymentAddress: PAYMENT, recipientAddress: ORDINALS, ordinalsAddress: ORDINALS,
    feeRatePerVbyte: 5, postageSats: 10_000, network: Network.Regtest, actionInputs: { leavings: [] }, body: new TextEncoder().encode('hello'), contentType: 'text/plain',
    transport: load().transport,
    promptForSignedPsbt: ({ base64: unsigned }) => {
      const tx = Transaction.fromPSBT(base64.decode(unsigned));
      tx.sign(PAYER_KEY);
      tx.finalize();
      return of(base64.encode(tx.toPSBT()));
    },
  })).then(() => { throw new Error('the pair was sent'); }, (e: unknown) => e as { signedPair?: { commit: { hex: string } } });
  if (!err.signedPair) throw err;
  const [there] = [parsed(err.signedPair.commit.hex).getOutput(0).script];
  if (!there) throw new Error('the first output has a script');
  const less = new Transaction();
  less.addInput({ txid: COIN.txid, index: COIN.vout, witnessUtxo: { script: payer.script, amount: BigInt(COIN.value) } });
  less.addOutput({ script: there, amount: BigInt(left) });
  less.addOutput({ script: payer.script, amount: BigInt(COIN.value - left - 2_000) });
  less.sign(PAYER_KEY);
  less.finalize();
  net.known.set(less.id, { signed: less.hex, block: BLOCK });
  carries(net, `${less.id}:0`, {}, left);
  return `${less.id}:0`;
}

/** What both ords say about the coin that is left. */
function carries(net: ReturnType<typeof network>, outpoint: string, assets: Pick<Parameters<typeof builtCoinAnswers>[0], 'cats' | 'inscriptions'> = {}, value = LEFT): void {
  net.routes = routesForCoinAnswers(builtCoinAnswers({ outpoint, value, ...assets }), { ordApiUrl: ORD, cat21OrdApiUrl: CAT21_ORD, esploraApiUrl: `${NODE}/api` });
}

/** The page as the visitor sees it once the history was asked. */
async function page() {
  const history = load();
  const fixture = TestBed.createComponent(OpenSendsList);
  await history.start();
  const el = fixture.nativeElement as HTMLElement;
  TestBed.tick();
  for (const r of TestBed.inject(HttpTestingController).match(`${window.location.origin}/api/v1/prices`)) r.flush({});
  const find = <T extends HTMLElement = HTMLElement>(id: string) => { TestBed.tick(); return el.querySelector<T>(`[data-testid="${id}"]`); };
  const text = (id: string) => find(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const button = () => find<HTMLButtonElement>('amount-back-get');
  const ready = () => vi.waitFor(() => { expect(button()?.disabled).toBe(false); });
  const type = (rate: string) => { const f = find<HTMLInputElement>('amount-back-fee-rate'); if (!f) throw new Error('no fee field'); f.value = rate; f.dispatchEvent(new Event('input')); TestBed.tick(); };
  return { el, history, find, text, button, ready, type, sends: TestBed.inject(OpenSendsService).sends };
}
const sats = (text: string | null) => Number(/([\d\u00a0 ]+)[\u00a0 ]sats/.exec(text ?? '')?.[1].replace(/\D/g, ''));

describe('the amount of an inscription that can no longer go through', () => {
  beforeAll(() => {
    // vitest renders through JIT, which does not see `input()` and `viewChild()` before the class is made; the Angular CLI adds the same decorators.
    for (const [proto, name, required] of [
      [AmountBack.prototype, 'sendId', true], [CopyId.prototype, 'value', true], [CopyId.prototype, 'what', false], [ShortId.prototype, 'value', true], [ShortId.prototype, 'opened', false], [SentenceCounts.prototype, 'counts', true],
      [AssetLine.prototype, 'line', true], [AssetLine.prototype, 'testId', false], [AssetLine.prototype, 'complete', false], [AssetLineText.prototype, 'line', true],
    ] as const) Input({ isSignal: true, alias: name, required } as never)(proto, name);
    ViewChild('keep', { isSignal: true } as never)(OpenSendsList.prototype, 'keepButton');
  });
  beforeEach(() => { localStorage.clear(); fees$.next(preciseFeesFixture()); });
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('a page loaded later, without a wallet, says so, shows what comes back and sends exactly that; the key is nowhere on it', async () => {
    const net = network();
    const coin = await amountLeft(net);
    const commitTxId = (JSON.parse(localStorage.getItem(KEY) ?? '[]') as { commit: { txid: string } }[])[0].commit.txid;
    const { el, text, find, button, ready, type } = await page();
    expect(text('open-send-sentence')).toBe(OPEN_INSCRIBE_AMOUNT_LEFT);
    // No node knows the replaced transaction, so a link would lead to an empty page.
    const replaced = find('open-send-payment');
    expect([text('open-send-payment')?.startsWith('Transaction '), replaced?.querySelector('a'), replaced?.querySelector('[data-role="id"]')?.getAttribute('title'), replaced?.querySelector('[data-role="copy"]')?.textContent])
      .toEqual([true, null, commitTxId, 'Copy']);
    await ready();
    expect(button()?.textContent?.trim()).toBe(GET_AMOUNT_BACK);
    type('3');
    await ready();
    const [amount, fee] = [sats(text('amount-back-receive')), sats(text('amount-back-network-fee'))];
    expect(amount + fee).toBe(LEFT);
    expect(find('amount-back-address')?.querySelector('[data-role="id"]')?.getAttribute('title')).toBe(PAYMENT);
    const key = (JSON.parse(localStorage.getItem(KEY) ?? '[]') as { oneTimeKey: string }[])[0].oneTimeKey;
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(el.outerHTML).not.toContain(key);

    button()?.click();
    await vi.waitFor(() => { expect(text('open-send-sentence')).toBe(AMOUNT_BACK_SENT); });
    expect(net.sent).toHaveLength(1);
    const tx = parsed(net.sent[0]);
    const { txid, index } = tx.getInput(0);
    expect([tx.inputsLength, tx.outputsLength, txid && `${hex.encode(txid)}:${index}`]).toEqual([1, 1, coin]);
    expect([tx.getOutput(0).amount, tx.getOutput(0).script]).toEqual([BigInt(amount), payer.script]);
    expect(find('amount-back')).toBeNull();
    expect([text('open-send-payment')?.startsWith('Transaction '), find('open-send-payment')?.querySelector('a')?.href]).toEqual([true, `https://ordpool.space/tx/${tx.id}`]);
    expect(el.outerHTML).not.toContain(key);
  });

  it('nobody knows whether it was sent, and then the node refuses it: the button is there again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const net = network();
    await amountLeft(net);
    const { text, find, button, ready } = await page();
    await ready();
    net.isDown = true;
    button()?.click();
    await vi.waitFor(async () => { await vi.advanceTimersByTimeAsync(100); expect(find('amount-back')).toBeNull(); });
    expect(text('open-send-sentence')).toContain('may have been sent');
    net.isDown = false;
    net.refuses = 'min relay fee not met';
    await vi.advanceTimersByTimeAsync(ASK_FIRST_MS);
    await vi.waitFor(() => { expect(text('open-send-sentence')).toBe(OPEN_INSCRIBE_AMOUNT_LEFT); });
    await ready();
    expect(button()?.textContent?.trim()).toBe(GET_AMOUNT_BACK);
  });

  it('it was sent and the network lost it: the next page offers it again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const net = network();
    await amountLeft(net);
    const first = await page();
    await first.ready();
    first.button()?.click();
    await vi.waitFor(() => { expect(first.text('open-send-sentence')).toBe(AMOUNT_BACK_SENT); });
    net.known.delete(parsed(net.sent[0]).id);
    net.refuses = 'min relay fee not met';
    const { text, ready } = await page();
    // The page has to find the coin again first, at the next look.
    await vi.advanceTimersByTimeAsync(2 * ASK_FIRST_MS);
    await vi.waitFor(() => { expect(text('open-send-sentence')).toBe(OPEN_INSCRIBE_AMOUNT_LEFT); });
    await ready();
  });

  it('an ord does not answer: the reason is shown, nothing can be sent, and the page asks again by itself', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const net = network();
    await amountLeft(net);
    net.ordDown = true;
    const { text, find, button, ready, sends } = await page();
    await vi.waitFor(async () => { await vi.advanceTimersByTimeAsync(100); expect(find('amount-back-blocked')).not.toBeNull(); }, { timeout: 4_000 });
    const blocked = sends.previewAmountBack(sends.list[0].id, 3);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(text('amount-back-blocked')).toBe((await blocked)?.blocked);
    expect([button()?.disabled, find('amount-back-receive'), find('amount-back-address')]).toEqual([true, null, null]);
    net.ordDown = false;
    await vi.advanceTimersByTimeAsync(READ_AGAIN_MS);
    await ready();
    expect(find('amount-back-blocked')).toBeNull();
  });

  it('a cat on the first sat: everything goes to the ordinals address, and nothing has to be confirmed', async () => {
    const net = network();
    carries(net, await amountLeft(net), { cats: [{ ...CAT, offset: 0 }] });
    const { find, ready } = await page();
    await ready();
    expect(find('amount-back-address')?.querySelector('[data-role="id"]')?.getAttribute('title')).toBe(ORDINALS);
    expect(find('amount-back-consent')).toBeNull();
  });

  it('a cat on the last sat would go to the miner: the click waits for the tick, and a new rate takes the tick back', async () => {
    const net = network();
    carries(net, await amountLeft(net), { cats: [{ ...CAT, offset: LEFT - 1 }] });
    const { text, find, button, ready, type } = await page();
    await vi.waitFor(() => { expect(text('amount-back-consent')).toContain(String(CAT.number)); });
    expect(button()?.disabled).toBe(true);
    const tick = () => { const box = find<HTMLInputElement>('amount-back-consent-input'); box?.click(); TestBed.tick(); };
    expect(find<HTMLInputElement>('amount-back-consent-input')?.checked).toBe(false);
    tick();
    await ready();
    type('4');
    await vi.waitFor(() => { expect(find<HTMLInputElement>('amount-back-consent-input')).not.toBeNull(); });
    expect([find<HTMLInputElement>('amount-back-consent-input')?.checked, button()?.disabled]).toEqual([false, true]);
    tick();
    await ready();
    button()?.click();
    await vi.waitFor(() => { expect(text('open-send-sentence')).toBe(AMOUNT_BACK_SENT); });
    expect(parsed(net.sent[0]).getOutput(0).script).toEqual(p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0xcd)), undefined, REGTEST).script);
  });

  it('another rate is another price: what is on the screen is asked again, and at one that leaves too little the reason stands beside a button that is off', async () => {
    const net = network();
    await amountLeft(net);
    const { text, find, button, ready, type } = await page();
    await ready();
    type('2');
    await ready();
    const atTwo = sats(text('amount-back-network-fee'));
    type('4');
    await ready();
    expect(sats(text('amount-back-network-fee'))).toBe(atTwo * 2);
    type(TOO_HIGH);
    await vi.waitFor(() => { expect(text('amount-back-blocked')).toBe(AMOUNT_BACK_FEE_TOO_HIGH); });
    expect([button()?.disabled, find('amount-back-receive'), text('open-send-sentence')]).toEqual([true, null, OPEN_INSCRIBE_AMOUNT_LEFT]);
    type('2');
    await ready();
    expect(find('amount-back-blocked')).toBeNull();
    type('nothing');
    expect([button()?.disabled, find('amount-back-fee-error') !== null]).toEqual([true, true]);
  });

  it('too small at any rate: the page no longer promises it, says why beside a button that is off, and does not ask again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const net = network();
    await amountLeft(net, 300);
    const { text, button, type, sends } = await page();
    const asked = vi.spyOn(sends, 'previewAmountBack');
    type('1');
    await vi.waitFor(() => { expect(text('amount-back-blocked')).toBe(AMOUNT_BACK_TOO_SMALL); });
    expect([button()?.disabled, text('open-send-sentence')]).toEqual([true, OPEN_INSCRIBE_REPLACED]);
    const before = asked.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2 * READ_AGAIN_MS);
    expect([before > 0, asked.mock.calls.length]).toEqual([true, before]);
  });

  it.each(['3', ''])('a later recommendation leaves the field as the reader made it: "%s"', async (typed) => {
    const net = network();
    await amountLeft(net);
    const { find, ready, type } = await page();
    await ready();
    const field = () => find<HTMLInputElement>('amount-back-fee-rate')?.value;
    expect(field()).not.toBe('');
    type(typed);
    const fees = preciseFeesFixture();
    fees$.next({ ...fees, fastestFee: fees.fastestFee + 10 });
    expect(field()).toBe(typed);
  });

  it('the node refuses: the reader gets the reason, the amount stays offered, and the next click sends', async () => {
    const net = network();
    await amountLeft(net);
    const { text, find, button, ready } = await page();
    await ready();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    net.refuses = 'min relay fee not met';
    button()?.click();
    await vi.waitFor(() => { expect(text('amount-back-error')).toBe('The fee rate is below what Bitcoin nodes accept right now. Nothing was sent. Raise the fee rate and try again.'); });
    expect([find('amount-back-error')?.getAttribute('role'), text('open-send-sentence')]).toEqual(['alert', OPEN_INSCRIBE_AMOUNT_LEFT]);
    net.refuses = null;
    await ready();
    button()?.click();
    await vi.waitFor(() => { expect(text('open-send-sentence')).toBe(AMOUNT_BACK_SENT); });
    expect(net.sent).toHaveLength(1);
  });

  it('while the way back is out the page does not read its storage again and again', async () => {
    const net = network();
    await amountLeft(net);
    const { text, button, ready, sends } = await page();
    await ready();
    button()?.click();
    await vi.waitFor(() => { expect(text('open-send-sentence')).toBe(AMOUNT_BACK_SENT); });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const reads = vi.spyOn(Storage.prototype, 'getItem');
    // The list tells its subscribers although nothing about the amount changed.
    const id = sends.add({ action: 'inscribe', state: 'unclear', sentence: 'x', failureCode: undefined, network: Network.Regtest, sendingAddress: PAYMENT, coins: [], txid: null, isTxidFixed: false, second: null, isStored: true });
    sends.close(id);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reads.mock.calls.filter(([key]) => key === KEY)).toEqual([]);
  });
});
