/**
 * @test-kind unit
 * Real:   OpenMintsService, OpenSendsService and the SDK's list of open sends
 * Faked:  the history (this browser stored nothing) and "My cubes", which here only takes notes; no node is asked
 * Proves: a mint whose pair the browser had no room for lands in "My cubes" with its six sides once it went out, once and not before
 */
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Cat21Service, Network } from 'ordpool-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MintHistoryService } from './mint-history.service';
import { OpenMintsService } from './open-mints.service';
import { OpenSendsService } from './open-sends.service';
import { type PastMint, PastMintsService } from './past-mints.service';

const COMMIT = { txid: 'c1'.repeat(32), hex: 'c1' };
const REVEAL = { txid: 'e1'.repeat(32), hex: 'e1' };
const WALLET = { paymentAddress: 'bcrt1qpay', ordinalsAddress: 'bcrt1pord' };
const SIDES = ['1', '2', '3', '4', '5', '6'].map((n) => `${n.repeat(64)}i0`);

async function failedMint(state: 'sent' | 'unclear') {
  const pastMints = signal<Omit<PastMint, 'createdAt'>[]>([]);
  TestBed.configureTestingModule({ providers: [
    provideZonelessChangeDetection(),
    { provide: Cat21Service, useValue: { mempoolApiUrl: 'http://node.test' } },
    { provide: MintHistoryService, useValue: {
      entries: signal([]), checked: signal({}), removed: signal(new Set()), showSent: () => Promise.resolve(), refresh: () => Promise.resolve(),
    } },
    { provide: PastMintsService, useValue: {
      pastMints, moveReplaced: () => undefined, record: (mint: Omit<PastMint, 'createdAt'>) => pastMints.update((all) => [...all, mint]),
    } },
  ] });
  const { sends } = TestBed.inject(OpenSendsService);
  await TestBed.inject(OpenMintsService).follow({ pair: { commit: COMMIT, reveal: REVEAL }, startedAt: 0, sides: SIDES, wallet: WALLET }, () => undefined);
  const add = (contentId: string) => sends.add({
    action: 'inscribe', state, sentence: 'x', failureCode: undefined, network: Network.Regtest, sendingAddress: WALLET.paymentAddress, coins: [],
    txid: COMMIT.txid, isTxidFixed: true, second: REVEAL, isStored: false, contentId,
  });
  add('first');
  TestBed.tick();
  return { pastMints, sends };
}

describe('a failed mint whose pair this browser could not store', () => {
  afterEach(() => { TestBed.resetTestingModule(); vi.restoreAllMocks(); });

  it('went out after all: "My cubes" gets it with its six sides, once', async () => {
    const { pastMints, sends } = await failedMint('sent');
    const expected = [{ commitTxId: COMMIT.txid, revealTxId: REVEAL.txid, ordinalsAddress: WALLET.ordinalsAddress, inscriptionIds: SIDES }];
    expect(pastMints()).toEqual(expected);
    sends.close(sends.list[0].id);
    TestBed.tick();
    expect(pastMints()).toEqual(expected);
  });

  it('nobody knows yet: "My cubes" does not claim it', async () => {
    expect((await failedMint('unclear')).pastMints()).toEqual([]);
  });
});
