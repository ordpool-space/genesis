/**
 * @test-kind unit
 * Real:   StartComponent class through Angular DI (no template), its own InscribeMintOrchestrator,
 *         Cat21Service, UtxoContentScanner and WalletService (ordpool-sdk, constructed as in
 *         app.config.ts), FundingDroppedSelection rendered through TestBed
 * Faked:  fetch -> the esplora UTXO list (electrsConfirmedUtxoFixture, ordpool-sdk/testing), the fee
 *         estimate (preciseFeesFixture, ordpool-sdk/testing) and both ord `/output` answers per
 *         coin (cleanOutputFixture, notIndexedOutputFixture, and for an inscription off the coin's
 *         first sat builtCoinAnswers with routesForCoinAnswers for each asset's `/inscription` answer, ordpool-sdk); WalletService storage -> an
 *         in-memory map holding a persisted watch-only identity; environment -> the real one with
 *         loopback hosts, a regtest network and tip, and no cubes index or archive (vi.mock
 *         spreading vi.importActual); SideImageProbeService -> every side renders (the browser image
 *         decode it fronts); HttpClient -> HttpTestingController, nothing answered
 * Proves: a pick the SDK honours reads as the reader's pick; a pick that no longer covers at the
 *         fee rate, or that left the wallet, reads as dropped with the SDK's reason while the mint
 *         falls back to the coin the SDK resolves, or to none on expert-required; the line over the
 *         coin list is the SDK's sentence for that reason (droppedPickLine), and the coin spent
 *         instead is the checked card, or no card is checked
 */
import { Input, provideZonelessChangeDetection } from '@angular/core';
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
  CoinCardView,
  droppedPickLine,
  DroppedSelection,
  getDummyKeypair,
  InscribeMintOrchestrator,
  InscribeSnapshot,
  isFundingSelectionChangedError,
  KnownOrdinalWalletType,
  LAST_CONNECTED_WALLET,
  Network,
  shortenIdentifier,
  toScureNetwork,
  TxnOutput,
  UtxoContentScanner,
  UtxoScanState,
  WalletService,
} from 'ordpool-sdk';
import {
  builtCoinAnswers,
  CapturedCoinAnswers,
  cleanOutputFixture,
  notIndexedOutputFixture,
  OUTSPEND_ANSWERS,
  OutputFixture,
  routesForCoinAnswers,
} from 'ordpool-sdk/testing';
import { electrsConfirmedUtxoFixture, preciseFeesFixture } from 'ordpool-sdk/testing';
import { hex } from '@scure/base';

import { environment } from '../../environments/environment';
import { bitcoinNetwork, cat21Config } from '../shared/sdk-tokens';
import { FundingDroppedSelection } from './funding-dropped-selection';
import { SideImageProbeService } from './side-image-probe.service';
import { StartComponent } from './start.component';

const dummy = getDummyKeypair(toScureNetwork(Network.Regtest));
/** Watch-only identity with a SEPARATE payment address: a clean coin is auto-picked. */
const SEPARATE = { ordinals: dummy.addressP2TR, payment: dummy.addressP2WPKH };
/** Watch-only identity that keeps ordinals and spending money on ONE address. */
const ONE_ADDRESS = { ordinals: dummy.addressP2TR, payment: dummy.addressP2TR };

/** Covers the mint at LOW_RATE and not at HIGH_RATE; each case asserts both before relying on it. */
const SMALL: TxnOutput = electrsConfirmedUtxoFixture({ txid: 'c'.repeat(64), vout: 0, value: 20_000 });
/** Covers the mint at both rates. */
const BIG: TxnOutput = electrsConfirmedUtxoFixture({ txid: 'd'.repeat(64), vout: 1, value: 5_000_000 });

/**
 * `coin` carrying one ord inscription off its first sat, which the new
 * inscription goes onto, and inside the change, so it returns home
 * (`builtCoinAnswers`, ordpool-sdk).
 */
function inscribedCoin(coin: TxnOutput, inscriptionId: string): CapturedCoinAnswers {
  return builtCoinAnswers({ outpoint: `${coin.txid}:${coin.vout}`, value: coin.value, inscriptions: [{ id: inscriptionId, offset: 10_000 }] });
}
const LOW_RATE = 2;
const HIGH_RATE = 500;

const VALID_SIDE = `${'a'.repeat(64)}i0`;

