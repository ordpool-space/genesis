/**
 * @test-kind unit
 * Real:   StartComponent class through Angular DI (no template), its own InscribeMintOrchestrator,
 *         Cat21Service, UtxoContentScanner and WalletService (ordpool-sdk, constructed as in
 *         app.config.ts)
 * Faked:  fetch -> the esplora UTXO list (electrsConfirmedUtxoFixture, ordpool-sdk/testing), the
 *         fee estimate (preciseFeesFixture, ordpool-sdk/testing) and the two ord `/output`
 *         answers per coin (cleanOutputFixture, runeOutputFixture, and for an inscription or a cat
 *         off the coin's first sat builtCoinAnswers with routesForCoinAnswers for each asset's `/inscription` answer, ordpool-sdk);
 *         WalletService storage -> an in-memory map holding a persisted watch-only identity;
 *         environment -> the real one with loopback hosts, a regtest network and tip, and no
 *         cubes index or archive (vi.mock spreading vi.importActual); SideImageProbeService ->
 *         every side renders; HttpClient -> HttpTestingController, nothing answered
 * Proves: the funding notice names the coin that WILL be spent. After an explicit pick the
 *         notice lists that coin's assets rather than the recommended coin's, and a pick of an
 *         asset coin while a clean coin covers raises the notice at all; a blocked mint marks
 *         ord's best fit in the picker; and while the content scan runs the panel reports
 *         scanning rather than an empty wallet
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
  CatId,
  CoinCardView,
  FundingNoticeView,
  Cat21Service,
  cat21OrdKeyOfCat,
  ExpertRequiredCause,
  getDummyKeypair,
  InscribeMintOrchestrator,
  InscribeSnapshot,
  KnownOrdinalWalletType,
  LAST_CONNECTED_WALLET,
  Network,
  parseCatId,
  toScureNetwork,
  TxnOutput,
  UtxoContentScanner,
  UtxoScanState,
  WalletService,
} from 'ordpool-sdk';
import {
  builtCoinAnswers,
  CapturedCoinAnswers,
  runeOutputFixture,
  cleanOutputFixture,
  OUTSPEND_ANSWERS,
  OutputFixture,
  routesForCoinAnswers,
  runeAnswerFixture,
} from 'ordpool-sdk/testing';
import { electrsConfirmedUtxoFixture, preciseFeesFixture } from 'ordpool-sdk/testing';
import { base64, hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';

import { environment } from '../../environments/environment';
import { bitcoinNetwork, cat21Config } from '../shared/sdk-tokens';
import { SideImageProbeService } from './side-image-probe.service';
import { StartComponent } from './start.component';

const dummy = getDummyKeypair(toScureNetwork(Network.Regtest));
/** Watch-only identity with a SEPARATE payment address. */
const SEPARATE = { ordinals: dummy.addressP2TR, payment: dummy.addressP2WPKH };
/** Watch-only identity that keeps ordinals and spending money on ONE address. */
const ONE_ADDRESS = { ordinals: dummy.addressP2TR, payment: dummy.addressP2TR };

/**
 * Two coins that both cover the mint. SMALL is ord's best fit for the amount
 * and therefore the recommendation; BIG sits above the scanner's auto-scan
 * threshold, so only the SDK's force-scan of every covering candidate knows
 * what it carries.
 */
const SMALL: TxnOutput = electrsConfirmedUtxoFixture({ txid: 'a'.repeat(64), vout: 0, value: 40_000 });
const BIG: TxnOutput = electrsConfirmedUtxoFixture({ txid: 'b'.repeat(64), vout: 1, value: 300_000 });

const SMALL_INSCRIPTION = `${'1'.repeat(64)}i0`;
const BIG_INSCRIPTION = `${'2'.repeat(64)}i0`;

const VALID_SIDE = `${'a'.repeat(64)}i0`;

const outpoint = (u: TxnOutput) => `${u.txid}:${u.vout}`;

/**
 * Where the assets of a built coin sit: off its first sat, which the new
 * inscription goes onto, and inside the change, so they return home and the
 * notice names them.
 */
const OFF_LANDING = 10_000;

/** `coin` carrying one ord inscription off its first sat, with both ords' answers. */
function inscribedOffLanding(coin: TxnOutput, inscriptionId: string): CapturedCoinAnswers {
  return builtCoinAnswers({ outpoint: outpoint(coin), value: coin.value, inscriptions: [{ id: inscriptionId, offset: OFF_LANDING }] });
}

