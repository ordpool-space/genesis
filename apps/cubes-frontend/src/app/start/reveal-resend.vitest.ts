/**
 * @test-kind unit
 * Real:   StartComponent class through Angular DI (no template), its own esplora inscribe
 *         transport, PastMintsService, Cat21Service, UtxoContentScanner and WalletService
 *         (ordpool-sdk, constructed as in app.config.ts)
 * Faked:  fetch -> the esplora UTXO list and fee estimate, both ord `/output` answers for the
 *         one clean coin, and the broadcast POST the resend makes; the orchestrator's `mint`
 *         -> rejects with the SDK's own InscribeRevealPendingError (the collaborator at the
 *         boundary, so the component's recovery wiring is what runs); WalletService storage ->
 *         an in-memory map holding a persisted watch-only identity; environment -> the real one
 *         with loopback hosts and a regtest tip; SideImageProbeService -> every side renders
 * Proves: a mint that leaves the commit in a mempool without its reveal is kept with the sides it
 *         belongs to; the page sends exactly that reveal once the node has the payment, records
 *         the mint then, reads a node that has the reveal as the success it is, and keeps the
 *         signed pair for another try when the node refuses
 */
import { provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Loopback hosts and a regtest chain: the default environment's tip address is
// the '???' placeholder, which makes deriveNetwork() throw, and its hosts are
// production ones, which no unit spec names. SPREAD the real environment so a
// field added later is present here too.
vi.mock('../../environments/environment', async () => {
  const actual = await vi.importActual<typeof import('../../environments/environment')>(
    '../../environments/environment',
  );
  return {
    environment: {
      ...actual.environment,
      network: 'regtest' as const,
      mempoolApiUrl: 'http://127.0.0.1:3010',
      ordApiUrl: 'http://127.0.0.1:8081',
      cat21OrdApiUrl: 'http://127.0.0.1:8080',
      sideImageProbeBase: 'http://127.0.0.1:8081',
      haushoppeTipAddress: 'bcrt1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqvg32hk',
      cubesIndexBase: '',
      archiveBase: '',
      suggestionGalleries: [],
    },
  };
});

import {
  Cat21SdkConfig,
  Cat21Service,
  getDummyKeypair,
  InscribeMintOrchestrator,
  InscribeRevealPendingError,
  KnownOrdinalWalletType,
  LAST_CONNECTED_WALLET,
  Network,
  recordWalletHistory,
  toScureNetwork,
  TxnOutput,
  UtxoContentScanner,
  WalletService,
} from 'ordpool-sdk';
import {
  cleanOutputFixture,
} from 'ordpool-sdk/testing';
import { electrsConfirmedUtxoFixture, preciseFeesFixture } from 'ordpool-sdk/testing';
import { hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';

import { environment } from '../../environments/environment';
import { bitcoinNetwork, cat21Config } from '../shared/sdk-tokens';
import { MintHistoryService } from '../services/mint-history.service';
import { PastMint, PastMintsService } from '../services/past-mints.service';
import { SideImageProbeService } from './side-image-probe.service';
import { StartComponent } from './start.component';

const dummy = getDummyKeypair(toScureNetwork(Network.Regtest));
const IDENTITY = { ordinals: dummy.addressP2TR, payment: dummy.addressP2WPKH };

/** The only coin the wallet holds; clean, and covers the mint many times over. */
const COIN: TxnOutput = electrsConfirmedUtxoFixture({ txid: 'c'.repeat(64), vout: 0, value: 300_000 });
const COIN_OUTPOINT = `${COIN.txid}:${COIN.vout}`;

const VALID_SIDE = `${'a'.repeat(64)}i0`;
const BROADCAST_URL = `${environment.mempoolApiUrl}/api/tx`;

/** A real transaction that spends `txid`'s first output. */
function spend(txid: string): { txid: string; hex: string } {
  const tx = new Transaction({ allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });
  tx.addOutput({ script: hex.decode(`0014${'11'.repeat(20)}`), amount: 1_000n });
  tx.addInput({ txid, index: 0, witnessUtxo: { script: hex.decode(`5120${'22'.repeat(32)}`), amount: 2_000n }, finalScriptWitness: [new Uint8Array(64).fill(1)] });
  return { txid: tx.id, hex: hex.encode(tx.extract()) };
}

/** The recovery the SDK hands out when the commit may be out and the reveal is not. */
const { txid: COMMIT_TXID, hex: COMMIT_HEX } = spend(COIN.txid);
const { txid: REVEAL_TXID, hex: REVEAL_HEX } = spend(COMMIT_TXID);

/** What the SDK stores beside the pair, to get the amount back if the inscription can no longer go through. */
const ONE_TIME_KEY = '07'.repeat(32);

function revealPendingError(): InscribeRevealPendingError {
  return new InscribeRevealPendingError({
    commitTxId: COMMIT_TXID,
    revealTxId: REVEAL_TXID,
    commitAddress: 'bcrt1pcommitaddress',
    commitHex: COMMIT_HEX,
    revealHex: REVEAL_HEX,
    reason: 'reveal not validated',
    kept: true,
  });
}

/** A Response the SDK's fetch helpers read: status plus a JSON body. */
function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/** Every single transaction sent, in order, and what the node has. */
interface Broadcasts {
  bodies: string[];
  /** The transactions the node knows. */
  has: Set<string>;
  /** What the node answers next. */
  answer: () => Response;
}

/**
 * The network as the SDK sees it: the esplora UTXO list and fee estimate, both
 * ord `/output` answers for the one coin, and the broadcast endpoint. Anything
 * else is a request this spec did not expect and fails loudly.
 */
function stubNetwork(): Broadcasts {
  const broadcasts: Broadcasts = { bodies: [], has: new Set([COMMIT_TXID]), answer: () => new Response(REVEAL_TXID, { status: 200 }) };
  const output = cleanOutputFixture();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === BROADCAST_URL) {
      broadcasts.bodies.push(String(init?.body ?? ''));
      const response = broadcasts.answer();
      if (response.ok) broadcasts.has.add(REVEAL_TXID);
      return response;
    }
    const looked = /\/api\/tx\/([0-9a-f]{64})$/.exec(url);
    if (looked) {
      return broadcasts.has.has(looked[1]) ? json({ txid: looked[1], status: { confirmed: false } }) : new Response('Transaction not found', { status: 404 });
    }
    if (/\/outspend\/\d+$/.test(url)) return json({ spent: false });
    if (url === `${environment.mempoolApiUrl}/api/address/${IDENTITY.payment}/utxo`) return json([COIN]);
    if (url === `${environment.mempoolApiUrl}/api/v1/fees/precise`) return json(preciseFeesFixture());
    if (url === `${environment.ordApiUrl}/output/${COIN_OUTPOINT}`) return json(output.ord);
    if (url === `${environment.cat21OrdApiUrl}/output/${COIN_OUTPOINT}`) return json(output.cat21Ord);
    throw new Error(`unexpected request in spec: ${url}`);
  }));
  return broadcasts;
}

