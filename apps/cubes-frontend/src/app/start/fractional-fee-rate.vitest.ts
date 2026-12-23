/**
 * @test-kind unit
 * Real:   StartComponent class through Angular DI (no template) with its own mint gate
 *         (validateInscribeOperation), the SDK's InscribeMintOrchestrator building the real commit
 *         and reveal, PastMintsService, Cat21Service, UtxoContentScanner and WalletService
 *         (ordpool-sdk, constructed as in app.config.ts)
 * Faked:  fetch -> the esplora UTXO list and fee estimate and both ord `/output` answers for the
 *         one clean coin; the signature -> a prompt that records the unsigned PSBT and stops there,
 *         so nothing is broadcast; WalletService storage -> an in-memory watch-only identity;
 *         environment -> the real one with loopback hosts and a regtest tip
 * Proves: a fractional fee rate (1.5 sat/vB) passes the page's gate and the SDK's and reaches the
 *         signature, and a rate under Bitcoin Core's relay floor (0.1 sat/vB) is refused before it;
 *         the cost line's size is the SDK simulation's commit plus reveal and follows a change to
 *         the cube.
 *         Seam test, load-bearing: the gate is the SDK's, and only a consumer composing it with its
 *         own form can show the click gets through.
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
  KnownOrdinalWalletType,
  LAST_CONNECTED_WALLET,
  Network,
  roundFeeRate,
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

import { environment } from '../../environments/environment';
import { bitcoinNetwork, cat21Config } from '../shared/sdk-tokens';
import { PastMintsService } from '../services/past-mints.service';
import { PriceService } from '../services/price.service';
import { SideImageProbeService } from './side-image-probe.service';
import { StartComponent } from './start.component';

const dummy = getDummyKeypair(toScureNetwork(Network.Regtest));
const IDENTITY = { ordinals: dummy.addressP2TR, payment: dummy.addressP2WPKH };

/** The only coin the wallet holds; clean, and covers the mint many times over. */
const COIN: TxnOutput = electrsConfirmedUtxoFixture({ txid: 'c'.repeat(64), vout: 0, value: 300_000 });
const COIN_OUTPOINT = `${COIN.txid}:${COIN.vout}`;

const VALID_SIDE = `${'a'.repeat(64)}i0`;

/** A Response the SDK's fetch helpers read: status plus a JSON body. */
function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/**
 * The network as the SDK sees it: the esplora UTXO list and fee estimate and
 * both ord `/output` answers for the one coin. Anything else, a broadcast
 * included, is a request this spec did not expect and fails loudly.
 */
