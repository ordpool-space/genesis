/**
 * @test-kind unit
 * Real:   StartComponent class through Angular DI (no template), its own InscribeMintOrchestrator,
 *         Cat21Service, UtxoContentScanner and WalletService (ordpool-sdk, constructed as in
 *         app.config.ts), FundingExpertRequired rendered through TestBed
 * Faked:  fetch -> the esplora UTXO list (electrsConfirmedUtxoFixture, ordpool-sdk/testing), the fee estimate (preciseFeesFixture, ordpool-sdk
 *         /testing) and both ord `/output` answers (notIndexedOutputFixture, cleanOutputFixture, and
 *         for an inscription off the coin's first sat builtCoinAnswers with routesForCoinAnswers for each asset's `/inscription` answer, ordpool-sdk); WalletService storage -> an in-memory map
 *         holding a persisted watch-only identity; environment -> the real one with loopback
 *         hosts, a regtest network and tip, and no cubes index or archive (vi.mock spreading
 *         vi.importActual); SideImageProbeService -> every side renders (the browser image
 *         decode it fronts); HttpClient -> HttpTestingController, nothing answered
 * Proves: each expert-required cause (named assets on a one-address wallet, assets the scan
 *         does not name, content the scan could not check) keeps Mint disabled with no coin
 *         picked or marked; named assets render the SDK's fundingNoticeView for the
 *         recommended coin (heading, the coin's assets, the sentence, the layout line) verbatim
 *         with "Choose a coin", which brings the list into view; assets the scan cannot name
 *         and content it could not check put the SDK's expertRequiredListLine over the list
 *         instead, and an unchecked coin's card offers "Check again";
 *         named assets on a separate-payment-address wallet are a notice, Mint is enabled,
 *         and the component's orchestrator mints from that coin, reaching the signature with
 *         it as the commit's only input
 */
