/**
 * @test-kind unit
 * Real:   MintHistoryService with the SDK's history, transport and node questions; commit and
 *         reveal are real transactions, their ids computed from the bytes
 * Faked:  the node (fetch)
 * Proves: a signed pair is in the browser's storage before anything is sent and stays there until
 *         its block is six deep; a mint that cannot be stored is not sent; what only this page holds is
 *         sent and stored as soon as that is possible; pairs under the earlier key are found, sent
 *         and moved; a pair made again for a replaced payment is listed at once, and every earlier payment leads to the pair that counts; nothing unreadable is ever dropped; the one-time key
 *         is in the stored entry until that is settled, and in nothing the page reads
 */
import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import { p2tr, p2wpkh, TEST_NETWORK, Transaction } from '@scure/btc-signer';
import { firstValueFrom, of } from 'rxjs';
import {
  ASK_FIRST_MS, ASK_MAX_MS, broadcastCommitAndReveal, Cat21Service, historyEntryTxid, inscribeAndBroadcast, type InscribeAndBroadcastArgs, inscribeHistoryRecord, InscribeInputError, InscribeRevealPendingError, inscribeSentNothing,
  KnownOrdinalWalletType, Network, OPEN_INSCRIBE_REMADE, recordWalletHistory, type SignedCommitAndReveal, UtxoContentScanner, type WalletHistoryEntry,
} from 'ordpool-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bitcoinNetwork } from '../shared/sdk-tokens';
import { LOOK_AGAIN_MS, MintHistoryService } from './mint-history.service';
import { OpenSendsService } from './open-sends.service';

const NODE = 'http://node.test';
const KEY = 'cube_wallet_history_regtest';
const EARLIER = 'cube_signed_reveals_regtest';
const ONE_TIME_KEY = new Uint8Array(32).fill(7);
/** What the SDK hands out to make a second transaction again. */
type RevealRemaker = Parameters<NonNullable<InscribeAndBroadcastArgs['onRemaker']>>[0];
const REGTEST = { ...TEST_NETWORK, bech32: 'bcrt' };
const WALLET = { paymentAddress: 'bcrt1qpay', ordinalsAddress: 'bcrt1pord' };

/** A real commit and the reveal that spends it; `n` makes the pair unique. */
function pairOf(n: number, walletType: KnownOrdinalWalletType = KnownOrdinalWalletType.unisat): SignedCommitAndReveal {
  const opts = { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true };
  const raw = (txid: string) => {
    const tx = new Transaction(opts);
    tx.addOutput({ script: hex.decode(`0014${'11'.repeat(20)}`), amount: 1_000n });
    tx.addInput({ txid, index: 0, witnessUtxo: { script: hex.decode(`5120${'22'.repeat(32)}`), amount: 2_000n }, finalScriptWitness: [new Uint8Array(64).fill(1)] });
    return { hex: hex.encode(tx.extract()), txid: tx.id };
  };
  const commit = raw(n.toString(16).padStart(64, '0'));
  const reveal = raw(commit.txid);
  return {
    commitHex: commit.hex, commitTxId: commit.txid, revealHex: reveal.hex, revealTxId: reveal.txid,
    commitAddress: 'bcrt1pcommit', inscriptionCount: 1, recipients: [WALLET.ordinalsAddress], payer: WALLET.paymentAddress, ordinalsAddress: WALLET.ordinalsAddress,
    oneTimeKey: hex.encode(ONE_TIME_KEY), walletType,
  };
}
const signedPairOf = (p: SignedCommitAndReveal) => ({
  commit: { txid: p.commitTxId, hex: p.commitHex }, reveal: { txid: p.revealTxId, hex: p.revealHex },
});
/** The `n` of `pairOf(n)`: the coin its commit spends. */
const pairNumber = (p: SignedCommitAndReveal) => { const { txid } = Transaction.fromRaw(hex.decode(p.commitHex), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true }).getInput(0); return Number(BigInt(`0x${hex.encode(txid ?? new Uint8Array(1))}`)); };
/** The coin `pairOf(n)`'s commit spends. */
const coinOf = (n: number) => `${n.toString(16).padStart(64, '0')}:0`;

/** The block of every confirmed transaction here. */
const BLOCK = 981_176;

type Where = 'missing' | 'mempool' | 'confirmed' | 'unanswered' | 'no status';

/**
 * A lookup's answer as api.ordpool.space gave it on 2026-12-22: a transaction
 * nobody knows is a 404. The confirmed one was
 * b3a240a576ccdbcac272d363a1bbfe213f90e14e5331f902035839f1aaa88639.
 */
function lookup(txid: string, at: Where): Response {
  if (at === 'unanswered') return new Response('upstream down', { status: 502 });
  if (at === 'no status') return new Response('{}');
  const status = at === 'confirmed'
    ? { block_hash: '00000000000000000000dc579939c28edcb6b56dc5e8bbc8a2e98ec4e295a18b', block_height: BLOCK, block_time: 1797945704, confirmed: true }
    : { confirmed: false };
  return at === 'missing' ? new Response('Transaction not found', { status: 404 }) : new Response(JSON.stringify({ txid, status }));
}