/** The first sat of block 2, an uncommon sat. */
const BLOCK_2_FIRST_SAT = 10_000_000_000;

/** The clean fixture with the given `sat_ranges`, or without any, from both ords. */
function withSatRanges(ranges: ReadonlyArray<readonly [number, number]> | null): OutputFixture {
  const base = cleanOutputFixture();
  return { ord: { ...base.ord, sat_ranges: ranges }, cat21Ord: { ...base.cat21Ord, sat_ranges: ranges } } as OutputFixture;
}

/** `count` ranges of one common sat each. */
const commonRanges = (count: number) => Array.from({ length: count }, (_, i): readonly [number, number] =>
  [1_002_000_000_001 + i * 2, 1_002_000_000_002 + i * 2]);

/** A Response the SDK's fetch helpers read: status plus a JSON body. */
function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/**
 * The network as the SDK sees it: the esplora UTXO list and fee estimate, and
 * both ord `/output` answers for each of the two coins. Anything else is a
 * request this spec did not expect and fails loudly rather than hanging.
 *
 * @param holdScan A promise the `/output` answers wait for, so a spec can hold
 *   the content scan in flight and read the state the page is in while it runs.
 * @returns A handle whose `coins` the UTXO list serves, so a spec can let a
 *   coin leave the wallet the way a competing spend does.
 */