function stubNetwork(): void {
  const output = cleanOutputFixture();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${environment.mempoolApiUrl}/api/address/${IDENTITY.payment}/utxo`) return json([COIN]);
    if (url === `${environment.mempoolApiUrl}/api/v1/fees/precise`) return json(preciseFeesFixture());
    if (url === `${environment.ordApiUrl}/output/${COIN_OUTPOINT}`) return json(output.ord);
    if (url === `${environment.cat21OrdApiUrl}/output/${COIN_OUTPOINT}`) return json(output.cat21Ord);
    throw new Error(`unexpected request in spec: ${url}`);
  }));
}

/** In-memory `StorageLike` holding the watch-only identity WalletService restores. */
/** The wallet storage, holding the given identity as the last connected wallet, or no wallet. */
function storageWith(identity: { ordinals: string; payment: string } | null) {
  const map = new Map<string, string>(identity === null ? [] : [[LAST_CONNECTED_WALLET, JSON.stringify({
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
  mintGateError(): string | null;
  totalVsize(): number | null;
  totalSpendLabel(): string;
  totalSpendSatText(): string;
  totalSpendFiatText(): string;
  totalSpendSats(): number | null;
  count(n: number): string;
  priceChecking(): boolean;
  previewUpToDate(): boolean;
  setFeePreset(rate: number): void;
  pickFeeRate(rate: number): void;
  mintUserMessage(): string | null;
  mintState(): string;
  revealVerdict(): { revealWeight: number; limit: number; tooHeavy: boolean } | null;
  weightShare(verdict: { revealWeight: number; limit: number }): number;
  sat(sats: number): string;
  fiat(sats: number): string;
  selectedRow(): { simulation: { commitFeeSats: number; revealFeeSats: number }; preview: { tipSats: number | null; postageSats: number } | null } | null;
  revealCost(row: { simulation: { revealFeeSats: number }; preview: { tipSats: number | null } | null }): number;
  mintError(): string | null;
  mintFormData: { (): { feeRate: number }; update(fn: (v: Record<string, unknown>) => Record<string, unknown>): void };
  recommendedFees(): { fastestFee: number } | null;
  priceBeforeCheckout(): { sats: number; estimate: boolean } | null;
  priceBeforeCheckoutLabel(): string;
  feeRateText(): string;
  feeRateError(): string | null;
  onFeeRateInput(raw: string): void;
}

function startComponent(feeRate: number, btcUsd?: number, connected = true): { component: StartView; pastMints: PastMintsService } {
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
      ...(btcUsd === undefined ? [] : [{ provide: PriceService, useValue: { getBtcUsd: () => of(btcUsd === null ? null : { usd: btcUsd, time: Date.now() / 1000 }) } }]),
      provideZonelessChangeDetection(),
      provideRouter([]),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: NgbModal, useValue: { open: vi.fn() } },
      { provide: cat21Config, useValue: config },
      { provide: bitcoinNetwork, useValue: Network.Regtest },
      { provide: Cat21Service, useFactory: () => new Cat21Service(config, Network.Regtest) },
      { provide: UtxoContentScanner, useFactory: () => new UtxoContentScanner(config) },
      { provide: WalletService, useFactory: () => new WalletService({ storage: storageWith(connected ? IDENTITY : null), network: Network.Regtest }) },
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
    feeRate,
  }));
  TestBed.tick();
  return { component, pastMints };
}

/** Waits until the page's own state says the click can go. */
async function mintReady(component: StartView): Promise<void> {
  await vi.waitFor(() => {
    TestBed.tick();
    if (!component.canMint()) throw new Error('mint not ready yet');
  }, { timeout: 5_000, interval: 25 });
}

/**
 * The real orchestrator's mint, with a signature step that records the
 * unsigned transaction it was handed and stops. Reaching it means every gate
 * before the signature let the click through.
 */
function stopAtSignature(component: StartView): { signed: unknown[] } {
  const reached = { signed: [] as unknown[] };
  const real = component.orch.mint.bind(component.orch);
  vi.spyOn(component.orch, 'mint').mockImplementation(() => real(async (unsigned: unknown) => {
    reached.signed.push(unsigned);
    throw new Error('the mint reached the signature');
  }));
  return reached;
}

describe('a fractional fee rate reaches the signature', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('mints at 1.5 sat/vB: the page and the SDK gate let it through to the wallet', async () => {
    stubNetwork();
    const { component } = startComponent(1.5);
    await mintReady(component);
    const reached = stopAtSignature(component);

    await component.mint();

    expect(component.mintGateError()).toBeNull();
    expect(reached.signed).toHaveLength(1);
    expect(component.mintError()).toContain('the mint reached the signature');
  });

  it('refuses 0.05 sat/vB, under the relay floor, before anything is built', async () => {
    stubNetwork();
    const { component } = startComponent(0.05);
    // Given the page every chance to call it ready: the wallet's coins are
    // read the same as in the case above.
    await vi.waitFor(() => {
      TestBed.tick();
      if (component.orch.getSnapshot().state !== 'ready') throw new Error(`orchestrator is ${component.orch.getSnapshot().state}`);
    }, { timeout: 4_000, interval: 25 });
    const reached = stopAtSignature(component);

    expect(component.canMint()).toBe(false);
    await component.mint();
    expect(reached.signed).toEqual([]);
    expect(component.orch.mint).not.toHaveBeenCalled();
  });
});

describe('the cost line shows the size the SDK simulates', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  /** The simulation the orchestrator holds for the one coin. */
  const simulated = (component: StartView) =>
    component.orch.getSnapshot().simulations.find((s) => s.utxo.txid === COIN.txid)?.simulation ?? null;

  it('is commit plus reveal from the simulation, and grows with the title', async () => {
    stubNetwork();
    const { component } = startComponent(10);
    await mintReady(component);

    const before = simulated(component);
    expect(before).not.toBeNull();
    // Details reads the parts of the price from the same coin's simulation
    // and preview, handed through unchanged.
    const snapshotRow = component.orch.getSnapshot().simulations.find((s) => s.utxo.txid === COIN.txid);
    expect(component.selectedRow()?.simulation).toBe(snapshotRow?.simulation);
    expect(component.selectedRow()?.preview).toBe(snapshotRow?.preview);
    expect(snapshotRow?.preview?.postageSats).toBeGreaterThan(0);
    expect(component.totalVsize()).toBe(before?.combinedVsize);
    expect(before?.combinedVsize).toBe((before?.commitVsize ?? 0) + (before?.revealVsize ?? 0));

    // The title is inscribed with the cube, so a longer one is a heavier
    // reveal. The page passes the new body to the orchestrator, which
    // simulates again; the cost line reads that answer.
    component.mintFormData.update((v) => ({ ...v, title: 'A cube with a much longer title than before' }));
    await vi.waitFor(() => {
      TestBed.tick();
      const after = simulated(component);
      if (!after || after.revealVsize === before?.revealVsize) throw new Error('not simulated again yet');
    }, { timeout: 4_000, interval: 25 });

    const after = simulated(component);
    expect(after?.revealVsize).toBeGreaterThan(before?.revealVsize ?? Infinity);
    expect(component.totalVsize()).toBe(after?.combinedVsize);
  });
});

describe('the cost line and Details carry fiat when a live rate is known', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  // Regtest serves no /api/v1/prices, so the e2e lanes show sats only; here
  // the price is the one collaborator faked, at a round 60 000 USD/BTC.
  it('adds the dollar amount to the price and to each part, and leaves it off without a rate', async () => {
    stubNetwork();
    const { component } = startComponent(10, 60_000);
    await mintReady(component);
    await vi.waitFor(() => {
      TestBed.tick();
      if (!component.totalSpendLabel().includes('$')) throw new Error('rate not applied yet');
    }, { timeout: 4_000, interval: 25 });

    expect(component.totalSpendLabel()).toMatch(/^\d[\d\u202f\u00a0 ]*\u00a0sats \(\$\d+\.\d{2}\)$/);
    // The cost line shows the same text as two units, so it can break
    // between them and nowhere else.
    expect(component.totalSpendSatText()).toMatch(/^\d[\d\u202f\u00a0]*\u00a0sats$/);
    expect(component.totalSpendFiatText()).toMatch(/^\(\$\d+\.\d{2}\)$/);
    expect(`${component.totalSpendSatText()} ${component.totalSpendFiatText()}`).toBe(component.totalSpendLabel());
    // Each part of the ledger: the sats in their cell (the number keeps its
    // unit, U+00A0) and the dollars in theirs; 546 sats at 60 000 USD/BTC is
    // 0.3276 USD.
    expect(component.sat(546)).toBe('546\u00a0sats');
    expect(component.fiat(546)).toBe('$0.33');
  });

  it('shows sats only when no rate is known', async () => {
    stubNetwork();
    const { component } = startComponent(10, undefined);
    await mintReady(component);
    expect(component.sat(546)).toBe('546\u00a0sats');
    // No rate, no figure: the fiat cell stays empty rather than show a guess.
    expect(component.fiat(546)).toBe('');
    expect(component.totalSpendFiatText()).toBe('');
    expect(component.totalSpendSatText()).toBe(component.totalSpendLabel());
  });
});

describe('the parts of the price add up to the coin, from the SDK preview', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('change + tip + postage + fees = the coin, and the price is what does not come back', async () => {
    stubNetwork();
    const { component } = startComponent(10);
    await mintReady(component);
    const preview = component.orch.getSnapshot().simulations.find((s) => s.utxo.txid === COIN.txid)?.preview;
    expect(preview).toBeTruthy();
    if (!preview) return;

    // This coin covers the mint many times over, so change comes back and a
    // tip is paid: every part is present.
    expect(preview.changeSats).toBeGreaterThan(0);
    expect(preview.tipSats).toBeGreaterThan(0);
    expect((preview.changeSats ?? 0) + (preview.tipSats ?? 0) + preview.postageSats + preview.totalFeeSats).toBe(COIN.value);

    expect(component.totalSpendSats()).toBe(preview.totalSpentSats);
    expect(component.totalSpendSats()).toBe(COIN.value - (preview.changeSats ?? 0));

    // The lines Details shows: Commit, Reveal (its network fee plus the tip to
    // HAUS HOPPE) and the postage add up to the price, and with
    // the change to the coin.
    const row = component.selectedRow();
    expect(row).not.toBeNull();
    if (!row) return;
    const commit = row.simulation.commitFeeSats;
    const reveal = component.revealCost(row);
    expect(reveal).toBe(row.simulation.revealFeeSats + (preview.tipSats ?? 0));
    expect(commit + reveal + preview.postageSats).toBe(component.totalSpendSats());
    expect(commit + reveal + preview.postageSats + (preview.changeSats ?? 0)).toBe(COIN.value);
  });

  it('the relay-limit bar reads the SDK verdict, its share of the limit capped at the whole bar', async () => {
    stubNetwork();
    const { component } = startComponent(10);
    await mintReady(component);
    const verdict = component.revealVerdict();
    expect(verdict).toEqual(component.orch.getSnapshot().revealWeight);
    expect(verdict?.tooHeavy).toBe(false);
    expect(verdict?.limit).toBe(400_000);

    expect(component.weightShare({ revealWeight: 100_000, limit: 400_000 })).toBe(25);
    expect(component.weightShare({ revealWeight: 500_000, limit: 400_000 })).toBe(100);
  });
});

describe('every number in the checkout is grouped the same way', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('a count in Details uses the separator of the cost line', async () => {
    stubNetwork();
    const { component } = startComponent(10);
    await mintReady(component);
    const total = component.totalSpendSats() ?? 0;
    expect(total).toBeGreaterThan(999);
    // The cost line's sat figure is exactly what count() writes for it, so a
    // size, a weight or a coin value in Details reads with the same grouping.
    expect(component.totalSpendLabel().startsWith(`${component.count(total)}\u00a0sats`)).toBe(true);
    // The separator the cost line groups with, applied to the relay limit.
    const group = component.totalSpendLabel().match(/^\d{1,3}(\D)\d{3}/)?.[1];
    expect(group).toBeDefined();
    expect(component.count(400_000)).toBe(`400${group}000`);
  });
});

describe('a failed coin read is reported as a read, not as a send', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('electrs answering 503 on the UTXO list says the coins could not be loaded', async () => {
    stubNetwork();
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(`/api/address/${IDENTITY.payment}/utxo`)) return new Response('Service Unavailable', { status: 503 });
      return answer(input, init);
    }));
    const { component } = startComponent(10);
    await vi.waitFor(() => {
      TestBed.tick();
      if (component.mintState() !== 'error') throw new Error(`state is ${component.mintState()}`);
    }, { timeout: 4_000, interval: 25 });

    // The SDK's shared sentence for coins that could not be read (failureCode
    // coins-unavailable), not a send failure.
    expect(component.mintUserMessage()).toBe('The coins in your wallet could not be loaded. Check your connection and reload the page.');
    expect(component.mintUserMessage()).not.toMatch(/not (been )?sent|was not broadcast/i);
  });
});

describe('Mint waits for a changed fee rate to reach the SDK', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('is disabled while the field holds a rate the orchestrator has not taken yet', async () => {
    stubNetwork();
    // 11, not the form's initial rate, which the live recommendation replaces
    // until the reader picks one.
    const { component } = startComponent(11);
    await mintReady(component);

    // The reader raises the rate. Until the debounced field reaches the
    // orchestrator, the cost on screen and the coin it would spend belong to
    // the old rate.
    component.mintFormData.update((v) => ({ ...v, feeRate: 13 }));
    TestBed.tick();
    expect(component.orch.getSnapshot().feeRate).toBe(11);
    expect(component.canMint()).toBe(false);

    await vi.waitFor(() => {
      TestBed.tick();
      if (component.orch.getSnapshot().feeRate !== 13 || !component.canMint()) throw new Error('rate not taken yet');
    }, { timeout: 4_000, interval: 25 });
  });
});

describe('Mint waits for the SDK preview of the current inputs', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('locks the button at once when a recommended rate is clicked, and frees it once the preview is current', async () => {
    stubNetwork();
    const { component } = startComponent(10);
    await mintReady(component);
    expect(component.priceChecking()).toBe(false);

    // A rate from the bar reaches the orchestrator at once; its preview is
    // stale from that moment until the recompute for 12 sat/vB has finished.
    component.setFeePreset(12);
    TestBed.tick();
    expect(component.previewUpToDate()).toBe(false);
    expect(component.priceChecking()).toBe(true);
    expect(component.canMint()).toBe(false);

    await vi.waitFor(() => {
      TestBed.tick();
      if (!component.canMint()) throw new Error('preview not current yet');
    }, { timeout: 4_000, interval: 25 });
    expect(component.previewUpToDate()).toBe(true);
    expect(component.priceChecking()).toBe(false);
  });

  it('locks on the SDK preview alone, with the form untouched', async () => {
    stubNetwork();
    const { component } = startComponent(10);
    await mintReady(component);

    // An input change the page's form did not make: only the SDK knows its
    // preview is stale, and the button has to follow it.
    component.orch.setFeeRate(12);
    TestBed.tick();
    expect(component.previewUpToDate()).toBe(false);
    expect(component.priceChecking()).toBe(true);
    expect(component.canMint()).toBe(false);
  });

  it('a mint() call on a stale preview is refused before any signature', async () => {
    stubNetwork();
    const { component } = startComponent(10);
    await mintReady(component);

    component.orch.setFeeRate(12);
    let signed = 0;
    const refusal = await component.orch.mint(async () => { signed++; throw new Error('reached the signature'); })
      .then(() => null, (e: unknown) => e);

    expect(signed).toBe(0);
    expect((refusal as { code?: string } | null)?.code).toBe('funding-preview-stale');
    expect(component.orch.getSnapshot().failureCode).toBe('preview-stale');
    expect(component.orch.getSnapshot().userMessage).toBe('The price changed while you clicked. Check the new total and try again.');
  });
});

/**
 * Before the checkout the form names a price: the SDK's simulation of this
 * cube at the form's fee rate, and that rate is the mempool's live "High"
 * rate until the reader picks one.
 */
describe('before the checkout: the live fee rate and the price estimate', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('takes the live High rate in place of the initial one', async () => {
    stubNetwork();
    const { component } = startComponent(10);
    await vi.waitFor(() => {
      TestBed.tick();
      const live = component.recommendedFees()?.fastestFee;
      if (live === undefined || component.mintFormData().feeRate !== live) throw new Error(`fee rate is ${component.mintFormData().feeRate}`);
    }, { timeout: 4_000, interval: 25 });
    // The live rate, as the SDK rounds the captured answer, not the initial 10.
    expect(component.mintFormData().feeRate).toBe(roundFeeRate(preciseFeesFixture().fastestFee));
    expect(component.mintFormData().feeRate).not.toBe(10);
  });

  it('keeps a rate the reader set', async () => {
    stubNetwork();
    const { component } = startComponent(11);
    await vi.waitFor(() => {
      TestBed.tick();
      if (!component.recommendedFees()) throw new Error('no live rates yet');
    }, { timeout: 4_000, interval: 25 });
    TestBed.tick();
    expect(component.mintFormData().feeRate).toBe(11);
  });

  it('keeps a rate the reader picked before the live rates arrived, even the initial one', async () => {
    stubNetwork();
    const { component } = startComponent(10);
    component.pickFeeRate(10);
    await vi.waitFor(() => {
      TestBed.tick();
      if (!component.recommendedFees()) throw new Error('no live rates yet');
    }, { timeout: 4_000, interval: 25 });
    TestBed.tick();
    expect(component.mintFormData().feeRate).toBe(10);
  });

  it('prices the cube without a wallet, and the price follows the rate', async () => {
    stubNetwork();
    const { component } = startComponent(11, undefined, false);
    let atEleven = 0;
    await vi.waitFor(() => {
      TestBed.tick();
      const price = component.priceBeforeCheckout();
      if (price === null || component.mintFormData().feeRate !== 11) throw new Error('no estimate yet');
      atEleven = price.sats;
    }, { timeout: 4_000, interval: 25 });
    expect(component.priceBeforeCheckout()?.estimate).toBe(true);
    expect(component.priceBeforeCheckoutLabel()).toMatch(/^\d{1,3}(\u00a0\d{3})*\u00a0sat/);
    component.mintFormData.update((v) => ({ ...v, feeRate: 22 }));
    await vi.waitFor(() => {
      TestBed.tick();
      const price = component.priceBeforeCheckout();
      if (price === null || price.sats === atEleven) throw new Error('estimate has not followed the rate');
    }, { timeout: 4_000, interval: 25 });
    expect(component.priceBeforeCheckout()?.sats).toBeGreaterThan(atEleven);

    // A wallet that pays from a p2wpkh coin, the typical coin the estimate
    // assumes, is charged the estimate to the sat: fees, the cube's postage
    // and the tip. With the wallet the line carries that exact price.
    TestBed.resetTestingModule();
    stubNetwork();
    const connected = startComponent(22).component;
    await mintReady(connected);
    expect(connected.priceBeforeCheckout()).toEqual({ sats: connected.totalSpendSats(), estimate: false });
    expect(connected.totalSpendSats()).toBe(component.priceBeforeCheckout()?.sats);
  });
});

/**
 * The fee field is text read by the SDK's parseFeeRateInput: what the reader
 * types stands as typed, a rate the SDK refuses keeps its message and Mint off,
 * and a usable rate, comma or dot, reaches the form.
 */
describe('the fee field', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('keeps a refused rate as typed, with the SDK message, and Mint off', async () => {
    stubNetwork();
    const { component } = startComponent(11);
    await mintReady(component);
    component.onFeeRateInput('0,05');
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve, 200));
    TestBed.tick();
    expect(component.feeRateText()).toBe('0,05');
    expect(component.feeRateError()).toBe('Enter at least 0.1 sat/vB; lower rates do not relay.');
    expect(component.mintFormData().feeRate).toBe(11);
    expect(component.canMint()).toBe(false);
  });

  it('takes a comma rate and leaves the text as typed', async () => {
    stubNetwork();
    const { component } = startComponent(11);
    component.onFeeRateInput('2,5');
    TestBed.tick();
    expect(component.mintFormData().feeRate).toBe(2.5);
    expect(component.feeRateText()).toBe('2,5');
    expect(component.feeRateError()).toBeNull();
  });
});