/** A node that knows where each transaction is and what it does with a package or a single send. */
function stubNode() {
  const node = {
    where: new Map<string, Where>(),
    /** Who spends a coin, and in which block; an unlisted coin is unspent. */
    spenders: new Map<string, { txid: string; block: number }>(),
    hexes: new Map<string, string>(),
    /** Six blocks with the one of the confirmed transactions, so those are settled. */
    tip: BLOCK + 5,
    calls: [] as string[],
    sent: [] as string[],
    /** What storage held at the moment of the first send. */
    storedAtSend: null as string | null,
    check: (hexes: string[]): object[] => hexes.map(() => ({ allowed: true })),
    package: (): Response => new Response('no answer', { status: 500 }),
    /** Whether a single transaction is taken. */
    takes: false,
    beforeStatus: (): void | Promise<void> => undefined,
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(`${NODE}/api`, '');
    const status = /^\/tx\/([0-9a-f]{64})$/.exec(path);
    if (status) {
      await node.beforeStatus();
      return lookup(status[1], node.where.get(status[1]) ?? 'missing');
    }
    const spent = /^\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/.exec(path);
    if (spent) {
      const by = node.spenders.get(`${spent[1]}:${spent[2]}`);
      return new Response(JSON.stringify(by ? { spent: true, txid: by.txid, vin: 0, status: { confirmed: true, block_height: by.block } } : { spent: false }));
    }
    const raw = /^\/tx\/([0-9a-f]{64})\/hex$/.exec(path);
    if (raw) return node.hexes.has(raw[1]) ? new Response(node.hexes.get(raw[1])) : new Response('Transaction not found', { status: 404 });
    if (path === '/blocks/tip/height') return new Response(String(node.tip));
    node.calls.push(path);
    if (path === '/txs/test') return new Response(JSON.stringify(node.check(JSON.parse(String(init?.body)))));
    node.storedAtSend ??= localStorage.getItem(KEY);
    if (path === '/txs/package') return node.package();
    if (path === '/tx') {
      const body = String(init?.body);
      node.sent.push(body);
      const txid = Transaction.fromRaw(hex.decode(body), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true }).id;
      if (node.takes) node.where.set(txid, 'mempool');
      return node.takes ? new Response(txid) : new Response('refused', { status: 400 });
    }
    throw new Error(`unexpected request in spec: ${path}`);
  }));
  return node;
}

/** A page load: a fresh service over whatever the browser stored. */
function load(): MintHistoryService {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [
    { provide: bitcoinNetwork, useValue: Network.Regtest },
    { provide: Cat21Service, useValue: { mempoolApiUrl: NODE } },
    { provide: UtxoContentScanner, useFactory: () => new UtxoContentScanner({
      mempoolApiUrl: NODE, cat21ApiUrl: NODE, ordApiUrl: NODE, cat21OrdApiUrl: NODE, contentScan: { network: Network.Regtest, rarePalindromes: 'off' },
    }) },
  ] });
  return TestBed.inject(MintHistoryService);
}

const stored = (key = KEY): { commit: { txid: string; hex: string | null }; reveal: { txid: string; hex: string | null }; status: string; oneTimeKey?: string }[] =>
  JSON.parse(localStorage.getItem(key) ?? '[]');
const statuses = (key = KEY) => Object.fromEntries(stored(key).map((r) => [r.reveal.txid, r.status]));
const findingOf = (service: MintHistoryService, pair: SignedCommitAndReveal) => service.checked()[pair.commitTxId]?.finding;
const send = (service: MintHistoryService, pair: SignedCommitAndReveal) =>
  broadcastCommitAndReveal(service.transport, pair).then(() => null, (err: unknown) => err as InscribeInputError);

/** What the SDK stores before it hands a payment out to be signed elsewhere. */
const exportedEntry = (n: number, createdAt = 1): WalletHistoryEntry => {
  const pair = pairOf(n, KnownOrdinalWalletType.xpub);
  return {
    v: 2, kind: 'inscribe', createdAt, recipients: [WALLET.ordinalsAddress], payer: WALLET.paymentAddress,
    commit: { txid: pair.commitTxId, hex: null }, reveal: { txid: pair.revealTxId, hex: pair.revealHex },
    inscriptionIds: [`${pair.revealTxId}i0`], commitInputs: [coinOf(n)], status: 'exported',
  };
};
const storageFull = () => vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
const storageLocked = () => { for (const m of ['getItem', 'setItem'] as const) vi.spyOn(Storage.prototype, m).mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); }); };
const quietErrors = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);
const timers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
/** The page's list of open sends counts from the clock too. */
const listTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
const asksBeforeUnload = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
/** Puts a pair the browser had no room for on the page's list, as the SDK's mint does, with the way to store it later. */
const followOpen = (service: MintHistoryService, pair: SignedCommitAndReveal) => TestBed.inject(OpenSendsService).sends.add({
  action: 'inscribe', state: 'unclear', sentence: 'x', failureCode: 'commit-outcome-unknown', network: Network.Regtest, sendingAddress: WALLET.paymentAddress,
  coins: [coinOf(pairNumber(pair))], txid: pair.commitTxId, isTxidFixed: true, second: signedPairOf(pair).reveal, isStored: false, contentId: pair.commitTxId,
  store: () => recordWalletHistory(service.transport.history.storage, {
    v: 2, kind: 'inscribe', createdAt: 1, ...signedPairOf(pair), inscriptionIds: [`${pair.revealTxId}i0`], commitInputs: [coinOf(pairNumber(pair))], status: 'pending',
    recipients: [...pair.recipients], payer: pair.payer, ordinalsAddress: pair.ordinalsAddress, oneTimeKey: pair.oneTimeKey,
  }),
});