function stubNetwork(
  payment: string,
  content: { small: OutputFixture | CapturedCoinAnswers; big: OutputFixture | CapturedCoinAnswers },
  holdScan?: Promise<void>,
  catNumbers: Record<string, number | 'fail'> = {},
): { coins: TxnOutput[] } {
  const wallet = { coins: [SMALL, BIG] };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${environment.mempoolApiUrl}/api/address/${payment}/utxo`) return json(wallet.coins);
    if (url === `${environment.mempoolApiUrl}/api/v1/fees/precise`) return json(preciseFeesFixture());
    // A test before this one handed a payment out; its node does not know it.
    if (/\/api\/tx\/[0-9a-f]{64}$/.test(url)) return new Response('Transaction not found', { status: 404 });
    await holdScan;
    // cat21-ord's inscription endpoint, which the scanner asks for each cat's
    // number. Its `number` is the cat number, because cat21-ord indexes cats only.
    for (const [catId, answer] of Object.entries(catNumbers)) {
      if (url === `${environment.cat21OrdApiUrl}/inscription/${catId}`) {
        return answer === 'fail'
          ? new Response('not found', { status: 404 })
          : json({ id: catId, number: answer });
      }
    }
    // A built coin also answers each of its assets' `/inscription` lookups.
    for (const fixture of [content.small, content.big]) {
      if (!('ordInscriptions' in fixture)) continue;
      const routes = routesForCoinAnswers(fixture, { ordApiUrl: environment.ordApiUrl, cat21OrdApiUrl: environment.cat21OrdApiUrl, esploraApiUrl: `${environment.mempoolApiUrl}/api` });
      if (url in routes) return json(routes[url]);
    }
    if (url === `${environment.ordApiUrl}/output/${outpoint(SMALL)}`) return json(content.small.ord);
    if (url === `${environment.cat21OrdApiUrl}/output/${outpoint(SMALL)}`) return json(content.small.cat21Ord);
    if (url === `${environment.ordApiUrl}/output/${outpoint(BIG)}`) return json(content.big.ord);
    if (url === `${environment.cat21OrdApiUrl}/output/${outpoint(BIG)}`) return json(content.big.cat21Ord);
    for (const coin of [SMALL, BIG]) {
      if (url === `${environment.mempoolApiUrl}/api/tx/${coin.txid}/outspend/${coin.vout}`) return json(OUTSPEND_ANSWERS.unspent);
    }
    // ord's `/rune/<name>` answer (captured, ordpool-sdk), for the etching a rune line links to.
    if (url.startsWith(`${environment.ordApiUrl}/rune/`)) {
      return json(runeAnswerFixture(decodeURIComponent(url.slice(`${environment.ordApiUrl}/rune/`.length))));
    }
    throw new Error(`unexpected request in spec: ${url}`);
  }));
  return wallet;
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

/** The component's protected members this spec reads. */
interface StartView {
  fundingRecommendation(): InscribeSnapshot['fundingRecommendation'];
  effectiveFundingUtxo(): TxnOutput | null;
  fundingAssetNotice(): boolean;
  noticeView(): FundingNoticeView | null;
  fundingExpertCause(): ExpertRequiredCause | null;
  fundingScanning(): boolean;
  coinCards(): { row: { utxo: TxnOutput }; view: CoinCardView }[];
  canMint(): boolean;
  mintState(): string;
  simulations(): unknown[];
  viableRows(): unknown[];
  orch: InscribeMintOrchestrator;
  mint(): Promise<void>;
  fundingReconfirm(): { before: string; outpoint: { txid: string; vout: number }; after: string } | null;
  refusalReason(): { text: string } | null;
  droppedSelection(): { txid: string; vout: number; reason: string } | null;
  selectedUtxo(): TxnOutput | null;
  pickerRows(): { utxo: TxnOutput; scan: UtxoScanState }[];
  pickUtxo(utxo: TxnOutput): void;
  mintFormData: { update(fn: (v: Record<string, unknown>) => Record<string, unknown>): void };
}

/**
 * The real StartComponent class wired the way app.config.ts wires it, with a
 * restored watch-only wallet, the six sides filled and the network answering
 * for both coins.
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
    feeRate: 10,
  }));
  TestBed.tick();
  return component;
}

/** Waits until the SDK has resolved a coin, or blocked on purpose. */
async function settled(component: StartView): Promise<void> {
  await vi.waitFor(() => {
    TestBed.tick();
    if (component.fundingScanning()) throw new Error('still scanning');
  }, { timeout: 20_000, interval: 25 });
}

/** The labels of the notice rows, which is what a reader sees listed. */
// The identifier each notice line names, in full: an inscription line shows its
// id shortened and carries the whole id in `title`, which is what tells two
// inscriptions apart. The shortened text is the SDK's (coinAssetLines).
const labels = (component: StartView) => (component.noticeView()?.assetLines ?? []).map((l) => l.title ?? l.text);

/** Each card's badge by outpoint, which is what the picker marks. */
const badges = (component: StartView) =>
  Object.fromEntries(component.coinCards().map((c) => [c.view.outpoint, c.view.badge]));

// The waits below poll until the page has settled, so a busy machine only makes them
// slower. Each test gets 30 s and each wait 20 s, enough under load; a real defect still
// fails, at the wait's assertion rather than at a 5 s timer.
describe('the funding notice describes the coin that will be spent', { timeout: 30_000 }, () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    // What one test exported is no earlier page to the next.
    localStorage.clear();
  });

  describe('no clean coin covers, and the reader picks the coin we did not recommend', () => {
    let component: StartView;

    beforeEach(async () => {
      stubNetwork(SEPARATE.payment, {
        small: inscribedOffLanding(SMALL, SMALL_INSCRIPTION),
        big: inscribedOffLanding(BIG, BIG_INSCRIPTION),
      });
      component = startComponent(SEPARATE);
      await settled(component);
    });

    it('recommends the best fit and names its inscription', () => {
      expect(component.fundingRecommendation().status).toBe('asset-notice');
      expect(component.fundingRecommendation().recommended?.txid).toBe(SMALL.txid);
      expect(component.effectiveFundingUtxo()).toMatchObject({ txid: SMALL.txid, vout: SMALL.vout });
      expect(labels(component)).toEqual([SMALL_INSCRIPTION]);
    });

    it('names the PICKED coin after an explicit pick, while the recommendation stays put', async () => {
      component.pickUtxo(BIG);
      await vi.waitFor(() => {
        TestBed.tick();
        if (component.effectiveFundingUtxo()?.txid !== BIG.txid) throw new Error('pick not resolved yet');
      }, { timeout: 20_000, interval: 25 });

      // The SDK still recommends the small coin: that is what makes reading the
      // recommendation here a defect rather than a harmless shortcut.
      expect(component.fundingRecommendation().recommended?.txid).toBe(SMALL.txid);
      expect(component.fundingAssetNotice()).toBe(true);
      expect(labels(component)).toEqual([BIG_INSCRIPTION]);
      expect(component.canMint()).toBe(true);
    });
  });

  it('spends no coin for its own sake: the content names no sat, padding, parent or satpoint, so no confirmation is asked', async () => {
    // The SDK asks to confirm what an inscribe moves off a sat-source,
    // padding, parent or satpoint coin. Cubes inscribes on the funding coin
    // with the body and the tip only, which is why it renders no confirmation
    // checkbox. Should it ever pass one of those coins, this turns red and the
    // checkbox has to be built first.
    stubNetwork(SEPARATE.payment, { small: inscribedOffLanding(SMALL, SMALL_INSCRIPTION), big: cleanOutputFixture() });
    const component = startComponent(SEPARATE);
    await settled(component);

    const snap = component.orch.getSnapshot();
    expect(snap.content).not.toBeNull();
    expect(Object.keys(snap.content ?? {}).sort()).toEqual(['source', 'tip']);
    expect(snap.batch).toBeNull();
    expect(snap.parents).toBeNull();
    expect(snap.assetConsentRequests).toEqual([]);
    expect(snap.actionInputRefusal).toBeNull();
  });

  it('raises the notice for an asset coin picked while a clean coin covers', async () => {
    stubNetwork(SEPARATE.payment, {
      small: cleanOutputFixture(),
      big: inscribedOffLanding(BIG, BIG_INSCRIPTION),
    });
    const component = startComponent(SEPARATE);
    await settled(component);

    // The clean coin covers, so the SDK auto-picks it and says nothing.
    expect(component.fundingRecommendation().status).toBe('auto');
    expect(component.fundingAssetNotice()).toBe(false);
    expect(labels(component)).toEqual([]);

    component.pickUtxo(BIG);
    await vi.waitFor(() => {
      TestBed.tick();
      if (!component.fundingAssetNotice()) throw new Error('no notice yet');
    }, { timeout: 20_000, interval: 25 });

    // The recommendation is still the clean coin, and a notice read from it
    // would list nothing at all while an inscription-bearing coin is spent.
    expect(component.fundingRecommendation().status).toBe('auto');
    expect(component.effectiveFundingUtxo()).toMatchObject({ txid: BIG.txid, vout: BIG.vout });
    expect(labels(component)).toEqual([BIG_INSCRIPTION]);
  });

  it('marks ord\'s best fit in the picker while the mint is blocked, and drops the mark once the reader picks', async () => {
    stubNetwork(ONE_ADDRESS.payment, {
      small: inscribedOffLanding(SMALL, SMALL_INSCRIPTION),
      big: inscribedOffLanding(BIG, BIG_INSCRIPTION),
    });
    const component = startComponent(ONE_ADDRESS);
    await settled(component);

    // Nothing is picked, so without the best-fit mark the reader is told to
    // choose a coin with nothing to go on.
    expect(component.effectiveFundingUtxo()).toBeNull();
    expect(badges(component)).toEqual({
      [`${SMALL.txid}:${SMALL.vout}`]: 'Best fit, not picked',
      [`${BIG.txid}:${BIG.vout}`]: null,
    });

    // Once the reader picks, the picked card is the checked one and the
    // best-fit mark goes away rather than sitting beside it on another row.
    component.pickUtxo(BIG);
    await vi.waitFor(() => {
      TestBed.tick();
      if (component.effectiveFundingUtxo()?.txid !== BIG.txid) throw new Error('pick not resolved yet');
    }, { timeout: 20_000, interval: 25 });
    expect(badges(component)).toEqual({
      [`${SMALL.txid}:${SMALL.vout}`]: null,
      [`${BIG.txid}:${BIG.vout}`]: null,
    });
    // The list runs largest value first, so BIG (300 000) leads SMALL (40 000).
    expect(component.coinCards().map((c) => [c.view.outpoint, c.view.picked])).toEqual([
      [`${BIG.txid}:${BIG.vout}`, true],
      [`${SMALL.txid}:${SMALL.vout}`, false],
    ]);
  });

  /**
   * The seam for the SDK's rare-sat check: the scan port cubes injects is the
   * SDK's own `UtxoContentScanner`, so what it reads decides what this page
   * may auto-spend. An answer without ranges is unknown, never common; any
   * number of ranges is read to the last one.
   */
  it('never auto-spends a coin whose rarity the scan could not check: ord gave no sat ranges', async () => {
    stubNetwork(SEPARATE.payment, { small: withSatRanges(null), big: withSatRanges(null) });
    const blocked = startComponent(SEPARATE);
    await settled(blocked);
    expect(blocked.fundingExpertCause()).toBe('unknown-content');
    expect(blocked.effectiveFundingUtxo()).toBeNull();
    expect(blocked.canMint()).toBe(false);
  });

  it('a coin of 5 000 sat ranges is checked to the end: common ones are spent, a rare sat in the last one is named', async () => {
    stubNetwork(SEPARATE.payment, { small: withSatRanges(commonRanges(5_000)), big: withSatRanges(commonRanges(5_000)) });
    const spendable = startComponent(SEPARATE);
    await settled(spendable);
    expect(spendable.fundingRecommendation().status).toBe('auto');
    expect(spendable.effectiveFundingUtxo()).toMatchObject({ txid: SMALL.txid, vout: SMALL.vout });

    // The same coins with one more range, which holds the only rare sat.
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    const rareAtTheEnd = withSatRanges([...commonRanges(5_000), [BLOCK_2_FIRST_SAT, BLOCK_2_FIRST_SAT + 1]]);
    stubNetwork(SEPARATE.payment, { small: rareAtTheEnd, big: rareAtTheEnd });
    const named = startComponent(SEPARATE);
    await settled(named);
    expect(named.fundingRecommendation().status).toBe('asset-notice');
    expect(named.noticeView()?.assetLines.map((l) => l.text.replace(/\s+/g, ' '))).toEqual(['Uncommon sat from block 2']);
  });

  /**
   * The pinned coin leaves the wallet after it was picked, which is what a
   * competing spend from another device looks like. The SDK refuses the click
   * rather than quietly spending its own choice instead, and the page has to
   * turn that refusal into a readable re-confirmation: say what happened, name
   * the coin that would be spent now, and let the next click confirm it.
   */
  it('turns a refused click on a vanished pick into a re-confirmation of the new coin', async () => {
    const wallet = stubNetwork(SEPARATE.payment, {
      small: inscribedOffLanding(SMALL, SMALL_INSCRIPTION),
      big: inscribedOffLanding(BIG, BIG_INSCRIPTION),
    });
    const component = startComponent(SEPARATE);
    await settled(component);

    component.pickUtxo(BIG);
    await vi.waitFor(() => {
      TestBed.tick();
      if (component.effectiveFundingUtxo()?.txid !== BIG.txid) throw new Error('pick not resolved yet');
    }, { timeout: 20_000, interval: 25 });
    expect(labels(component)).toEqual([BIG_INSCRIPTION]);

    // The pinned coin is spent elsewhere, and the page catches up: the panel
    // reports the dropped pick and resolves the other coin.
    wallet.coins = [SMALL];
    await component.orch.refreshUtxos();
    await vi.waitFor(() => {
      TestBed.tick();
      if (!component.droppedSelection()) throw new Error('the drop has not landed yet');
    }, { timeout: 20_000, interval: 25 });
    expect(component.droppedSelection()).toMatchObject({ txid: BIG.txid, vout: BIG.vout, reason: 'gone' });

    // The click the SDK refuses. Nothing is signed, and the message names the
    // coin that was dropped.
    await component.mint();
    // The coin comes as a value of its own, so the page can show the whole outpoint.
    expect(component.fundingReconfirm()?.outpoint).toEqual({ txid: BIG.txid, vout: BIG.vout });
    expect(component.fundingReconfirm()?.after).toContain('Confirm a funding UTXO again');

    // The stale pin is released, so the panel now describes the coin that
    // would be spent, named with what it carries, before the next click.
    // The UTXO re-read runs through `loading-utxos`, so the page is mintable
    // again only once it settles: that is the state being waited for, and the
    // wait failing is the test failing.
    await vi.waitFor(() => {
      TestBed.tick();
      if (component.selectedUtxo() !== null) throw new Error('the pin is still set');
      if (component.effectiveFundingUtxo()?.txid !== SMALL.txid) throw new Error('the new coin is not resolved yet');
      if (!component.canMint()) throw new Error(`not mintable yet, state is ${component.mintState()}`);
    }, { timeout: 20_000, interval: 25 });
    expect(labels(component)).toEqual([SMALL_INSCRIPTION]);

    // And the next attempt is no longer refused: it reaches the signature with
    // the coin the panel named as the commit's only input.
    const stop = new Error('the spec stops at the signature');
    const prompted: string[] = [];
    await expect(component.orch.mint(async ({ base64 }) => {
      prompted.push(base64);
      throw stop;
    })).rejects.toBe(stop);
    const commit = Transaction.fromPSBT(base64.decode(prompted[0]));
    const input = commit.getInput(0);
    expect(commit.inputsLength).toBe(1);
    expect(input.txid && hex.encode(input.txid)).toBe(SMALL.txid);
  });

  /**
   * The seam for cat numbers: the scan port is the SDK's own
   * `UtxoContentScanner`, which asks cat21-ord for each cat's number, and the
   * SDK carries that number onto both the scan state the picker reads and the
   * annotated detail the notice reads. Both ends are asserted, with the number
   * and without it, because a failed lookup must cost a label and never the
   * fact that a cat is on the coin.
   */
  describe('cats are named by their number in the picker and the notice', () => {
    const CAT_SMALL = parseCatId('3'.repeat(64));
    const CAT_BIG = parseCatId('4'.repeat(64));
    /** `coin` carrying one cat off its first sat, with both ords' answers. */
    const catOffLanding = (coin: TxnOutput, catId: CatId, catNumber: number): CapturedCoinAnswers =>
      builtCoinAnswers({ outpoint: outpoint(coin), value: coin.value, cats: [{ key: cat21OrdKeyOfCat(catId), number: catNumber, offset: OFF_LANDING }] });
    const pickerRowFor = (component: StartView, coin: TxnOutput) => {
      const row = component.pickerRows().find((r) => r.utxo.txid === coin.txid && r.utxo.vout === coin.vout);
      if (!row) throw new Error(`no picker row for ${coin.txid}`);
      const card = component.coinCards().find((c) => c.row.utxo.txid === coin.txid && c.row.utxo.vout === coin.vout);
      if (!card) throw new Error(`no card for ${coin.txid}`);
      return card.view.contentLines;
    };

    it('with the number, both say "Cat #N" and link the cat page', async () => {
      stubNetwork(SEPARATE.payment, {
        small: catOffLanding(SMALL, CAT_SMALL, 4242),
        big: catOffLanding(BIG, CAT_BIG, 0),
      });
      const component = startComponent(SEPARATE);
      await settled(component);

      // No clean coin, a separate payment address: the cat coin is spent
      // behind a notice, which is where the reader has to recognise the cat.
      expect(component.fundingAssetNotice()).toBe(true);
      expect(component.effectiveFundingUtxo()).toMatchObject({ txid: SMALL.txid, vout: SMALL.vout });
      // A cat number is a name: the line has no identifier part.
      const catFour = { text: 'Cat\u00a0#4242', title: null, href: 'https://cat21.space/cat/4242', parts: { kind: 'cat', label: 'Cat\u00a0#4242', id: null, short: null } };
      expect(component.noticeView()?.assetLines).toEqual([catFour]);
      expect(pickerRowFor(component, SMALL)).toEqual([catFour]);
      // Cat #0 is a number too.
      expect(pickerRowFor(component, BIG)).toEqual([{ text: 'Cat\u00a0#0', title: null, href: 'https://cat21.space/cat/0', parts: { kind: 'cat', label: 'Cat\u00a0#0', id: null, short: null } }]);
    });

    it('without it, the cat is still listed, the way it reads without a number', async () => {
      stubNetwork(SEPARATE.payment, {
        small: catOffLanding(SMALL, CAT_SMALL, 4242),
        big: catOffLanding(BIG, CAT_BIG, 0),
      }, undefined, { [cat21OrdKeyOfCat(CAT_SMALL)]: 'fail', [cat21OrdKeyOfCat(CAT_BIG)]: 'fail' });
      const component = startComponent(SEPARATE);
      await vi.waitFor(() => {
        TestBed.tick();
        if (!component.orch.getSnapshot().actionInputRefusal) throw new Error('no refusal yet');
      }, { timeout: 20_000, interval: 25 });

      // The lookup failing does not fail the scan: the coin is still known to
      // carry a cat. Without the lookup the cat has no position on the coin, so
      // it may sit on the sat the new inscription goes onto: the coin is not
      // used, in the SDK's words, and no checkbox lifts that.
      const snap = component.orch.getSnapshot();
      expect(snap.actionInputRefusal?.code).toBe('funding-sat-unconfirmed');
      expect(snap.assetConsentRequests).toEqual([]);
      expect(component.refusalReason()?.text).toBe('The coin paying for this inscription carries a cat whose number is not known, '
        + 'and it has no position on the coin, so it is not used.');
      expect(component.noticeView()).toBeNull();
      expect(component.canMint()).toBe(false);
      // Both coins are refused outright, so the one the SDK still recommends
      // for want of another is never badged as the best fit.
      expect(snap.recommendedUsable).toBe(false);
      expect(snap.fundingRecommendation.recommended).not.toBeNull();
      expect(component.coinCards().map((c) => c.view.badge)).toEqual([null, null]);
      // The picker row still names the cat. Without its record the SDK knows
      // no sat for it, so the row carries no sat, no title and no link.
      const unnumbered = { text: 'A cat, number unknown', title: null, href: null, parts: { kind: 'cat', label: 'A cat, number unknown', id: null, short: null } };
      expect(pickerRowFor(component, SMALL)).toEqual([unnumbered]);
    });
  });

  /**
   * The seam for rune amounts: ord's `/output` carries each rune's balance,
   * the SDK reads it onto the coin's assets, and both the card and the notice
   * name how much of the rune this coin holds (HQ FORM-CONCEPT.md, "The coin
   * list"). At divisibility 2 (the SDK fixture, ord's shape) and at 0.
   */
  describe('a rune is named with the amount this coin holds, in the card and the notice', () => {
    const RUNE = 'ORDPOOL•TEST•RUNE';
    const withRune = (balance: { amount: number; divisibility: number; symbol: string }) => {
      const fixture = runeOutputFixture(RUNE);
      return { ...fixture, ord: { ...fixture.ord, runes: { [RUNE]: balance } } };
    };
    const cases = [
      { name: 'divisibility 2', balance: { amount: 1000, divisibility: 2, symbol: '@' }, line: `Rune ${RUNE} 10\u00a0@` },
      { name: 'divisibility 0', balance: { amount: 7, divisibility: 0, symbol: '¤' }, line: `Rune ${RUNE} 7\u00a0¤` },
    ];
    for (const { name, balance, line } of cases) {
      it(name, async () => {
        stubNetwork(SEPARATE.payment, { small: withRune(balance), big: inscribedOffLanding(BIG, BIG_INSCRIPTION) });
        const component = startComponent(SEPARATE);
        await settled(component);

        // No clean coin, a separate payment address: the rune coin is spent
        // behind the notice, which has to say how much of the rune it carries.
        expect(component.fundingAssetNotice()).toBe(true);
        expect(component.effectiveFundingUtxo()).toMatchObject({ txid: SMALL.txid, vout: SMALL.vout });
        expect(component.noticeView()?.assetLines.map((l) => l.text)).toEqual([line]);
        const card = component.coinCards().find((c) => c.view.outpoint === outpoint(SMALL));
        expect(card?.view.contentLines.map((l) => l.text)).toEqual([line]);
      });
    }
  });

  it('reports the scan rather than an empty wallet while the coins are being checked', async () => {
    // The scan is held open, so the state under test is not a race: the ord
    // answers land only when this spec lets them.
    let releaseScan!: () => void;
    const holdScan = new Promise<void>((resolve) => { releaseScan = resolve; });
    stubNetwork(SEPARATE.payment, {
      small: inscribedOffLanding(SMALL, SMALL_INSCRIPTION),
      big: inscribedOffLanding(BIG, BIG_INSCRIPTION),
    }, holdScan);
    const component = startComponent(SEPARATE);

    // The two coins are read and the fee rate is known, so the page is past
    // "checking your wallet" with no priced row yet. That is the exact pair the
    // template branches on, and the branch it used to take says "send some BTC"
    // to a wallet holding 340 000 sat.
    await vi.waitFor(() => {
      TestBed.tick();
      if (component.mintState() !== 'ready') throw new Error(`state is ${component.mintState()}`);
    }, { timeout: 20_000, interval: 25 });
    expect(component.viableRows()).toEqual([]);
    expect(component.simulations()).toEqual([]);
    expect(component.fundingScanning()).toBe(true);
    expect(component.effectiveFundingUtxo()).toBeNull();

    releaseScan();
    await settled(component);
    expect(component.fundingScanning()).toBe(false);
    expect(component.effectiveFundingUtxo()).not.toBeNull();
  });
});