/** In-memory `StorageLike` holding the watch-only identity WalletService restores. */
function storageWith(identity: { ordinals: string; payment: string }) {
  const map = new Map<string, string>([[LAST_CONNECTED_WALLET, JSON.stringify({
    type: KnownOrdinalWalletType.xpub,
    ordinalsAddress: identity.ordinals,
    ordinalsPublicKey: hex.encode(dummy.dummyPublicKey),
    paymentAddress: identity.payment,
    paymentPublicKey: hex.encode(dummy.dummyPublicKey),
    signingSupported: true,
  })]]);
  return {
    getValue: (k: string) => map.get(k) ?? null,
    setValue: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
}

/** The component's protected and private members this spec reads. */
interface StartView {
  orch: InscribeMintOrchestrator;
  canMint(): boolean;
  mint(): Promise<void>;
  openMint(): { commitTxId: string; sides: string[] } | null;
  openMintWentOut(): string | null;
  mintAnother(): void;
  mintFormData: { update(fn: (v: Record<string, unknown>) => Record<string, unknown>): void };
}

function startComponent(): { component: StartView; pastMints: PastMintsService; history: MintHistoryService } {
  const config: Cat21SdkConfig = {
    mempoolApiUrl: environment.mempoolApiUrl,
    cat21ApiUrl: 'http://127.0.0.1:3011',
    ordApiUrl: environment.ordApiUrl,
    cat21OrdApiUrl: environment.cat21OrdApiUrl,
    // Regtest with the rare palindrome check off: a coin's content is what the spec puts on it.
    contentScan: { network: Network.Regtest, rarePalindromes: 'off' },
  };
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: NgbModal, useValue: { open: vi.fn() } },
      { provide: cat21Config, useValue: config },
      { provide: bitcoinNetwork, useValue: Network.Regtest },
      { provide: Cat21Service, useFactory: () => new Cat21Service(config, Network.Regtest) },
      { provide: UtxoContentScanner, useFactory: () => new UtxoContentScanner(config) },
      { provide: WalletService, useFactory: () => new WalletService({ storage: storageWith(IDENTITY), network: Network.Regtest }) },
      {
        provide: SideImageProbeService,
        useValue: { probe: (ids: readonly string[]) => of(Object.fromEntries(ids.map((id) => [id, 'ok']))) },
      },
    ],
  });
  const pastMints = TestBed.inject(PastMintsService);
  const component = TestBed.runInInjectionContext(() => new StartComponent()) as unknown as StartView;
  component.mintFormData.update((v) => ({
    ...v,
    inscriptionId1: VALID_SIDE, inscriptionId2: VALID_SIDE, inscriptionId3: VALID_SIDE,
    inscriptionId4: VALID_SIDE, inscriptionId5: VALID_SIDE, inscriptionId6: VALID_SIDE,
    feeRate: 10,
  }));
  TestBed.tick();
  return { component, pastMints, history: TestBed.inject(MintHistoryService) };
}