const outpoint = (u: { txid: string; vout: number }) => `${u.txid}:${u.vout}`;

/** A Response the SDK's fetch helpers read: status plus a JSON body. */
function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/**
 * The network as the SDK sees it. `wallet.coins` is read on every UTXO request,
 * so a case can take a coin out of the wallet and have the next read see it
 * gone. Anything else is a request this spec did not expect and fails loudly.
 */
function stubNetwork(payment: string, wallet: { coins: TxnOutput[] }, outputs: Record<string, OutputFixture | CapturedCoinAnswers>): void {
  const urls = { ordApiUrl: environment.ordApiUrl, cat21OrdApiUrl: environment.cat21OrdApiUrl, esploraApiUrl: `${environment.mempoolApiUrl}/api` };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    // A built coin also answers each of its assets' `/inscription` lookups, as it stands at the time of the request.
    for (const output of Object.values(outputs)) {
      if (!('ordInscriptions' in output)) continue;
      const routes = routesForCoinAnswers(output, urls);
      if (url in routes) return json(routes[url]);
    }
    if (url === `${environment.mempoolApiUrl}/api/address/${payment}/utxo`) return json(wallet.coins);
    if (url === `${environment.mempoolApiUrl}/api/v1/fees/precise`) return json(preciseFeesFixture());
    for (const [op, output] of Object.entries(outputs)) {
      if (url === `${environment.ordApiUrl}/output/${op}`) return json(output.ord);
      if (url === `${environment.cat21OrdApiUrl}/output/${op}`) return json(output.cat21Ord);
      if (url === `${environment.mempoolApiUrl}/api/tx/${op.replace(':', '/outspend/')}`) return json(OUTSPEND_ANSWERS.unspent);
    }
    throw new Error(`unexpected request in spec: ${url}`);
  }));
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
  snap(): InscribeSnapshot;
  selectedUtxo(): TxnOutput | null;
  droppedSelection(): DroppedSelection | null;
  pickHonoured(): boolean;
  effectiveFundingUtxo(): TxnOutput | null;
  coinCards(): { view: CoinCardView }[];
  canMint(): boolean;
  pickUtxo(utxo: TxnOutput): void;
  toggleConsent(token: string, checked: boolean): void;
  scanUtxo(utxo: TxnOutput): void;
  scanStates(): ReadonlyMap<string, UtxoScanState>;
  setFeePreset(rate: number): void;
  mintFormData: { update(fn: (v: Record<string, unknown>) => Record<string, unknown>): void };
}

/**
 * The real StartComponent class wired the way app.config.ts wires it, with a
 * restored watch-only wallet and the six sides filled at LOW_RATE.
 */
function startComponent(identity: { ordinals: string; payment: string }): StartView {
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
      { provide: WalletService, useFactory: () => new WalletService({ storage: storageWith(identity), network: Network.Regtest }) },
      // The browser image decode is the IO this service fronts; every side renders.
      {
        provide: SideImageProbeService,
        useValue: { probe: (ids: readonly string[]) => of(Object.fromEntries(ids.map((id) => [id, 'ok']))) },
      },
    ],
  });
  const component = TestBed.runInInjectionContext(() => new StartComponent()) as unknown as StartView;
  component.mintFormData.update((v) => ({
    ...v,
    inscriptionId1: VALID_SIDE, inscriptionId2: VALID_SIDE, inscriptionId3: VALID_SIDE,
    inscriptionId4: VALID_SIDE, inscriptionId5: VALID_SIDE, inscriptionId6: VALID_SIDE,
    feeRate: LOW_RATE,
  }));
  TestBed.tick();
  return component;
}

/** Waits until the component's snapshot satisfies `done`. */
async function until(component: StartView, what: string, done: (s: InscribeSnapshot) => boolean): Promise<InscribeSnapshot> {
  await vi.waitFor(() => {
    TestBed.tick();
    if (!done(component.snap())) throw new Error(`not yet: ${what}`);
  }, { timeout: 20_000, interval: 25 });
  return component.snap();
}

/** The simulation row of `coin` in a snapshot, or undefined when the grid has none for it. */
function rowOf(s: InscribeSnapshot, coin: TxnOutput) {
  return s.simulations.find((r) => outpoint(r.utxo) === outpoint(coin));
}

/**
 * Both coins simulated at `rate`, the funding recommendation settled. The
 * snapshot's `feeRate` moves before the recompute lands, so the grid is read
 * at the rate BIG's simulation was priced at (it covers at every rate here).
 */
