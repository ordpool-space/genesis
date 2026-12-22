/**
 * @test-kind unit
 * Real:   SignedRevealsService with the SDK's history, transport and decisions; commit and reveal
 *         are real transactions, their ids computed from the bytes
 * Faked:  the node (fetch), PastMintsService's index and wallet
 * Proves: a signed pair is in the browser's storage before anything is sent and stays there until
 *         its reveal confirms; nothing is sent when it cannot be stored; the next page load sends a
 *         missing reveal; the one-time key is never written
 */
import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';
import {
  broadcastCommitAndReveal, Cat21Service, InscribeInputError, InscribeRevealPendingError, KnownOrdinalWalletType, Network, type SignedCommitAndReveal, WalletService,
} from 'ordpool-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bitcoinNetwork } from '../shared/sdk-tokens';
import { PastMintsService } from './past-mints.service';
import { LOOK_AGAIN_MS, SignedRevealsService } from './signed-reveals.service';

const NODE = 'http://node.test';
const KEY = 'cube_signed_reveals_regtest';
const EPHEMERAL = new Uint8Array(32).fill(7);

/** A real commit and the reveal that spends it; `n` makes the pair unique. */
function pairOf(n: number): SignedCommitAndReveal {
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
    commitAddress: 'bcrt1pcommit', ephemeral: { privKey: EPHEMERAL, pubkeyXonly: new Uint8Array(32).fill(8) },
  };
}

type Where = 'missing' | 'mempool' | 'confirmed' | 'unanswered' | 'no status';

/**
 * A lookup's answer as api.ordpool.space gave it on 2026-12-22: `/status` says
 * `{"confirmed":false}` for a transaction nobody knows, only the transaction
 * itself is a 404. The confirmed one was
 * b3a240a576ccdbcac272d363a1bbfe213f90e14e5331f902035839f1aaa88639.
 */
function lookup(txid: string, at: Where, statusOnly: boolean): Response {
  if (at === 'unanswered') return new Response('upstream down', { status: 502 });
  if (at === 'no status') return new Response('{}');
  const status = at === 'confirmed'
    ? { block_hash: '00000000000000000000dc579939c28edcb6b56dc5e8bbc8a2e98ec4e295a18b', block_height: 981176, block_time: 1797945704, confirmed: true }
    : { confirmed: false };
  if (statusOnly) return new Response(JSON.stringify(status));
  return at === 'missing' ? new Response('Transaction not found', { status: 404 }) : new Response(JSON.stringify({ txid, status }));
}

/** A node that knows where each transaction is and what it does with a package or a single send. */
function stubNode() {
  const node = {
    where: new Map<string, Where>(),
    calls: [] as string[],
    /** What storage held at the moment of the first send. */
    storedAtSend: null as string | null,
    check: (hexes: string[]): object[] => hexes.map(() => ({ allowed: true })),
    package: (): Response => new Response('no answer', { status: 500 }),
    single: (_raw: string): Response => new Response('refused', { status: 400 }),
    beforeStatus: (): void | Promise<void> => undefined,
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(`${NODE}/api`, '');
    const status = /^\/tx\/([0-9a-f]{64})(\/status)?$/.exec(path);
    if (status) {
      await node.beforeStatus();
      return lookup(status[1], node.where.get(status[1]) ?? 'missing', status[2] !== undefined);
    }
    node.calls.push(path);
    if (path === '/txs/test') return new Response(JSON.stringify(node.check(JSON.parse(String(init?.body)))));
    node.storedAtSend ??= localStorage.getItem(KEY);
    if (path === '/txs/package') return node.package();
    if (path === '/tx') return node.single(String(init?.body));
    throw new Error(`unexpected request in spec: ${path}`);
  }));
  return node;
}

/** A page load: fresh services over whatever the browser stored. */
function load(walletType: KnownOrdinalWalletType = KnownOrdinalWalletType.unisat): { service: SignedRevealsService; recorded: string[] } {
  TestBed.resetTestingModule();
  const recorded: string[] = [];
  TestBed.configureTestingModule({ providers: [
    { provide: bitcoinNetwork, useValue: Network.Regtest },
    { provide: Cat21Service, useValue: { mempoolApiUrl: NODE } },
    { provide: WalletService, useValue: { connectedWallet$: { value: { type: walletType } } } },
    { provide: PastMintsService, useValue: { recordFromStorage: (_c: string, reveal: string) => recorded.push(reveal) } },
  ] });
  return { service: TestBed.inject(SignedRevealsService), recorded };
}