/** A mint that reaches the broadcast and leaves the reveal behind. */
async function mintLeavingRevealPending(component: StartView): Promise<InscribeRevealPendingError> {
  await vi.waitFor(() => {
    TestBed.tick();
    if (!component.canMint()) throw new Error('mint not ready yet');
  }, { timeout: 5_000, interval: 25 });
  const error = revealPendingError();
  // The SDK stores the pair with its key before it sends, and says so with `kept`.
  vi.spyOn(component.orch, 'mint').mockImplementation(async () => {
    await recordWalletHistory(TestBed.inject(MintHistoryService).transport.history.storage, {
      v: 2, kind: 'inscribe', createdAt: Date.now(), recipients: [IDENTITY.ordinals], payer: IDENTITY.payment, ordinalsAddress: IDENTITY.ordinals,
      commit: { txid: COMMIT_TXID, hex: COMMIT_HEX }, reveal: { txid: REVEAL_TXID, hex: REVEAL_HEX }, inscriptionIds: [`${REVEAL_TXID}i0`],
      commitInputs: [COIN_OUTPOINT], oneTimeKey: ONE_TIME_KEY, status: 'pending',
    });
    throw error;
  });
  await component.mint();
  await vi.waitFor(() => { expect(component.openMint()?.commitTxId).toBe(COMMIT_TXID); });
  TestBed.tick();
  return error;
}