function settledAt(rate: number) {
  return (s: InscribeSnapshot) => {
    const big = rowOf(s, BIG)?.simulation;
    return s.feeRate === rate &&
      rowOf(s, SMALL) !== undefined && big != null &&
      Math.round(big.totalFeeSats / big.combinedVsize) === rate &&
      s.fundingRecommendation.status !== 'scanning';
  };
}

/** The line as a reader sees it. */
function renderLine(dropped: DroppedSelection): HTMLElement {
  const fixture = TestBed.createComponent(FundingDroppedSelection);
  fixture.componentRef.setInput('dropped', dropped);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

const collapsed = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();

/** The outpoint of the checked card, the coin the list shows as being spent, or null. */
const checkedCard = (component: StartView): string | null =>
  component.coinCards().find((c) => c.view.picked)?.view.outpoint ?? null;

// The waits below poll until the page has settled, so a busy machine only makes them
// slower. Each test gets 30 s and each wait 20 s, enough under load; a real defect still
// fails, at the wait's assertion rather than at a 5 s timer.
describe('droppedSelection: a replaced funding pick is named, never shown as the reader\'s pick', { timeout: 30_000 }, () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    // vitest runs the component through JIT, which cannot see an `input()`
    // field before the class is instantiated. The Angular CLI adds exactly this
    // decorator for JIT builds; the spec does the same so `setInput` reaches
    // the signal.
    Input({ isSignal: true, alias: 'dropped', required: true } as never)(FundingDroppedSelection.prototype, 'dropped');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('a separate-payment-address wallet with two clean coins', () => {
    let wallet: { coins: TxnOutput[] };
    let component: StartView;

    beforeEach(async () => {
      wallet = { coins: [SMALL, BIG] };
      stubNetwork(SEPARATE.payment, wallet, {
        [outpoint(SMALL)]: cleanOutputFixture(),
        [outpoint(BIG)]: cleanOutputFixture(),
      });
      component = startComponent(SEPARATE);
      const s = await until(component, `both coins simulated at ${LOW_RATE} sat/vB`, settledAt(LOW_RATE));
      // The precondition every case below rests on: both coins cover here.
      expect(rowOf(s, SMALL)?.simulation).not.toBeNull();
      expect(rowOf(s, BIG)?.simulation).not.toBeNull();
    });

    it('a pick the SDK honours is the reader\'s pick, and nothing is dropped', async () => {
      component.pickUtxo(BIG);
      const s = await until(component, 'the pick resolved', (snap) => snap.selectedUtxo !== null && snap.resolvedFundingUtxo !== null && outpoint(snap.resolvedFundingUtxo) === outpoint(BIG));
      expect(s.droppedSelection).toBeNull();
      expect(component.droppedSelection()).toBeNull();
      expect(component.pickHonoured()).toBe(true);
      expect(component.effectiveFundingUtxo()).toMatchObject({ txid: BIG.txid, vout: BIG.vout });
    });

    it('a pick that no longer covers at the fee rate is dropped as below-requirement, and the mint falls back to the coin that covers', async () => {
      component.pickUtxo(SMALL);
      await until(component, 'the small pick resolved', (snap) => snap.resolvedFundingUtxo !== null && outpoint(snap.resolvedFundingUtxo) === outpoint(SMALL));
      expect(component.pickHonoured()).toBe(true);

      component.setFeePreset(HIGH_RATE);
      const s = await until(component, `both coins simulated at ${HIGH_RATE} sat/vB`, settledAt(HIGH_RATE));
      // The precondition: the picked coin is still in the wallet and no longer covers.
      expect(rowOf(s, SMALL)?.simulation).toBeNull();
      expect(rowOf(s, BIG)?.simulation).not.toBeNull();

      expect(component.selectedUtxo()).toMatchObject({ txid: SMALL.txid, vout: SMALL.vout });
      expect(component.droppedSelection()).toEqual({ txid: SMALL.txid, vout: SMALL.vout, reason: 'below-requirement' });
      expect(component.pickHonoured()).toBe(false);
      expect(component.effectiveFundingUtxo()).toMatchObject({ txid: BIG.txid, vout: BIG.vout });
      // Mint can go ahead on the coin that covers, once the page has handed the
      // new rate from its form to the orchestrator (a 150 ms debounce).
      await vi.waitFor(() => {
        TestBed.tick();
        if (!component.canMint()) throw new Error('mint not ready yet');
      }, { timeout: 20_000, interval: 25 });

      const el = renderLine(component.droppedSelection() as DroppedSelection);
      expect(collapsed(el)).toBe('The coin you picked no longer covers this action at this fee rate, so it was replaced.');
      expect(checkedCard(component)).toBe(outpoint(BIG));
    });

    it('lowering the rate again brings the pick back, and the drop clears', async () => {
      component.pickUtxo(SMALL);
      await until(component, 'the small pick resolved', (snap) => snap.resolvedFundingUtxo !== null && outpoint(snap.resolvedFundingUtxo) === outpoint(SMALL));
      component.setFeePreset(HIGH_RATE);
      await until(component, 'the drop', (snap) => snap.droppedSelection !== null);

      component.setFeePreset(LOW_RATE);
      await until(component, `both coins simulated at ${LOW_RATE} sat/vB`, settledAt(LOW_RATE));
      expect(component.droppedSelection()).toBeNull();
      expect(component.pickHonoured()).toBe(true);
      expect(component.effectiveFundingUtxo()).toMatchObject({ txid: SMALL.txid, vout: SMALL.vout });
    });

    it('a pick that left the wallet is dropped as gone, and the mint falls back to the remaining coin', async () => {
      component.pickUtxo(BIG);
      await until(component, 'the big pick resolved', (snap) => snap.resolvedFundingUtxo !== null && outpoint(snap.resolvedFundingUtxo) === outpoint(BIG));

      // The picked coin is spent elsewhere; the wallet's next UTXO read no longer lists it.
      wallet.coins = [SMALL];
      await component.orch.refreshUtxos();
      await until(component, 'the drop', (snap) => snap.droppedSelection !== null);

      expect(component.droppedSelection()).toEqual({ txid: BIG.txid, vout: BIG.vout, reason: 'gone' });
      expect(component.pickHonoured()).toBe(false);
      expect(component.effectiveFundingUtxo()).toMatchObject({ txid: SMALL.txid, vout: SMALL.vout });

      const el = renderLine(component.droppedSelection() as DroppedSelection);
      expect(collapsed(el)).toBe('The coin you picked is no longer in the wallet, so it was replaced.');
      expect(checkedCard(component)).toBe(outpoint(SMALL));
      // The coin spent instead is named by its card: the outpoint shortened in
      // the middle, the full outpoint one hover away.
      const card = component.coinCards().find((c) => c.view.picked)?.view;
      expect(card?.outpointLine).toBe(`${shortenIdentifier(SMALL.txid)}:${SMALL.vout}`);
      expect(card?.outpointTitle).toBe(outpoint(SMALL));
    });
  });

  it('on a one-address wallet whose only covering coin carries an inscription, the drop names no replacement and Mint stays disabled', async () => {
    stubNetwork(ONE_ADDRESS.payment, { coins: [SMALL, BIG] }, {
      [outpoint(SMALL)]: cleanOutputFixture(),
      [outpoint(BIG)]: inscribedCoin(BIG, `${'8'.repeat(64)}i0`),
    });
    const component = startComponent(ONE_ADDRESS);
    await until(component, `both coins simulated at ${LOW_RATE} sat/vB`, settledAt(LOW_RATE));
    component.pickUtxo(SMALL);
    await until(component, 'the small pick resolved', (snap) => snap.resolvedFundingUtxo !== null && outpoint(snap.resolvedFundingUtxo) === outpoint(SMALL));

    component.setFeePreset(HIGH_RATE);
    const s = await until(component, `both coins simulated at ${HIGH_RATE} sat/vB`, settledAt(HIGH_RATE));
    expect(rowOf(s, SMALL)?.simulation).toBeNull();
    expect(s.fundingRecommendation.status).toBe('expert-required');
    expect(s.fundingRecommendation.recommended).toMatchObject({ txid: BIG.txid, vout: BIG.vout });

    expect(component.droppedSelection()).toEqual({ txid: SMALL.txid, vout: SMALL.vout, reason: 'below-requirement' });
    expect(component.pickHonoured()).toBe(false);
    expect(component.effectiveFundingUtxo()).toBeNull();
    expect(component.canMint()).toBe(false);

    const el = renderLine(component.droppedSelection() as DroppedSelection);
    expect(collapsed(el)).toBe('The coin you picked no longer covers this action at this fee rate, so it was replaced.');
    // No coin is spent instead: the reader has to pick, so no card is checked.
    expect(component.coinCards().map((c) => c.view.picked)).toEqual([false, false]);
  });

  /**
   * The path on which `contents-changed` actually arises here. The reader picks
   * a coin whose scan failed, so it was shown with unknown content, then
   * presses Retry scan, and the retry finds an inscription. The orchestrator
   * reads scans only inside a recompute, so the retry calls `rescanFunding()`:
   * the SDK drops the pin as contents-changed and the panel says so BEFORE the
   * click. The drop is awaited without any click, so a retry that skips the
   * call fails here even though the SDK's execute-time check would still
   * refuse the click. The click is then refused before anything is signed.
   */
  it('a retried scan that finds an inscription on the pinned coin drops the pin and refuses the click', async () => {
    const outputs: Record<string, OutputFixture | CapturedCoinAnswers> = {
      [outpoint(SMALL)]: notIndexedOutputFixture(),
      [outpoint(BIG)]: inscribedCoin(BIG, `${'8'.repeat(64)}i0`),
    };
    stubNetwork(SEPARATE.payment, { coins: [SMALL, BIG] }, outputs);
    const component = startComponent(SEPARATE);
    await until(component, `both coins simulated at ${LOW_RATE} sat/vB`, settledAt(LOW_RATE));
    component.pickUtxo(SMALL);
    // A coin of unknown content is spent only once the reader confirms what may leave with it.
    const asked = await until(component, 'the confirmation for the pick', (snap) =>
      snap.assetConsentRequests[0]?.outpoint === outpoint(SMALL));
    component.toggleConsent(asked.assetConsentRequests[0].token, true);
    await until(component, 'the pick resolved', (snap) =>
      snap.resolvedFundingUtxo !== null && outpoint(snap.resolvedFundingUtxo) === outpoint(SMALL));
    expect(component.snap().selectedUtxo).toMatchObject({ txid: SMALL.txid, bucket: 'failed' });

    // The retry answers: ord has caught up and the coin carries an inscription.
    outputs[outpoint(SMALL)] = inscribedCoin(SMALL, `${'9'.repeat(64)}i0`);
    component.scanUtxo(SMALL);
    await until(component, 'the pin dropped as contents-changed', (snap) =>
      snap.droppedSelection?.reason === 'contents-changed');
    expect(component.droppedSelection()).toEqual({ txid: SMALL.txid, vout: SMALL.vout, reason: 'contents-changed' });
    expect(collapsed(renderLine(component.droppedSelection() as DroppedSelection)))
      .toBe('What the coin you picked carries has changed since you picked it, so your pick was set aside. Pick it again to pay with it as it is now.');

    const refusal = await component.orch.mint(async () => { throw new Error('the click reached the signature'); })
      .then(() => null, (e: unknown) => e);
    expect(isFundingSelectionChangedError(refusal)).toBe(true);
    expect(refusal).toMatchObject({ droppedSelection: { txid: SMALL.txid, vout: SMALL.vout, reason: 'contents-changed' } });
  });

  describe('an index that gives no answer at all, a wallet of thirty coins', () => {
    const coins = Array.from({ length: 30 }, (_, i) => electrsConfirmedUtxoFixture({ txid: (i + 1).toString(16).padStart(64, '0'), vout: 0, value: 20_000 + i }));
    let isSilent: boolean;
    let component: StartView;

    beforeEach(async () => {
      stubNetwork(SEPARATE.payment, { coins }, Object.fromEntries(coins.map((c) => [outpoint(c), cleanOutputFixture()])));
      const answering = globalThis.fetch;
      isSilent = true;
      vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (!isSilent || !String(input).includes('/output/')) return answering(input, init);
        // A request nobody answers ends when its caller gives up, with the caller's reason.
        return new Promise<Response>((_, reject) => { init?.signal?.addEventListener('abort', () => { reject(init.signal?.reason); }); });
      }));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      component = startComponent(SEPARATE);
      await until(component, 'the first coins asked about', () => component.scanStates().size > 0);
    });

    afterEach(async () => {
      // The SDK checks a few coins at a time over the whole page, so the requests still hanging end here and not in the next test.
      isSilent = false;
      await vi.advanceTimersByTimeAsync(60_000);
      vi.useRealTimers();
    });

    /** Lets the page's clock run until the funding is decided, at most five minutes. The seconds it took. */
    const secondsUntilDecided = async () => {
      let seconds = 0;
      while (component.snap().fundingRecommendation.status === 'scanning' && seconds < 300) {
        await vi.advanceTimersByTimeAsync(1_000);
        TestBed.tick();
        seconds++;
      }
      return seconds;
    };

    /**
     * The SDK waits for the silent index once and not once per coin: 30 s for
     * the first coins, then two last tries of 10 s. The two seconds on top are
     * the steps this clock is read in.
     */
    it('after about 50 seconds the reader is asked to choose a coin, and Mint stays off', async () => {
      expect(await secondsUntilDecided()).toBeLessThanOrEqual(52);
      expect(component.snap().fundingRecommendation.status).toBe('expert-required');
      expect(component.canMint()).toBe(false);
    });

    /** A check started by its own results would never end and hold the places a picked coin's check waits for. */
    it('nobody touches the page: it does not start the check of its coins again by itself', async () => {
      const autoScan = vi.spyOn(TestBed.inject(UtxoContentScanner), 'autoScan');
      await secondsUntilDecided();
      const decided = autoScan.mock.calls.length;
      for (let second = 0; second < 600; second++) { await vi.advanceTimersByTimeAsync(1_000); TestBed.tick(); }
      expect(autoScan.mock.calls.length).toBe(decided);
      expect(coins.some((c) => (component.scanStates().get(outpoint(c))?.kind ?? 'not-scanned') === 'not-scanned')).toBe(true);
    });

    /** Without a new decision the answer reaches the coin's card and Mint stays off all the same. */
    it('"Scan" on a coin that was never asked about decides the funding again', async () => {
      await secondsUntilDecided();
      expect(component.canMint()).toBe(false);
      const unasked = coins.find((c) => (component.scanStates().get(outpoint(c))?.kind ?? 'not-scanned') === 'not-scanned');
      if (!unasked) throw new Error('every coin was asked about');

      isSilent = false;
      component.scanUtxo(unasked);
      await until(component, 'the funding decided again', (snap) => snap.fundingRecommendation.status === 'auto');
      expect(component.scanStates().get(outpoint(unasked))).toEqual({ kind: 'scanned-clean' });
    });
  });

  /**
   * A reason the SDK has no sentence for, which the type rules out and only a
   * runtime version skew can produce: droppedPickLine gives none, and the page
   * adds no sentence of its own.
   */
  it('adds no sentence of its own for a reason this build does not know', () => {
    // The type rules this reason out, so the cast is the point of the test.
    const dropped = { txid: BIG.txid, vout: BIG.vout, reason: 'a-reason-from-a-newer-sdk' } as unknown as DroppedSelection;
    expect(droppedPickLine(dropped)).toBeNull();
    expect(collapsed(renderLine(dropped))).toBe('');
  });

  it('renders the SDK\'s sentence for each reason verbatim, the reason on the line', () => {
    for (const reason of ['gone', 'below-requirement', 'contents-changed', 'scan-failed', 'not-scanned'] as const) {
      const dropped: DroppedSelection = { txid: BIG.txid, vout: BIG.vout, reason };
      const el = renderLine(dropped);
      expect(el.querySelector('[data-testid="mint-dropped-selection"]')?.getAttribute('data-reason')).toBe(reason);
      expect(collapsed(el)).toBe(droppedPickLine(dropped));
    }
  });

  it('says a pick whose contents changed was set aside, in a full sentence', () => {
    const dropped: DroppedSelection = { txid: BIG.txid, vout: BIG.vout, reason: 'contents-changed' };
    const el = renderLine(dropped);
    expect(el.querySelector('[data-testid="mint-dropped-selection"]')?.getAttribute('data-reason')).toBe('contents-changed');
    expect(collapsed(el)).toBe('What the coin you picked carries has changed since you picked it, so your pick was set aside. Pick it again to pay with it as it is now.');
  });

  it('says a pick that could not be checked was set aside, in a full sentence', () => {
    const el = renderLine({ txid: BIG.txid, vout: BIG.vout, reason: 'scan-failed' });
    expect(el.querySelector('[data-testid="mint-dropped-selection"]')?.getAttribute('data-reason')).toBe('scan-failed');
    expect(collapsed(el)).toBe('The coin you picked could not be checked just now, so your pick was set aside. Pick it again in a moment.');
  });
});