import { Input, provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Loopback hosts and a regtest chain: the default environment's tip address
// is the '???' placeholder, which makes deriveNetwork() throw, and its hosts
// are production ones, which no unit spec names. SPREAD the real environment
// so a field added later is present here too.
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
  ExpertRequiredCause,
  FundingNoticeView,
  getDummyKeypair,
  InscribeBroadcastTransport,
  InscribeMintOrchestrator,
  OpenSends,
  InscribeSnapshot,
  KnownOrdinalWalletType,
  LAST_CONNECTED_WALLET,
  Network,
  shortenIdentifier,
  ToldSentence,
  toScureNetwork,
  TxnOutput,
  UtxoContentScanner,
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
import { base64, hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';

import { environment } from '../../environments/environment';
import { bitcoinNetwork, cat21Config } from '../shared/sdk-tokens';
import { AssetLine } from './asset-line';
import { AssetLineText } from './asset-line-text';
import { FundingExpertRequired } from './funding-expert-required';
import { SideImageProbeService } from './side-image-probe.service';
import { StartComponent } from './start.component';

/** The warning text per cause, whitespace collapsed as a reader sees it. */
/** The SDK's heading for the box, which is shown for named assets only. */
const NAMED_HEADING = 'Choose a coin for this payment';

/** The box as the view says it should read: its blocks in order, then the actions. */
function expectedText(view: FundingNoticeView): string {
  return [
    view.heading,
    ...(view.assetLines.length > 0 ? [view.assetLines.map((l) => l.text).join(' ')] : []),
    view.sentence,
    ...(view.layoutLine ? [view.layoutLine] : []),
    'Choose a coin',
  ].join(' ').replace(/\s+/g, ' ');
}

const dummy = getDummyKeypair(toScureNetwork(Network.Regtest));
/** Watch-only identity that keeps ordinals and spending money on ONE address. */
const ONE_ADDRESS = { ordinals: dummy.addressP2TR, payment: dummy.addressP2TR };
/** Watch-only identity with a SEPARATE payment address. */
const SEPARATE = { ordinals: dummy.addressP2TR, payment: dummy.addressP2WPKH };

/** The only coin the wallet holds; covers the mint many times over. */
const COIN: TxnOutput = electrsConfirmedUtxoFixture({ txid: 'c'.repeat(64), vout: 0, value: 300_000 });
const COIN_OUTPOINT = `${COIN.txid}:${COIN.vout}`;

const VALID_SIDE = `${'a'.repeat(64)}i0`;
/** The inscription the coin under test carries, passed to the fixture by name. */
const COIN_INSCRIPTION = `${'b'.repeat(64)}i0`;

/**
 * COIN carrying COIN_INSCRIPTION off its first sat, which the new inscription
 * goes onto, and inside the change, so it returns home (`builtCoinAnswers`,
 * ordpool-sdk).
 */
function inscribedCoin(): CapturedCoinAnswers {
  return builtCoinAnswers({ outpoint: COIN_OUTPOINT, value: COIN.value, inscriptions: [{ id: COIN_INSCRIPTION, offset: 10_000 }] });
}

/** A Response the SDK's fetch helpers read: status plus a JSON body. */
function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/**
 * The network as the SDK sees it: the esplora UTXO list and fee estimate, and
 * the two ord `/output` answers for the one coin. Anything else is a request
 * this spec did not expect and fails loudly rather than hanging.
 */
function stubNetwork(payment: string, output: OutputFixture | CapturedCoinAnswers): void {
  // A built coin also answers each of its assets' `/inscription` lookups.
  const routes = 'ordInscriptions' in output
    ? routesForCoinAnswers(output, { ordApiUrl: environment.ordApiUrl, cat21OrdApiUrl: environment.cat21OrdApiUrl, esploraApiUrl: `${environment.mempoolApiUrl}/api` })
    : {};
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url in routes) return json(routes[url]);
    if (url === `${environment.mempoolApiUrl}/api/address/${payment}/utxo`) return json([COIN]);
    if (url === `${environment.mempoolApiUrl}/api/v1/fees/precise`) return json(preciseFeesFixture());
    if (url === `${environment.ordApiUrl}/output/${COIN_OUTPOINT}`) return json(output.ord);
    if (url === `${environment.cat21OrdApiUrl}/output/${COIN_OUTPOINT}`) return json(output.cat21Ord);
    if (url === `${environment.mempoolApiUrl}/api/tx/${COIN.txid}/outspend/${COIN.vout}`) return json(OUTSPEND_ANSWERS.unspent);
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
  fundingAssetNotice(): boolean;
  fundingRecommendation(): InscribeSnapshot['fundingRecommendation'];
  fundingExpertCause(): ExpertRequiredCause | null;
  expertNoticeView(): FundingNoticeView | null;
  expertListLine(): ToldSentence | null;
  coinCards(): { view: { outpoint: string; scanAction: { label: string } | null } }[];
  effectiveFundingUtxo(): TxnOutput | null;
  canMint(): boolean;
  mintFormData: { update(fn: (v: Record<string, unknown>) => Record<string, unknown>): void };
  snap: { set(s: InscribeSnapshot): void };
}

/**
 * The real StartComponent class wired the way app.config.ts wires it, with a
 * restored watch-only wallet, the six sides filled and the network answering
 * for one coin.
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
    feeRate: 10,
  }));
  TestBed.tick();
  return component;
}

/** Waits until the orchestrator has settled on a recommendation other than scanning. */
async function settledRecommendation(component: StartView): Promise<InscribeSnapshot['fundingRecommendation']> {
  await vi.waitFor(() => {
    TestBed.tick();
    const status = component.fundingRecommendation().status;
    if (status === 'scanning' || status === 'insufficient') throw new Error(`still ${status}`);
  }, { timeout: 5_000, interval: 25 });
  return component.fundingRecommendation();
}

const collapsed = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();

/**
 * The warning as a reader takes it in: each block of the box (title, assets,
 * sentence, layout line, actions) joined here by one space. textContent alone
 * runs the blocks together, because Angular drops the whitespace between
 * elements.
 */
const readAloud = (host: Element) =>
  [...(host.querySelector('[role="alert"]')?.children ?? [])].map(collapsed).join(' ');

/**
 * The warning for one cause and the page's view of it, with a count of how
 * often each action fired. `detectChanges`, not `whenStable`: the start
 * component in the same module keeps HTTP requests pending on purpose, and
 * those count as pending work that `whenStable` waits for.
 */
function renderWarning(cause: ExpertRequiredCause, view: FundingNoticeView): { el: HTMLElement; chosen: () => number } {
  const fixture = TestBed.createComponent(FundingExpertRequired);
  fixture.componentRef.setInput('view', view);
  fixture.componentRef.setInput('cause', cause);
  let chosen = 0;
  fixture.componentInstance.chooseCoin.subscribe(() => chosen++);
  fixture.detectChanges();
  return { el: fixture.nativeElement as HTMLElement, chosen: () => chosen };
}

/**
 * The page's view of the blocked mint, rendered: the SDK's heading for this
 * cause, the box reading exactly as the view says, and "Choose a coin", which
 * asks the page to bring the list into view.
 */
function expectWarning(component: StartView, cause: ExpertRequiredCause): ReturnType<typeof renderWarning> {
  const view = component.expertNoticeView();
  if (!view) throw new Error('no expert-required view while the mint is blocked');
  expect(view.heading).toBe(NAMED_HEADING);
  const rendered = renderWarning(cause, view);
  expect(readAloud(rendered.el)).toBe(expectedText(view));
  rendered.el.querySelector<HTMLButtonElement>('[data-testid="mint-expert-required-choose"]')?.click();
  expect(rendered.chosen()).toBe(1);
  return rendered;
}

describe('expert-required: the warning names its cause, and Mint stays disabled', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    // vitest runs the component through JIT, which cannot see an `input()`
    // field before the class is instantiated. The Angular CLI adds exactly this
    // decorator for JIT builds; the spec does the same so `setInput` reaches
    // the signal.
    Input({ isSignal: true, alias: 'cause', required: true } as never)(FundingExpertRequired.prototype, 'cause');
    Input({ isSignal: true, alias: 'view', required: true } as never)(FundingExpertRequired.prototype, 'view');
    Input({ isSignal: true, alias: 'line', required: true } as never)(AssetLineText.prototype, 'line');
    Input({ isSignal: true, alias: 'line', required: true } as never)(AssetLine.prototype, 'line');
    Input({ isSignal: true, alias: 'testId', required: false } as never)(AssetLine.prototype, 'testId');
    Input({ isSignal: true, alias: 'complete', required: false } as never)(AssetLine.prototype, 'complete');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('named assets on a one-address wallet', () => {
    let component: StartView;

    beforeEach(async () => {
      stubNetwork(ONE_ADDRESS.payment, inscribedCoin());
      component = startComponent(ONE_ADDRESS);
      await settledRecommendation(component);
    });

    it('the SDK blocks with cause named-assets', () => {
      expect(component.fundingRecommendation().status).toBe('expert-required');
      expect(component.fundingExpertCause()).toBe('named-assets');
      expect(component.fundingRecommendation().recommended?.assets?.inscriptionIds).toEqual([COIN_INSCRIPTION]);
    });

    it('Mint is disabled and no coin is picked or marked as picked', () => {
      // The SDK names a recommended coin, the component uses none of it.
      expect(component.fundingRecommendation().recommended?.txid).toBe(COIN.txid);
      expect(component.effectiveFundingUtxo()).toBeNull();
      expect(component.canMint()).toBe(false);
    });

    it('the warning names the coin\'s assets and the shared address, and offers Choose a coin', () => {
      const rendered = expectWarning(component, 'named-assets');
      // The assets of the coin the SDK recommends, by their full id.
      expect(component.expertNoticeView()?.assetLines.map((l) => l.title)).toEqual([COIN_INSCRIPTION]);
      // The id stands in its own element, the identifier face, as the SDK shortens it.
      expect([...rendered.el.querySelectorAll('[data-role="asset-id"]')].map((el) => el.textContent))
        .toEqual([shortenIdentifier(COIN_INSCRIPTION)]);
      expect(component.expertNoticeView()?.layoutLine).toBeDefined();
    });
  });

  describe('content the scan could not check, on a separate-payment-address wallet', () => {
    let component: StartView;

    beforeEach(async () => {
      // ord answers 200 with no sat ranges for an output it has not indexed,
      // so the scan fails and the coin's content is unknown.
      stubNetwork(SEPARATE.payment, notIndexedOutputFixture());
      component = startComponent(SEPARATE);
      await settledRecommendation(component);
    });

    it('the SDK blocks with cause unknown-content even though the wallet keeps a separate payment address', () => {
      expect(component.fundingRecommendation().status).toBe('expert-required');
      expect(component.fundingExpertCause()).toBe('unknown-content');
      expect(component.fundingRecommendation().recommended?.bucket).toBe('failed');
    });

    it('Mint is disabled and no coin is picked or marked as picked', () => {
      expect(component.fundingRecommendation().recommended?.txid).toBe(COIN.txid);
      expect(component.effectiveFundingUtxo()).toBeNull();
      expect(component.canMint()).toBe(false);
    });

    it('the line over the list says the content is unknown, and the coin\'s card offers Check again', () => {
      // No box can name what an unchecked coin carries; the SDK's line over the
      // list says how to go on, and the card is where the scan is asked again.
      expect(component.expertListLine()?.text).toBe('What these coins carry could not be checked. Check again, or pick one below to pay with it anyway.');
      expect(component.coinCards().find((c) => c.view.outpoint === COIN_OUTPOINT)?.view.scanAction).toEqual({ label: 'Check again' });
    });
  });

  /**
   * cubes' own scanner always names what it finds (a scan that detects nothing
   * nameable reads as scan-failed), so this cause reaches the page only through
   * a scan port that answers a bare `has-assets`. The SDK's own orchestrator
   * produces the snapshot from such a port, and the component reads it exactly
   * as it reads the one its own orchestrator emits.
   */
  describe('assets the scan does not name, on a separate-payment-address wallet', () => {
    let component: StartView;

    beforeEach(async () => {
      stubNetwork(SEPARATE.payment, inscribedCoin());
      component = startComponent(SEPARATE);
      const unusedTransport: InscribeBroadcastTransport = {
        testPackage: async () => { throw new Error('unexpected testPackage'); },
        submitPackage: async () => { throw new Error('unexpected submitPackage'); },
        sendTransaction: async () => { throw new Error('unexpected sendTransaction'); },
        txStatus: async () => { throw new Error('unexpected txStatus'); },
        history: { storage: { load: () => { throw new Error('unexpected history read'); }, save: () => { throw new Error('unexpected history write'); }, exclusive: (work) => work() }, earlier: null },
      };
      const orch = new InscribeMintOrchestrator({
        openSends: new OpenSends(() => { throw new Error('nothing is sent in this spec'); }),
        getUtxos: async () => [COIN],
        scan: { classify: async () => 'has-assets' },
        // Read only for a coin the inscribe spends for its own sake; none here.
        catUtxoContent: { inspectCatUtxo: async (op: string) => { throw new Error(`no coin of this spec is spent for its own sake, yet ${op} was read`); } },
        transport: unusedTransport,
        network: Network.Regtest,
        fundingTopology: 'derive',
      });
      await orch.setWallet({
        type: KnownOrdinalWalletType.xpub,
        ordinalsAddress: SEPARATE.ordinals,
        paymentAddress: SEPARATE.payment,
        paymentPublicKey: hex.encode(dummy.dummyPublicKey),
      });
      orch.setFeeRate(10);
      const snapshot = await new Promise<InscribeSnapshot>((resolve) => {
        const unsub = orch.subscribe((s) => {
          const status = s.fundingRecommendation.status;
          if (s.simulations.length > 0 && status !== 'scanning' && status !== 'insufficient') {
            unsub();
            resolve(s);
          }
        });
        orch.setContent({
          source: {
            kind: 'file',
            body: new TextEncoder().encode('<html><!--cubes.haushoppe.art--><body>cube</body></html>'),
            contentType: 'text/html;charset=utf-8',
          },
        });
      });
      component.snap.set(snapshot);
    });

    it('the SDK blocks with cause unnamed-assets even though the wallet keeps a separate payment address', () => {
      expect(component.fundingRecommendation().status).toBe('expert-required');
      expect(component.fundingExpertCause()).toBe('unnamed-assets');
      expect(component.fundingRecommendation().recommended?.bucket).toBe('assets');
    });

    it('Mint is disabled and no coin is picked or marked as picked', () => {
      expect(component.fundingRecommendation().recommended?.txid).toBe(COIN.txid);
      expect(component.effectiveFundingUtxo()).toBeNull();
      expect(component.canMint()).toBe(false);
    });

    it('the line over the list says to pick one of the coins', () => {
      expect(component.expertListLine()?.text).toBe('Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.');
    });
  });

  /**
   * The notice half of the ruling: the wallet keeps its spending money on a
   * separate address and the only coin carries a named inscription, so the
   * reader is told what the coin carries and the mint proceeds with it.
   */
  describe('named assets on a separate-payment-address wallet', () => {
    let component: StartView;

    beforeEach(async () => {
      stubNetwork(SEPARATE.payment, inscribedCoin());
      component = startComponent(SEPARATE);
      await settledRecommendation(component);
    });

    it('the SDK answers asset-notice naming the inscription, and no warning applies', () => {
      expect(component.fundingRecommendation().status).toBe('asset-notice');
      expect(component.fundingAssetNotice()).toBe(true);
      expect(component.fundingExpertCause()).toBeNull();
      expect(component.fundingRecommendation().recommended?.assets?.inscriptionIds).toEqual([COIN_INSCRIPTION]);
    });

    it('Mint is enabled with the named-asset coin as the funding coin', () => {
      expect(component.effectiveFundingUtxo()).toMatchObject({ txid: COIN.txid, vout: COIN.vout });
      expect(component.canMint()).toBe(true);
    });

    it('the mint reaches the signature with that coin as the commit\'s only input', async () => {
      // The watch-only signature is the IO boundary: the prompt receives the
      // unsigned commit and the spec stops there, before any broadcast.
      const prompted: string[] = [];
      const stop = new Error('the spec stops at the signature');
      await expect(component.orch.mint(async ({ base64: psbt }) => {
        prompted.push(psbt);
        throw stop;
      })).rejects.toBe(stop);

      expect(prompted).toHaveLength(1);
      const commit = Transaction.fromPSBT(base64.decode(prompted[0]));
      expect(commit.inputsLength).toBe(1);
      const input = commit.getInput(0);
      expect(input.txid && hex.encode(input.txid)).toBe(COIN.txid);
      expect(input.index).toBe(COIN.vout);
    });
  });

  it('no warning on a clean auto-pick: the cause is null and Mint can proceed', async () => {
    stubNetwork(ONE_ADDRESS.payment, cleanOutputFixture());
    const component = startComponent(ONE_ADDRESS);
    await settledRecommendation(component);
    expect(component.fundingRecommendation().status).toBe('auto');
    expect(component.fundingExpertCause()).toBeNull();
    expect(component.effectiveFundingUtxo()?.txid).toBe(COIN.txid);
  });
});