describe('a reveal left behind can be sent again', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const SENT = 'Your inscription was sent. Waiting for it to be confirmed in a block.';
  /** The reveals the browser keeps. */
  const kept = () => (JSON.parse(localStorage.getItem('cube_wallet_history_regtest') ?? '[]') as { reveal: { hex: string | null } }[]).map((e) => e.reveal.hex);

  it('keeps the signed reveal with its one-time key and the sides it was built for, and shows the key nowhere', async () => {
    const broadcasts = stubNetwork();
    broadcasts.has.clear();
    const { component, history } = startComponent();
    await mintLeavingRevealPending(component);

    expect(component.openMint()).toEqual({ commitTxId: COMMIT_TXID, sides: Array(6).fill(VALID_SIDE), ordinalsAddress: IDENTITY.ordinals });
    expect(component.openMintWentOut()).toBeNull();
    await history.refresh();
    expect(kept()).toEqual([REVEAL_HEX]);
    const stored = JSON.parse(localStorage.getItem('cube_wallet_history_regtest') ?? '[]') as { oneTimeKey?: string }[];
    expect(stored.map((e) => e.oneTimeKey)).toEqual([ONE_TIME_KEY]);
    expect(JSON.stringify([history.entries(), history.openSends(), history.checked(), component.openMint()])).not.toContain(ONE_TIME_KEY);
    expect(localStorage.getItem('cube_past') ?? '').not.toContain(ONE_TIME_KEY);
    expect(broadcasts.bodies).toEqual([]);
  });

  it('sends exactly that reveal and records the mint once a node holds it', async () => {
    const broadcasts = stubNetwork();
    const { component, pastMints } = startComponent();
    await mintLeavingRevealPending(component);

    expect(broadcasts.bodies).toEqual([REVEAL_HEX]);
    expect(component.openMintWentOut()).toBe(SENT);
    expect(pastMints.pastMints().map((m: PastMint) => ({
      commitTxId: m.commitTxId, revealTxId: m.revealTxId, inscriptionIds: m.inscriptionIds,
    }))).toEqual([
      { commitTxId: COMMIT_TXID, revealTxId: REVEAL_TXID, inscriptionIds: Array(6).fill(VALID_SIDE) },
    ]);
  });

  it('reads a node that already holds the reveal as sent, not as a failure', async () => {
    const broadcasts = stubNetwork();
    broadcasts.answer = () => new Response('sendrawtransaction RPC error: txn-already-in-mempool', { status: 400 });
    broadcasts.has.add(REVEAL_TXID);
    const { component, pastMints } = startComponent();
    await mintLeavingRevealPending(component);

    expect(component.openMintWentOut()).toBe(SENT);
    expect(pastMints.pastMints()).toHaveLength(1);
  });

  it('keeps the pair for another try when the node refuses, and sends the same bytes then', async () => {
    const broadcasts = stubNetwork();
    broadcasts.answer = () => new Response('sendrawtransaction RPC error: min relay fee not met', { status: 400 });
    const { component, history } = startComponent();
    await mintLeavingRevealPending(component);

    expect(component.openMintWentOut()).toBe('The first transaction is out, the second is not yet. Sending it again.');
    expect(kept()).toEqual([REVEAL_HEX]);

    broadcasts.answer = () => new Response(REVEAL_TXID, { status: 200 });
    broadcasts.bodies.length = 0;
    await history.refresh();
    expect(broadcasts.bodies).toEqual([REVEAL_HEX]);
    expect(component.openMintWentOut()).toBe(SENT);
  });

  // Core says this of a coin that is gone, and also of a reveal that is in a block already.
  it('claims nothing while the node calls the coin spent and does not show the reveal, and keeps the pair', async () => {
    const broadcasts = stubNetwork();
    broadcasts.answer = () => new Response('sendrawtransaction RPC error: bad-txns-inputs-missingorspent', { status: 400 });
    const { component, history } = startComponent();
    await mintLeavingRevealPending(component);
    await history.refresh();

    expect(history.checked()[COMMIT_TXID]?.finding).toBe('unavailable');
    expect(component.openMintWentOut()).toBeNull();
    expect(kept()).toEqual([REVEAL_HEX]);

    broadcasts.has.add(REVEAL_TXID);
    await history.refresh();
    expect(component.openMintWentOut()).toBe(SENT);
  });

  it('another cube starts without the earlier mint, whose pair stays kept', async () => {
    const broadcasts = stubNetwork();
    broadcasts.has.clear();
    const { component, history } = startComponent();
    await mintLeavingRevealPending(component);
    await history.refresh();

    component.mintAnother();

    expect(component.openMint()).toBeNull();
    expect(kept()).toEqual([REVEAL_HEX]);
  });

  it('a mint that fails before anything is signed leaves nothing to follow', async () => {
    stubNetwork();
    const { component, history } = startComponent();
    await vi.waitFor(() => {
      TestBed.tick();
      if (!component.canMint()) throw new Error('mint not ready yet');
    }, { timeout: 5_000, interval: 25 });
    vi.spyOn(component.orch, 'mint').mockRejectedValue(new Error('the wallet refused to sign'));

    await component.mint();
    await history.refresh();

    expect(component.openMint()).toBeNull();
    expect(kept()).toEqual([]);
  });
});
