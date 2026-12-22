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
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';
import {
  broadcastCommitAndReveal, Cat21Service, InscribeInputError, InscribeRevealPendingError, Network, type SignedCommitAndReveal,
} from 'ordpool-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bitcoinNetwork } from '../shared/sdk-tokens';
import { PastMint, PastMintsService } from './past-mints.service';
import { SignedRevealsService } from './signed-reveals.service';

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

type Where = 'missing' | 'mempool' | 'confirmed';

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
    beforeStatus: () => undefined as void,
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(`${NODE}/api`, '');
    const status = /^\/tx\/([0-9a-f]{64})\/status$/.exec(path);
    if (status) {
      node.beforeStatus();
      const at = node.where.get(status[1]) ?? 'missing';
      return at === 'missing' ? new Response('not found', { status: 404 }) : new Response(JSON.stringify({ confirmed: at === 'confirmed' }));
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
function load(): { service: SignedRevealsService; recorded: string[] } {
  TestBed.resetTestingModule();
  const recorded: string[] = [];
  const pastMints = signal<PastMint[]>([]);
  TestBed.configureTestingModule({ providers: [
    { provide: bitcoinNetwork, useValue: Network.Regtest },
    { provide: Cat21Service, useValue: { mempoolApiUrl: NODE } },
    { provide: PastMintsService, useValue: { pastMints, record: (_c: string, reveal: string) => recorded.push(reveal) } },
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

  it('a pair the node refuses is not stored: nothing of it can be out', async () => {
    const node = stubNode();
    node.check = (hexes) => hexes.map(() => ({ allowed: false, 'reject-reason': 'min relay fee not met' }));
    await broadcastCommitAndReveal(load().service.transport, pairOf(1)).catch(() => undefined);
    expect(node.calls).toEqual(['/txs/test']);
    expect(stored()).toEqual([]);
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