const stored = (): { commit: { txid: string }; reveal: { txid: string; hex: string }; status: string }[] =>
  JSON.parse(localStorage.getItem(KEY) ?? '[]');
const revealsStored = () => stored().map((r) => r.reveal.txid);

describe('the signed reveal is kept in the browser until it confirms', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('is stored before anything is sent, without the one-time key, and a page that opens later sends it', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    const { service } = load();
    await expect(broadcastCommitAndReveal(service.transport, pair)).rejects.toBeInstanceOf(InscribeRevealPendingError);

    const atSend = JSON.parse(node.storedAtSend ?? '[]');
    expect(atSend.map((r: { commit: unknown; reveal: unknown }) => [r.commit, r.reveal])).toEqual([[
      { txid: pair.commitTxId, hex: pair.commitHex }, { txid: pair.revealTxId, hex: pair.revealHex },
    ]]);
    expect(localStorage.getItem(KEY)).not.toContain(hex.encode(EPHEMERAL));
    expect(service.sending()).toBe(true);

    // The page is gone. The network has the commit, not the reveal.
    node.where.set(pair.commitTxId, 'mempool');
    const sent: string[] = [];
    node.single = (raw) => { sent.push(raw); return new Response(pair.revealTxId); };
    const next = load();
    await next.service.sendMissing();
    expect(sent).toEqual([pair.revealHex]);
    expect(next.service.stranded()).toEqual([]);
    expect(next.recorded).toEqual([pair.revealTxId]);
    expect(revealsStored()).toEqual([pair.revealTxId]);
  });

  it('a reveal the node refuses again is handed to the page, and still kept', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    await broadcastCommitAndReveal(load().service.transport, pair).catch(() => undefined);
    node.where.set(pair.commitTxId, 'confirmed');
    const next = load();
    await next.service.sendMissing();
    expect(next.service.stranded()).toEqual([{ commitTxId: pair.commitTxId, revealTxId: pair.revealTxId, revealHex: pair.revealHex }]);
    expect(next.service.holds(pair.revealTxId)).toBe(true);
    expect(next.recorded).toEqual([]);
  });

  for (const [how, spoil] of [
    ['the browser refuses the write', () => vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); })],
    ['the browser drops the write silently', () => vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => undefined)],
  ] as const) {
    it(`${how}: nothing is sent, and the page knows why`, async () => {
      const node = stubNode();
      const { service } = load();
      spoil();
      const failure = await broadcastCommitAndReveal(service.transport, pairOf(1)).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(InscribeInputError);
      expect((failure as InscribeInputError).code).toBe('package-check-unavailable');
      expect(node.calls).toEqual(['/txs/test']);
      expect(service.storingFailed()).toBe(true);
      expect(service.sending()).toBe(false);
    });
  }

  describe('the commit is already out when the pair is checked', () => {
    const commitOut = (hexes: string[]) => hexes.length === 2
      ? [{ allowed: false, 'reject-reason': 'txn-already-in-mempool' }, { allowed: false, 'reject-reason': 'missing-inputs' }]
      : [{ allowed: true }];

    it('the pair is stored, and the check of the reveal alone leaves it as it is', async () => {
      const node = stubNode();
      node.check = commitOut;
      node.single = () => new Response('ok');
      const pair = pairOf(1);
      await broadcastCommitAndReveal(load().service.transport, pair);
      expect(node.calls).toEqual(['/txs/test', '/txs/test', '/tx']);
      expect(JSON.parse(node.storedAtSend ?? '[]').map((r: { reveal: { txid: string } }) => r.reveal.txid)).toEqual([pair.revealTxId]);
      expect(revealsStored()).toEqual([pair.revealTxId]);
    });

    it('the reveal is there as well: stored once, nothing sent, no failure reported', async () => {
      const node = stubNode();
      node.check = (hexes) => hexes.map(() => ({ allowed: false, 'reject-reason': 'txn-already-in-mempool' }));
      const logged = vi.spyOn(console, 'error');
      const pair = pairOf(1);
      await broadcastCommitAndReveal(load().service.transport, pair);
      expect(node.calls).toEqual(['/txs/test', '/txs/test']);
      expect(revealsStored()).toEqual([pair.revealTxId]);
      expect(logged).not.toHaveBeenCalled();
    });

    it('it cannot be stored: the reveal is sent all the same', async () => {
      const node = stubNode();
      node.check = commitOut;
      node.single = () => new Response('ok');
      const { service } = load();
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await broadcastCommitAndReveal(service.transport, pairOf(1));
      expect(node.calls).toEqual(['/txs/test', '/txs/test', '/tx']);
      expect(service.storingFailed()).toBe(false);
      expect(logged).toHaveBeenCalledTimes(1);
    });
  });

  for (const at of ['mempool', 'confirmed'] as const) {
    it(`the reveal arrived after all (${at}): nothing is sent again, and the cube is listed`, async () => {
      const node = stubNode();
      const pair = pairOf(1);
      await broadcastCommitAndReveal(load().service.transport, pair).catch(() => undefined);
      node.where.set(pair.commitTxId, at).set(pair.revealTxId, at);
      node.calls.length = 0;
      const next = load();
      await next.service.sendMissing();
      expect(node.calls).toEqual([]);
      expect(next.recorded).toEqual([pair.revealTxId]);
      expect(stored().map((r) => r.status)).toEqual([at === 'mempool' ? 'pending' : 'confirmed']);
    });
  }

  for (const answer of ['unanswered', 'no status'] as const) it(`a status the node does not give (${answer}) claims nothing: not sent, not listed, still kept`, async () => {
    const node = stubNode();
    const pair = pairOf(1);
    await broadcastCommitAndReveal(load().service.transport, pair).catch(() => undefined);
    node.where.set(pair.commitTxId, 'mempool').set(pair.revealTxId, answer);
    node.calls.length = 0;
    const next = load();
    await next.service.sendMissing();
    expect([node.calls, next.recorded, next.service.stranded()]).toEqual([[], [], []]);
    expect(revealsStored()).toEqual([pair.revealTxId]);
  });

  it('the new status cannot be stored: a reveal the node refused still reaches the page', async () => {
    const node = stubNode();
    const pair = pairOf(1);
    await broadcastCommitAndReveal(load().service.transport, pair).catch(() => undefined);
    node.where.set(pair.commitTxId, 'mempool');
    const next = load();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await next.service.sendMissing();
    expect(next.service.stranded().map((r) => r.revealTxId)).toEqual([pair.revealTxId]);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  describe('stored text that cannot be read', () => {
    const aside = () => Object.keys(localStorage).filter((k) => k.startsWith(`${KEY}_unreadable_`)).map((k) => localStorage.getItem(k));

    for (const [what, spoil] of [
      ['broken text', (raw: string) => raw.slice(0, -5)],
      ['one entry of a version this app does not know', (raw: string) => raw.replace('"v":1', '"v":2')],
    ] as const) {
      it(`${what}: is set aside before the next mint is stored over it`, async () => {
        stubNode();
        await broadcastCommitAndReveal(load().service.transport, pairOf(1)).catch(() => undefined);
        const spoiled = spoil(localStorage.getItem(KEY)!);
        localStorage.setItem(KEY, spoiled);
        const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await broadcastCommitAndReveal(load().service.transport, pairOf(2)).catch(() => undefined);
        expect(aside()).toEqual([spoiled]);
        expect(revealsStored()).toEqual([pairOf(2).revealTxId]);
        expect(logged).toHaveBeenCalledTimes(1);
      });
    }

    it('cannot be set aside: it stays, and nothing is sent', async () => {
      const node = stubNode();
      localStorage.setItem(KEY, '{broken');
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
        if (k !== KEY) throw new DOMException('full', 'QuotaExceededError');
        setItem.call(this, k, v);
      });
      const { service } = load();
      await broadcastCommitAndReveal(service.transport, pairOf(1)).catch(() => undefined);
      expect(node.calls).toEqual(['/txs/test']);
      expect(service.storingFailed()).toBe(true);
      expect(localStorage.getItem(KEY)).toBe('{broken');
    });
  });

  it('a pair the node refuses is not stored: nothing of it can be out', async () => {
    const node = stubNode();
    node.check = (hexes) => hexes.map(() => ({ allowed: false, 'reject-reason': 'min relay fee not met' }));
    await broadcastCommitAndReveal(load().service.transport, pairOf(1)).catch(() => undefined);
    expect(node.calls).toEqual(['/txs/test']);
    expect(stored()).toEqual([]);
  });

  describe('the node refuses a payment that may be out already', () => {
    const refusing = (reason: string | null) => (hexes: string[]) => hexes.map(() => ({ allowed: false, 'reject-reason': reason }));
    /** Core's answer to a payment the reader sent from their own wallet: mined, or waiting with another signature. */
    for (const reason of ['txn-already-known', 'bad-txns-inputs-missingorspent', 'txn-same-nonwitness-data-in-mempool', 'bip125-replacement-disallowed', null]) {
      it(`${reason}: the pair is stored, nothing is sent, and the reveal follows once the payment shows`, async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          const node = stubNode();
          node.check = refusing(reason);
          const pair = pairOf(1);
          const { service, recorded } = load();
          const failure = await broadcastCommitAndReveal(service.transport, pair).catch((e: unknown) => e);
          expect((failure as InscribeInputError).code).toBe('package-rejected');
          expect(node.calls).toEqual(['/txs/test']);
          expect([revealsStored(), service.sending(), service.unstored()]).toEqual([[pair.revealTxId], false, []]);

          const sent: string[] = [];
          node.single = (raw) => { sent.push(raw); return new Response(pair.revealTxId); };
          const followed = service.sendOncePaymentIsFound(pair.commitTxId);
          await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS - 1);
          expect([sent, recorded]).toEqual([[], []]);
          node.where.set(pair.commitTxId, 'confirmed');
          await vi.advanceTimersByTimeAsync(1);
          expect(await followed).toBe(true);
          expect([sent, recorded]).toEqual([[pair.revealHex], [pair.revealTxId]]);
        } finally {
          vi.useRealTimers();
        }
      });
    }

    it('the payment is found and the node refuses the reveal: it is handed to the page', async () => {
      const node = stubNode();
      node.check = refusing('txn-already-known');
      const pair = pairOf(1);
      const { service } = load();
      await broadcastCommitAndReveal(service.transport, pair).catch(() => undefined);
      node.where.set(pair.commitTxId, 'confirmed');
      expect(await service.sendOncePaymentIsFound(pair.commitTxId)).toBe(false);
      expect(service.stranded().map((r) => r.revealTxId)).toEqual([pair.revealTxId]);
    });

    for (const [how, spoil] of [
      ['is full', () => vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); })],
      ['does not open', () => { for (const m of ['getItem', 'setItem'] as const) vi.spyOn(Storage.prototype, m).mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); }); }],
    ] as const) {
      it(`the storage ${how}: the page holds the pair itself and still sends the reveal`, async () => {
        const node = stubNode();
        node.check = refusing('txn-already-known');
        const pair = pairOf(1);
        const { service } = load();
        spoil();
        const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await broadcastCommitAndReveal(service.transport, pair).catch(() => undefined);
        expect([service.storingFailed(), service.unstored().map((r) => r.reveal.hex)]).toEqual([false, [pair.revealHex]]);
        expect(logged).toHaveBeenCalledTimes(1);

        const sent: string[] = [];
        node.single = (raw) => { sent.push(raw); return new Response(pair.revealTxId); };
        node.storedAtSend = '';
        node.where.set(pair.commitTxId, 'mempool');
        expect(await service.sendOncePaymentIsFound(pair.commitTxId)).toBe(true);
        expect(sent).toEqual([pair.revealHex]);
        expect(service.unstored()).toHaveLength(1);

        // Room again: the next look stores it, and the page may go.
        vi.restoreAllMocks();
        await service.sendMissing();
        expect([revealsStored(), service.unstored()]).toEqual([[pair.revealTxId], []]);
      });
    }

    it('only the second transaction is refused: the payment is not out, so nothing is stored', async () => {
      const node = stubNode();
      node.check = () => [{ allowed: true }, { allowed: false, 'reject-reason': 'some reason' }];
      await broadcastCommitAndReveal(load().service.transport, pairOf(1)).catch(() => undefined);
      expect(stored()).toEqual([]);
    });
  });

  describe('the check of the pair does not answer', () => {
    const outage = () => { throw new Error('upstream down'); };

    it('a wallet signs elsewhere: the pair is stored, an unknown payment is told as absent, and a later one still gets its reveal', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const node = stubNode();
        node.check = outage;
        const pair = pairOf(1);
        const { service } = load(KnownOrdinalWalletType.xpub);
        const failure = await broadcastCommitAndReveal(service.transport, pair).catch((e: unknown) => e);
        expect((failure as InscribeInputError).code).toBe('package-check-unavailable');
        expect([revealsStored(), service.sending(), service.storingFailed()]).toEqual([[pair.revealTxId], false, false]);

        const sent: string[] = [];
        node.single = (raw) => { sent.push(raw); return new Response(pair.revealTxId); };
        const absent = vi.fn();
        node.where.set(pair.revealTxId, 'unanswered');
        const followed = service.sendOncePaymentIsFound(pair.commitTxId, absent);
        await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS - 1);
        expect(absent).not.toHaveBeenCalled();
        node.where.set(pair.revealTxId, 'missing');
        await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS);
        expect(absent).toHaveBeenCalledTimes(1);
        expect([sent, revealsStored()]).toEqual([[], [pair.revealTxId]]);
        node.where.set(pair.commitTxId, 'mempool');
        await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS);
        expect(await followed).toBe(true);
        expect(sent).toEqual([pair.revealHex]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a wallet signs elsewhere and the storage is full: the page holds the pair itself', async () => {
      const node = stubNode();
      node.check = outage;
      const pair = pairOf(1);
      const { service } = load(KnownOrdinalWalletType.xpub);
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await broadcastCommitAndReveal(service.transport, pair).catch(() => undefined);
      expect([service.storingFailed(), service.unstored().map((r) => r.reveal.hex)]).toEqual([false, [pair.revealHex]]);
    });

    it('a lookup that began before the pair came and is stored after it: the page still holds the pair, and its reveal goes out', async () => {
      const node = stubNode();
      const [earlier, pair] = [pairOf(1), pairOf(2)];
      const { service } = load(KnownOrdinalWalletType.xpub);
      node.check = outage;
      await broadcastCommitAndReveal(service.transport, earlier).catch(() => undefined);
      expect(revealsStored()).toEqual([earlier.revealTxId]);

      let answer: () => void = () => undefined;
      node.beforeStatus = () => new Promise<void>((resolve) => { answer = resolve; });
      const lookup = service.sendMissing();
      node.beforeStatus = () => undefined;

      // The list still fits without the new pair, and no longer with it.
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        if (value.includes(pair.revealHex)) throw new DOMException('full', 'QuotaExceededError');
        setItem.call(this, key, value);
      });
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await broadcastCommitAndReveal(service.transport, pair).catch(() => undefined);
      expect(service.unstored().map((r) => r.reveal.hex)).toEqual([pair.revealHex]);

      answer();
      await lookup;
      expect(stored().map((r) => [r.reveal.txid, r.status])).toEqual([[earlier.revealTxId, 'commit-missing']]);
      expect(service.unstored().map((r) => r.reveal.hex)).toEqual([pair.revealHex]);

      const sent: string[] = [];
      node.single = (raw) => { sent.push(raw); return new Response(pair.revealTxId); };
      node.where.set(pair.commitTxId, 'mempool');
      expect(await service.sendOncePaymentIsFound(pair.commitTxId)).toBe(true);
      expect(sent).toEqual([pair.revealHex]);

      node.where.set(pair.revealTxId, 'confirmed');
      await service.sendMissing();
      expect(service.unstored()).toEqual([]);
    });

    it('the wallet signs in this browser: nobody else has the payment, so nothing is stored', async () => {
      const node = stubNode();
      node.check = outage;
      await broadcastCommitAndReveal(load().service.transport, pairOf(1)).catch(() => undefined);
      expect(stored()).toEqual([]);
    });
  });

  it('a mint stored in another tab during the lookup survives it', async () => {
    const node = stubNode();
    const [first, second] = [pairOf(1), pairOf(2)];
    await broadcastCommitAndReveal(load().service.transport, first).catch(() => undefined);
    const other = localStorage.getItem(KEY)!;
    localStorage.clear();
    await broadcastCommitAndReveal(load().service.transport, second).catch(() => undefined);
    const mine = localStorage.getItem(KEY)!;

    node.where.set(second.revealTxId, 'confirmed');
    node.beforeStatus = () => {
      node.beforeStatus = () => undefined;
      localStorage.setItem(KEY, JSON.stringify([...JSON.parse(other), ...JSON.parse(mine)]));
    };
    await load().service.sendMissing();
    expect(Object.fromEntries(stored().map((r) => [r.reveal.txid, r.status]))).toEqual({
      [first.revealTxId]: 'pending', [second.revealTxId]: 'confirmed',
    });
  });

  it('an unfinished mint never gives way; when space runs out confirmed ones go, oldest first', async () => {
    const node = stubNode();
    const pairs = Array.from({ length: 13 }, (_, i) => pairOf(i + 1));
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now++);
    const { service } = load();
    for (const p of pairs.slice(0, 12)) await broadcastCommitAndReveal(service.transport, p).catch(() => undefined);
    expect(revealsStored()).toHaveLength(12);

    // The second and third have confirmed; the browser has room for no more than it holds now.
    for (const p of pairs.slice(1, 3)) node.where.set(p.revealTxId, 'confirmed');
    await load().service.sendMissing();
    const room = localStorage.getItem(KEY)!.length + 20;
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (v.length > room) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, k, v);
    });
    await broadcastCommitAndReveal(load().service.transport, pairs[12]).catch(() => undefined);
    expect(new Set(revealsStored())).toEqual(new Set(pairs.filter((_, i) => i !== 1).map((p) => p.revealTxId)));
  });
});