describe('a signed mint is kept in the browser until a block has it', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('is stored with its one-time key before anything is sent, the page never reads the key, and a page that opens later sends it', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    expect(await send(load(), pair)).toBeInstanceOf(InscribeRevealPendingError);
    const atSend = JSON.parse(node.storedAtSend ?? '[]');
    expect(atSend.map((r: { commit: unknown; reveal: unknown }) => [r.commit, r.reveal])).toEqual([[
      { txid: pair.commitTxId, hex: pair.commitHex }, { txid: pair.revealTxId, hex: pair.revealHex },
    ]]);
    expect(atSend.map((r: { oneTimeKey?: string }) => r.oneTimeKey)).toEqual([hex.encode(ONE_TIME_KEY)]);

    // The page is gone. The network has the commit, not the reveal.
    node.where.set(pair.commitTxId, 'mempool');
    node.takes = true;
    node.sent.length = 0;
    const next = load();
    await next.start();
    expect(node.sent).toEqual([pair.revealHex]);
    expect(findingOf(next, pair)).toBe('waiting');
    expect(statuses()).toEqual({ [pair.revealTxId]: 'pending' });
    expect(next.entries()).toHaveLength(1);
    expect(JSON.stringify([next.entries(), next.checked(), next.openSends()])).not.toContain(hex.encode(ONE_TIME_KEY));
  });

  it('a reveal the node refuses again is told to the page, and still kept', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    await send(load(), pair);
    node.where.set(pair.commitTxId, 'confirmed');
    const next = load();
    await next.start();
    expect(findingOf(next, pair)).toBe('commit-only');
    expect(stored().map((r) => r.reveal.hex)).toEqual([pair.revealHex]);
  });

  for (const [how, spoil] of [
    ['the browser refuses the write', storageFull],
    ['the browser drops the write silently', () => vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => undefined)],
  ] as const) {
    it(`${how}: nothing is sent, and the page knows why`, async () => {
      const node = stubNode();
      const service = load();
      spoil();
      const failure = await send(service, pairOf(1));
      expect(failure?.code).toBe('pair-not-saved');
      expect(node.calls).toEqual(['/txs/test']);
      expect(service.pageIsNeeded()).toBe(false);
    });
  }

  it('the page is needed while its list of open sends holds the only copy of a second transaction, and until that entry is closed', () => {
    stubNode();
    const service = load();
    const open = TestBed.inject(OpenSendsService);
    const { commit, reveal } = signedPairOf(pairOf(1));
    const id = open.sends.add({
      action: 'inscribe', state: 'unclear', sentence: 'not saved', failureCode: 'pair-not-saved', network: Network.Regtest,
      sendingAddress: WALLET.paymentAddress, coins: [coinOf(1)], txid: commit.txid, isTxidFixed: true, second: reveal, isStored: false,
    });
    expect([service.entries(), service.openSends().map((e) => e.second?.onlyCopy), service.pageIsNeeded()]).toEqual([[], [reveal.hex], true]);
    open.sends.close(id, { losesOnlyCopy: true });
    expect([service.openSends(), service.pageIsNeeded()]).toEqual([[], false]);
  });

  describe('the payment is replaced by one with a higher fee while the page is open', () => {
    const PAYER_KEY = new Uint8Array(32).fill(0xab);
    const payerPublicKey = secp256k1.getPublicKey(PAYER_KEY, true);
    const payer = p2wpkh(payerPublicKey, REGTEST);
    const receiver = p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0xcd)), undefined, REGTEST);
    const [payerAddress, receiverAddress] = [payer.address, receiver.address].map((a) => { if (!a) throw new Error('no address'); return a; });
    const coin = { txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value: 100_000 };
    const signed = (tx: Transaction) => { tx.sign(PAYER_KEY); tx.finalize(); return tx; };

    /** A mint whose pair was stored and got no answer, on the page's list as the orchestrator reports it, and its payment with 2,000 sats more fee. */
    async function replacedMint(node: ReturnType<typeof stubNode>, service: MintHistoryService) {
      let remaker: RevealRemaker | null = null;
      const err = await firstValueFrom(inscribeAndBroadcast({
        walletType: KnownOrdinalWalletType.xpub, paymentOutput: coin, paymentPublicKey: payerPublicKey, paymentAddress: payerAddress, recipientAddress: receiverAddress, ordinalsAddress: receiverAddress,
        feeRatePerVbyte: 5, network: Network.Regtest, actionInputs: { leavings: [] }, body: new TextEncoder().encode('hello'), contentType: 'text/plain',
        transport: service.transport, onRemaker: (r) => { remaker = r; },
        promptForSignedPsbt: ({ base64: unsigned }) => of(base64.encode(signed(Transaction.fromPSBT(base64.decode(unsigned))).toPSBT())),
      })).then(() => { throw new Error('the pair was sent'); }, (e: unknown) => e as InscribeInputError);
      const pair = err.signedPair;
      if (!pair) throw new Error('no signed pair');
      TestBed.inject(OpenSendsService).sends.add({
        action: 'inscribe', state: 'unclear', sentence: 'may be out', failureCode: err.code, network: Network.Regtest, sendingAddress: payerAddress,
        coins: [`${coin.txid}:0`], txid: pair.commit.txid, isTxidFixed: true, second: pair.reveal, isStored: true, contentId: 'cube', remaker,
      });

      const first = Transaction.fromRaw(hex.decode(pair.commit.hex));
      const raised = new Transaction();
      raised.addInput({ txid: coin.txid, index: 0, witnessUtxo: { script: payer.script, amount: 100_000n } });
      for (const [i, less] of [0n, 2_000n].entries()) {
        const { script, amount } = first.getOutput(i);
        if (!script || amount === undefined) throw new Error('an output without a script or an amount');
        raised.addOutput({ script, amount: amount - less });
      }
      const { id, hex: rawHex } = signed(raised);
      node.where.set(id, 'confirmed');
      node.hexes.set(id, rawHex);
      node.spenders.set(`${coin.txid}:0`, { txid: id, block: BLOCK });
      node.sent.length = 0;
      return { first: pair.commit.txid, firstHex: pair.commit.hex, firstReveal: pair.reveal.txid, replacement: id };
    }
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });

    it('the second transaction is made again and sent: the new mint is in the list of past mints at once, and the page keeps the sentence that says so', async () => {
      const node = stubNode();
      const service = load();
      const { first, replacement } = await replacedMint(node, service);
      node.takes = true;
      await service.showSent();
      expect(service.entries().map(historyEntryTxid)).toEqual([first]);

      await vi.advanceTimersByTimeAsync(ASK_FIRST_MS);
      expect(node.sent).toHaveLength(1);
      const [{ txid: spent }] = [Transaction.fromRaw(hex.decode(node.sent[0]), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true }).getInput(0)];
      expect(spent && hex.encode(spent)).toBe(replacement);
      expect(service.openSends().map((e) => [e.txid, e.state, e.sentence])).toEqual([[replacement, 'sent', OPEN_INSCRIBE_REMADE]]);
      expect(service.entries().map(historyEntryTxid).sort()).toEqual([first, replacement].sort());

      // The history has asked the node as well and knows the pair as sent.
      await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS);
      expect(['waiting', 'confirmed']).toContain(service.checked()[replacement]?.finding);
      expect(service.openSends().map((e) => e.sentence)).toEqual([OPEN_INSCRIBE_REMADE]);
    });

    it('the first payment comes back and takes the place of its own replacement: it counts again, and the replacement leads to it', async () => {
      const node = stubNode();
      const service = load();
      const sends = TestBed.inject(OpenSendsService);
      const { first, firstHex, firstReveal, replacement } = await replacedMint(node, service);
      node.takes = true;
      await vi.advanceTimersByTimeAsync(ASK_FIRST_MS);
      const remade = service.openSends()[0].second?.txid;
      expect([sends.insteadOf(first), sends.insteadOf(replacement)]).toEqual([{ commitTxId: replacement, revealTxId: remade }, null]);

      for (const gone of [replacement, remade]) if (gone) node.where.delete(gone);
      node.where.set(first, 'confirmed');
      node.hexes.set(first, firstHex);
      node.spenders.set(`${coin.txid}:0`, { txid: first, block: BLOCK });
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(ASK_FIRST_MS);
        expect(service.openSends()[0].txid).toBe(first);
      });
      const [entry] = service.openSends();
      expect([sends.insteadOf(first), sends.insteadOf(replacement)]).toEqual([null, { commitTxId: first, revealTxId: entry.second?.txid }]);
      expect(entry.second?.txid).toBe(firstReveal);
    });

    it('the node refuses the new second transaction: the new mint is in the list of past mints all the same', async () => {
      const node = stubNode();
      const service = load();
      const { first, replacement } = await replacedMint(node, service);
      await service.showSent();
      await vi.advanceTimersByTimeAsync(ASK_FIRST_MS);
      expect(service.openSends().map((e) => [e.txid, e.state])).toEqual([[replacement, 'unclear']]);
      expect(service.entries().map(historyEntryTxid).sort()).toEqual([first, replacement].sort());
    });
  });

  describe('the commit is already out when the pair is checked', () => {
    const commitOut = (hexes: string[]) => hexes.length === 2
      ? [{ allowed: false, 'reject-reason': 'txn-already-in-mempool' }, { allowed: false, 'reject-reason': 'missing-inputs' }]
      : [{ allowed: true }];

    it('the pair is stored, and the check of the reveal alone leaves it as it is', async () => {
      const node = stubNode();
      node.check = commitOut;
      node.takes = true;
      const pair = pairOf(1);
      expect(await send(load(), pair)).toBeNull();
      expect(node.calls).toEqual(['/txs/test', '/txs/test', '/tx']);
      expect(JSON.parse(node.storedAtSend ?? '[]').map((r: { reveal: { txid: string } }) => r.reveal.txid)).toEqual([pair.revealTxId]);
      expect(statuses()).toEqual({ [pair.revealTxId]: 'pending' });
    });

    it('the reveal is there as well: stored once, nothing sent, no failure reported', async () => {
      const node = stubNode();
      node.check = (hexes) => hexes.map(() => ({ allowed: false, 'reject-reason': 'txn-already-in-mempool' }));
      const logged = vi.spyOn(console, 'error');
      const pair = pairOf(1);
      expect(await send(load(), pair)).toBeNull();
      expect(node.calls).toEqual(['/txs/test', '/txs/test']);
      expect(statuses()).toEqual({ [pair.revealTxId]: 'pending' });
      expect(logged).not.toHaveBeenCalled();
    });

    it('it cannot be stored: the reveal is sent all the same', async () => {
      const node = stubNode();
      node.check = commitOut;
      node.takes = true;
      const service = load();
      storageFull();
      const pair = pairOf(1);
      expect(await send(service, pair)).toBeNull();
      expect(node.sent).toEqual([pair.revealHex]);
    });
  });

  for (const at of ['mempool', 'confirmed'] as const) {
    it(`the reveal arrived after all (${at}): nothing is sent again, and once confirmed only the ids stay`, async () => {
      const node = stubNode();
      const pair = pairOf(1);
      await send(load(), pair);
      node.where.set(pair.commitTxId, at).set(pair.revealTxId, at);
      node.calls.length = 0;
      const next = load();
      await next.start();
      expect(node.calls).toEqual([]);
      expect(findingOf(next, pair)).toBe(at === 'mempool' ? 'waiting' : 'confirmed');
      expect(stored().map((r) => [r.status, r.commit.hex, r.reveal.hex])).toEqual([
        at === 'mempool' ? ['pending', pair.commitHex, pair.revealHex] : ['confirmed', null, null],
      ]);
    });
  }

  for (const answer of ['unanswered', 'no status'] as const) it(`a status the node does not give (${answer}) claims nothing: not sent, still kept`, async () => {
    const node = stubNode();
    const pair = pairOf(1);
    await send(load(), pair);
    node.where.set(pair.commitTxId, 'mempool').set(pair.revealTxId, answer);
    node.calls.length = 0;
    const next = load();
    await next.start();
    expect([node.calls, findingOf(next, pair)]).toEqual([[], 'unavailable']);
    expect(stored().map((r) => r.reveal.hex)).toEqual([pair.revealHex]);
  });

  it('the new status cannot be stored: what the node said still reaches the page', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    await send(load(), pair);
    node.where.set(pair.commitTxId, 'mempool');
    const next = load();
    storageFull();
    const logged = quietErrors();
    await next.start();
    expect(findingOf(next, pair)).toBe('commit-only');
    expect(logged).toHaveBeenCalledTimes(1);
  });

  describe('stored text that cannot be read', () => {
    for (const [what, spoil] of [
      ['broken text', (raw: string) => raw.slice(0, -5)],
      ['one entry of a version this app does not know', (raw: string) => raw.replace('"v":2', '"v":3')],
    ] as const) {
      it(`${what}: stays stored beside the next mint, and the page can say so`, async () => {
        stubNode();
        await send(load(), pairOf(1));
        const spoiled = spoil(localStorage.getItem(KEY)!);
        localStorage.setItem(KEY, spoiled);
        await send(load(), pairOf(2));
        const kept = JSON.parse(localStorage.getItem(KEY)!) as unknown[];
        expect(kept).toHaveLength(2);
        expect(kept[1]).toEqual(what === 'broken text' ? spoiled : JSON.parse(spoiled)[0]);
        const next = load();
        await next.start();
        expect(next.unreadable()).toBe(1);
        expect(next.entries()).toHaveLength(1);
      });
    }

    it('there is no room for it beside a new mint: it stays, and nothing is sent', async () => {
      const node = stubNode();
      localStorage.setItem(KEY, '{broken');
      const service = load();
      storageFull();
      expect((await send(service, pairOf(1)))?.code).toBe('pair-not-saved');
      expect(node.calls).toEqual(['/txs/test']);
      expect(localStorage.getItem(KEY)).toBe('{broken');
    });
  });

  it('a pair the node refuses is not stored: nothing of it can be out', async () => {
    const node = stubNode();
    node.check = (hexes) => hexes.map(() => ({ allowed: false, 'reject-reason': 'min relay fee not met' }));
    expect((await send(load(), pairOf(1)))?.code).toBe('package-rejected');
    expect(node.calls).toEqual(['/txs/test']);
    expect(stored()).toEqual([]);
  });

  describe('the node refuses a payment that may be out already', () => {
    const refusing = (reason: string | null) => (hexes: string[]) => hexes.length === 2
      ? hexes.map(() => ({ allowed: false, 'reject-reason': reason })) : [{ allowed: true }];

    for (const reason of ['missing-inputs', 'bad-txns-inputs-missingorspent']) {
      it(`${reason}: the pair is stored, nothing is sent, and the reveal follows once the payment shows`, async () => {
        timers();
        const node = stubNode();
        node.check = refusing(reason);
        const pair = pairOf(1);
        const service = load();
        const failure = await send(service, pair);
        expect([failure?.code, failure?.details['kept']]).toEqual(['commit-outcome-unknown', true]);
        expect(node.calls).toEqual(['/txs/test']);
        expect([statuses(), service.pageIsNeeded()]).toEqual([{ [pair.revealTxId]: 'pending' }, false]);

        node.takes = true;
        await service.refresh();
        await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS - 1);
        expect(node.sent).toEqual([]);
        node.where.set(pair.commitTxId, 'confirmed');
        await vi.advanceTimersByTimeAsync(1);
        await vi.waitFor(() => { expect(findingOf(service, pair)).toBe('waiting'); });
        expect(node.sent).toEqual([pair.revealHex]);
      });
    }

    for (const reason of ['txn-already-known', 'txn-same-nonwitness-data-in-mempool']) {
      it(`${reason}: the node has the payment, so the pair is stored and its reveal goes out at once`, async () => {
        const node = stubNode();
        node.check = refusing(reason);
        node.takes = true;
        const pair = pairOf(1);
        expect(await send(load(), pair)).toBeNull();
        expect(node.sent).toEqual([pair.revealHex]);
        expect(statuses()).toEqual({ [pair.revealTxId]: 'pending' });
      });
    }

    it('the payment is found and the node refuses the reveal: the page is told', async () => {
      const node = stubNode();
      node.check = refusing('missing-inputs');
      const pair = pairOf(1);
      const service = load();
      await send(service, pair);
      node.where.set(pair.commitTxId, 'confirmed');
      await service.refresh();
      expect(findingOf(service, pair)).toBe('commit-only');
    });

    for (const [how, spoil] of [['is full', storageFull], ['does not open', storageLocked]] as const) {
      it(`the storage ${how}: the page holds the pair itself, sends the reveal, and stores the pair once there is room`, async () => {
        const node = stubNode();
        node.check = refusing('missing-inputs');
        const pair = pairOf(1);
        listTimers();
        const service = load();
        spoil();
        quietErrors();
        expect((await send(service, pair))?.details['kept']).toBe(false);
        followOpen(service, pair);
        expect([service.pageIsNeeded(), asksBeforeUnload(), service.openSends().map((e) => e.second?.onlyCopy)]).toEqual([true, true, [pair.revealHex]]);

        node.takes = true;
        node.storedAtSend = '';
        node.where.set(pair.commitTxId, 'mempool');
        await vi.advanceTimersByTimeAsync(ASK_FIRST_MS);
        expect(node.sent).toEqual([pair.revealHex]);
        expect([service.openSends().map((e) => e.state), service.pageIsNeeded(), asksBeforeUnload()]).toEqual([['sent'], true, true]);

        vi.restoreAllMocks();
        await vi.advanceTimersByTimeAsync(ASK_MAX_MS);
        await vi.waitFor(() => { expect([statuses(), service.pageIsNeeded(), asksBeforeUnload()]).toEqual([{ [pair.revealTxId]: 'pending' }, false, false]); });
        expect(stored().map((e) => e.oneTimeKey)).toEqual([pair.oneTimeKey]);
        await vi.waitFor(() => { expect(service.entries()).toHaveLength(1); });
      });
    }

    it('only the second transaction is refused: the payment is not out, so nothing is stored', async () => {
      const node = stubNode();
      node.check = () => [{ allowed: true }, { allowed: false, 'reject-reason': 'some reason' }];
      await send(load(), pairOf(1));
      expect(stored()).toEqual([]);
    });
  });

  describe('a payment that was exported to be signed elsewhere', () => {
    const exported = async (n: number) => {
      localStorage.setItem(KEY, JSON.stringify([exportedEntry(n)]));
      return pairOf(n, KnownOrdinalWalletType.xpub);
    };

    it('the check of the pair does not answer: the export stays, an unknown payment is told as such, and a later one still gets its reveal', async () => {
      timers();
      const node = stubNode();
      node.check = () => { throw new Error('upstream down'); };
      const pair = await exported(1);
      const service = load();
      const failure = await send(service, pair);
      expect(failure?.code).toBe('package-check-unavailable');
      expect([inscribeSentNothing(failure, true), statuses()]).toEqual([false, { [pair.revealTxId]: 'exported' }]);
      node.where.set(pair.revealTxId, 'unanswered');
      await service.refresh();
      expect(findingOf(service, pair)).toBe('unavailable');
      node.where.delete(pair.revealTxId);
      await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS);
      await vi.waitFor(() => { expect(findingOf(service, pair)).toBe('exported'); });
      expect(node.sent).toEqual([]);

      node.takes = true;
      node.where.set(pair.commitTxId, 'mempool');
      node.hexes.set(pair.commitTxId, pair.commitHex);
      await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS);
      await vi.waitFor(() => { expect(findingOf(service, pair)).toBe('waiting'); });
      expect(node.sent).toEqual([pair.revealHex]);
      expect(stored().map((r) => [r.status, r.commit.hex])).toEqual([['pending', pair.commitHex]]);
    });

    it('its coin is gone for good: the entry goes, and its row says why until the page is loaded again', async () => {
      const node = stubNode();
      const pair = await exported(1);
      const service = load();
      await service.start();
      expect(findingOf(service, pair)).toBe('exported');
      node.spenders.set(coinOf(1), { txid: 'f'.repeat(64), block: node.tip - 5 });
      await service.refresh();
      expect([stored(), findingOf(service, pair), service.entries()]).toEqual([[], 'exported-obsolete', [exportedEntry(1)]]);
      await service.refresh();
      expect(findingOf(service, pair)).toBe('exported-obsolete');
      const next = load();
      await next.start();
      expect(next.entries()).toEqual([]);
    });

    it('removed by the reader: only that one goes', async () => {
      stubNode();
      localStorage.setItem(KEY, JSON.stringify([exportedEntry(1), exportedEntry(2)]));
      const service = load();
      await service.start();
      await service.remove(pairOf(1).commitTxId);
      expect(service.entries()).toEqual([exportedEntry(2)]);
      expect(statuses()).toEqual({ [pairOf(2).revealTxId]: 'exported' });
    });
  });

  it('a pair that arrives while a look is running is held, its reveal goes out, and a block that falls out of the chain makes the page needed again', async () => {
    listTimers();
    const node = stubNode();
    const [earlier, pair] = [pairOf(1), pairOf(2)];
    await send(load(), earlier);
    const service = load();
    let answer: () => void = () => undefined;
    node.beforeStatus = () => { node.beforeStatus = () => undefined; return new Promise<void>((resolve) => { answer = resolve; }); };
    const look = service.refresh();
    // The list still fits without the new pair, and no longer with it.
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (value.includes(pair.revealHex)) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    followOpen(service, pair);
    await vi.waitFor(() => { expect(node.beforeStatus()).toBeUndefined(); });
    answer();
    await look;
    expect([statuses(), service.pageIsNeeded()]).toEqual([{ [earlier.revealTxId]: 'commit-missing' }, true]);

    node.takes = true;
    node.sent.length = 0;
    node.where.set(pair.commitTxId, 'mempool');
    await vi.advanceTimersByTimeAsync(ASK_FIRST_MS);
    expect(node.sent).toEqual([pair.revealHex]);
    // One block deep, so it can still fall out.
    node.tip = BLOCK;
    node.where.set(pair.revealTxId, 'confirmed');
    await vi.advanceTimersByTimeAsync(ASK_MAX_MS);
    expect([service.pageIsNeeded(), asksBeforeUnload()]).toEqual([false, false]);
    node.where.set(pair.revealTxId, 'mempool');
    await vi.advanceTimersByTimeAsync(ASK_MAX_MS);
    expect([service.pageIsNeeded(), asksBeforeUnload()]).toEqual([true, true]);
  });

  it('the wallet signs in this browser and the check does not answer: nobody else has the payment, so nothing is stored', async () => {
    const node = stubNode();
    node.check = () => { throw new Error('upstream down'); };
    const failure = await send(load(), pairOf(1));
    expect([failure?.code, inscribeSentNothing(failure, false)]).toEqual(['package-check-unavailable', true]);
    expect(stored()).toEqual([]);
  });

  describe('two tabs', () => {
    it('a mint stored in another tab during a look survives it', async () => {
      const node = stubNode();
      const [first, second] = [pairOf(1), pairOf(2)];
      await send(load(), first);
      const other = localStorage.getItem(KEY)!;
      localStorage.clear();
      await send(load(), second);
      node.where.set(second.revealTxId, 'confirmed');
      node.beforeStatus = () => {
        node.beforeStatus = () => undefined;
        localStorage.setItem(KEY, JSON.stringify([...JSON.parse(other), ...JSON.parse(localStorage.getItem(KEY)!)]));
      };
      await load().start();
      expect(statuses()).toEqual({ [first.revealTxId]: 'pending', [second.revealTxId]: 'confirmed' });
    });

    it('both store a mint at the same moment under the browser lock of the list: neither is lost', async () => {
      stubNode();
      // A Web Lock is what keeps two tabs apart; this one queues by name like the browser's.
      const held = new Map<string, Promise<unknown>>();
      const names: string[] = [];
      vi.stubGlobal('navigator', { ...navigator, locks: { request: (name: string, work: () => Promise<unknown>) => {
        names.push(name);
        const mine = (held.get(name) ?? Promise.resolve()).then(work);
        held.set(name, mine.catch(() => undefined));
        return mine;
      } } });
      const [one, two] = [load(), load()];
      await Promise.all([send(one, pairOf(1)), send(two, pairOf(2))]);
      expect(statuses()).toEqual({ [pairOf(1).revealTxId]: 'pending', [pairOf(2).revealTxId]: 'pending' });
      expect(new Set(names)).toEqual(new Set([`wallet-history:${KEY}`]));
    });

    it('a mint of the other tab shows up here without a reload', async () => {
      stubNode();
      const service = load();
      await service.start();
      localStorage.setItem(KEY, JSON.stringify([exportedEntry(1)]));
      window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
      await vi.waitFor(() => { expect(service.entries()).toEqual([exportedEntry(1)]); });
    });
  });

  it('when space runs out settled mints go, oldest first, and an open one never does', async () => {
    const node = stubNode();
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now++);
    const pairs = Array.from({ length: 5 }, (_, i) => pairOf(i + 1));
    const service = load();
    for (const p of pairs.slice(0, 4)) await send(service, p);
    for (const p of pairs.slice(1, 3)) node.where.set(p.revealTxId, 'confirmed');
    await service.refresh();
    const roomFor = localStorage.getItem(KEY)!.length;
    const setItem = Storage.prototype.setItem;
    const one = JSON.stringify(stored().find((r) => r.status !== 'confirmed')).length;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      // Room for one more pair, but only without one of the settled mints.
      if (v.length > roomFor + one - 100) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, k, v);
    });
    await send(service, pairs[4]);
    expect(new Set(stored().map((r) => r.reveal.txid))).toEqual(new Set(pairs.filter((_, i) => i !== 1).map((p) => p.revealTxId)));
  });

  describe('what an earlier version of this page kept', () => {
    const recordOf = (n: number) => inscribeHistoryRecord(signedPairOf(pairOf(n)), [`${pairOf(n).revealTxId}i0`], n);

    it('a waiting pair under the earlier key is found and sent, and only its ids move over once it is in a block', async () => {
      const node = stubNode();
      const pair = pairOf(1);
      const past = JSON.stringify([{ commitTxId: 'a', revealTxId: 'b', createdAt: '2026-12-01T10:00:00.000Z', ordinalsAddress: '', inscriptionIds: [] }]);
      localStorage.setItem(EARLIER, JSON.stringify([recordOf(1)]));
      localStorage.setItem(`${EARLIER}_unreadable_1`, '{broken');
      localStorage.setItem('cube_past', past);
      node.where.set(pair.commitTxId, 'mempool');
      node.takes = true;
      const service = load();
      await service.start();
      expect(node.sent).toEqual([pair.revealHex]);
      expect([findingOf(service, pair), service.entries().map((e) => e.payer)]).toEqual(['waiting', [null]]);
      expect([stored(), statuses(EARLIER)]).toEqual([[], { [pair.revealTxId]: 'pending' }]);

      node.where.set(pair.revealTxId, 'confirmed');
      await service.refresh();
      expect([statuses(), stored(EARLIER)]).toEqual([{ [pair.revealTxId]: 'confirmed' }, []]);
      expect(service.entries()).toHaveLength(1);
      expect([localStorage.getItem(`${EARLIER}_unreadable_1`), localStorage.getItem('cube_past')]).toEqual(['{broken', past]);
    });

    it('an entry there that cannot be read stays there when another one is settled', async () => {
      const node = stubNode();
      localStorage.setItem(EARLIER, JSON.stringify([recordOf(1), { v: 9, note: 'later' }]));
      node.where.set(pairOf(1).revealTxId, 'confirmed');
      const service = load();
      await service.start();
      expect([JSON.parse(localStorage.getItem(EARLIER)!), service.unreadable()]).toEqual([[{ v: 9, note: 'later' }], 1]);
    });
  });

  describe('sending again', () => {
    const dropped = async () => {
      const node = stubNode();
      const pair = pairOf(1);
      await send(load(), pair);
      node.calls.length = 0;
      const service = load();
      await service.start();
      expect(findingOf(service, pair)).toBe('missing');
      // The list says so only after the node itself was asked about the payment.
      expect(node.calls).toEqual(['/txs/test']);
      node.calls.length = 0;
      return { node, pair, service };
    };

    it('both signed transactions go out again as they are, and the mint waits for a block', async () => {
      const { node, pair, service } = await dropped();
      node.package = () => {
        node.where.set(pair.commitTxId, 'mempool').set(pair.revealTxId, 'mempool');
        return new Response(JSON.stringify({ package_msg: 'success', 'tx-results': {} }));
      };
      expect(await service.resend(pair.commitTxId)).toBeNull();
      expect(node.calls).toEqual(['/txs/test', '/txs/package']);
      expect(findingOf(service, pair)).toBe('waiting');
    });

    it('the node refuses: the reader gets the reason, the page asks before it goes meanwhile, and the mint stays', async () => {
      const { node, pair, service } = await dropped();
      quietErrors();
      node.check = (hexes) => hexes.map(() => ({ allowed: false, 'reject-reason': 'min relay fee not met' }));
      const sending = service.resend(pair.commitTxId);
      expect(service.pageIsNeeded()).toBe(true);
      expect(await sending).toBe('The fee of this transaction is below what the network accepts right now. '
        + 'The fee cannot be changed, but you can send it again later, when fees are lower.');
      expect([service.pageIsNeeded(), statuses()]).toEqual([false, { [pair.revealTxId]: 'commit-missing' }]);
    });
  });

  // Around a new block the index knows a transaction neither as waiting nor as confirmed; Core's words are those of v30.2.
  it.each(['txn-already-in-mempool', 'txn-already-known', 'bad-txns-inputs-missingorspent'])(
    'the lookup does not find a sent mint and the node answers "%s": it is not called missing, and settles at the next look', async (says) => {
      const node = stubNode();
      const pair = pairOf(1);
      await send(load(), pair);
      node.where.set(pair.commitTxId, 'mempool').set(pair.revealTxId, 'mempool');
      const service = load();
      await service.start();
      expect([findingOf(service, pair), statuses()]).toEqual(['waiting', { [pair.revealTxId]: 'pending' }]);

      node.where.clear();
      node.check = (hexes) => hexes.map(() => ({ allowed: false, 'reject-reason': says }));
      await service.refresh();
      expect([findingOf(service, pair), statuses()]).toEqual(['unavailable', { [pair.revealTxId]: 'pending' }]);

      node.where.set(pair.commitTxId, 'confirmed').set(pair.revealTxId, 'confirmed');
      await service.refresh();
      expect(statuses()).toEqual({ [pair.revealTxId]: 'confirmed' });
    });

  it('a mint that has just been sent waits for a block at once, and the node is asked 30 seconds later', async () => {
    timers();
    const node = stubNode();
    node.package = () => new Response(JSON.stringify({ package_msg: 'success', 'tx-results': {} }));
    const pair = pairOf(1);
    const service = load();
    expect(await send(service, pair)).toBeNull();
    let looks = 0;
    node.beforeStatus = () => { looks += 1; };
    await service.showSent();
    // The index does not know it yet; the list must not say so.
    expect([service.entries().map((e) => e.status), findingOf(service, pair), looks]).toEqual([['pending'], undefined, 0]);
    node.where.set(pair.commitTxId, 'mempool').set(pair.revealTxId, 'mempool');
    await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS);
    await vi.waitFor(() => { expect(findingOf(service, pair)).toBe('waiting'); });
  });

  it('looks again every 30 seconds, less often after a while, and stops once every mint is in a block', async () => {
    timers();
    const node = stubNode();
    const pair = pairOf(1);
    await send(load(), pair);
    node.where.set(pair.commitTxId, 'mempool').set(pair.revealTxId, 'mempool');
    const service = load();
    await service.start();
    let looks = 0;
    node.beforeStatus = () => { looks += 1; };
    const after = async (ms: number) => { looks = 0; await vi.advanceTimersByTimeAsync(ms); await service.remove('none'); return looks; };
    for (let i = 0; i < 10; i++) expect(await after(LOOK_AGAIN_MS)).toBe(1);
    expect(await after(LOOK_AGAIN_MS)).toBe(0);
    expect(await after(LOOK_AGAIN_MS)).toBe(1);
    node.where.set(pair.revealTxId, 'confirmed');
    await after(2 * LOOK_AGAIN_MS);
    expect(service.entries().map((e) => e.status)).toEqual(['confirmed']);
    expect(await after(20 * LOOK_AGAIN_MS)).toBe(0);
  });

  describe('in a block that is not deep yet', () => {
    const shallow = async () => {
      timers();
      const node = stubNode();
      node.tip = BLOCK;
      const pair = pairOf(1);
      await send(load(), pair);
      node.where.set(pair.commitTxId, 'confirmed').set(pair.revealTxId, 'confirmed');
      const service = load();
      await service.start();
      expect([findingOf(service, pair), stored().map((r) => [r.status, r.commit.hex, r.reveal.hex])])
        .toEqual(['confirmed', [['confirmed', pair.commitHex, pair.revealHex]]]);
      node.calls.length = 0;
      node.sent.length = 0;
      return { node, pair, service };
    };
    const hexes = () => stored().map((r) => [r.commit.hex, r.reveal.hex]);

    it('the signed transactions stay until it is six deep, and an open page finds that out by itself, then stops asking', async () => {
      const { node, pair, service } = await shallow();
      // One look reads the transaction twice: its status and its block.
      let reads = 0;
      node.beforeStatus = () => { reads += 1; };
      node.tip = BLOCK + 4;
      await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS);
      await service.remove('none');
      expect([reads, hexes()]).toEqual([2, [[pair.commitHex, pair.revealHex]]]);
      node.tip = BLOCK + 5;
      await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS);
      await service.remove('none');
      expect([reads, hexes(), statuses()]).toEqual([4, [[null, null]], { [pair.revealTxId]: 'confirmed' }]);
      await vi.advanceTimersByTimeAsync(20 * LOOK_AGAIN_MS);
      expect([reads, node.sent, vi.getTimerCount()]).toEqual([4, [], 0]);
    });

    it('the block is replaced and only the payment is known again: the kept second transaction goes out', async () => {
      const { node, pair, service } = await shallow();
      node.where.set(pair.commitTxId, 'mempool').delete(pair.revealTxId);
      node.takes = true;
      await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS);
      await vi.waitFor(() => { expect(findingOf(service, pair)).toBe('waiting'); });
      expect([node.sent, statuses()]).toEqual([[pair.revealHex], { [pair.revealTxId]: 'pending' }]);
    });
  });

  it('the exported pair is stored by the SDK under this list', async () => {
    stubNode();
    const service = load();
    await recordWalletHistory(service.transport.history.storage, exportedEntry(3));
    expect(statuses()).toEqual({ [pairOf(3).revealTxId]: 'exported' });
  });
});
