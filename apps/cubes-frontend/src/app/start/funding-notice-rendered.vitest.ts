/**
 * @test-kind unit
 * Real:   StartComponent RENDERED through TestBed (its template, the coin cards, the notice block,
 *         FundingExpertRequired, AssetLineText), its own InscribeMintOrchestrator, Cat21Service,
 *         UtxoContentScanner and WalletService (ordpool-sdk, constructed as in app.config.ts)
 * Faked:  fetch -> the esplora UTXO list (electrsConfirmedUtxoFixture, ordpool-sdk/testing), the
 *         fee estimate (preciseFeesFixture, ordpool-sdk/testing), both ord `/output` answers per
 *         coin (runeOutputFixture, rareSatOutputFixture, cleanOutputFixture, notIndexedOutputFixture,
 *         and for an inscription or a cat off the coin's first sat builtCoinAnswers with routesForCoinAnswers for each asset's `/inscription` answer, ordpool-sdk); WalletService storage ->
 *         an in-memory map holding a persisted watch-only identity; environment -> the real one
 *         with loopback hosts, a regtest network and tip, and no cubes index or archive
 *         (vi.mock spreading vi.importActual); SideImageProbeService -> every side renders;
 *         HttpClient -> HttpTestingController, which answers the dollar rate where a test calls answerRate
 * Proves: what a reader SEES in the checkout, read from the DOM: when the coin to be spent
 *         carries an inscription, a cat, a rune or a rare sat, a warning naming that asset sits
 *         above the Mint button; on a wallet with a separate payment address the button stays
 *         enabled, on a wallet that keeps everything at one address it is disabled and the
 *         warning still names the asset; two rare sats on one coin are two linked lines; a coin
 *         whose content was only partly checked (an inscription found, the rune answer missing)
 *         blocks on its own, and picked explicitly gets the "could not be checked" notice naming
 *         the inscription and the unknown rest; with the rare palindrome check on, a coin
 *         holding a palindrome sat names each form, linked to the sat, in the notice and the
 *         list; a coin with assets is badged "Best fit", a clean one "Recommended"; a clean
 *         coin that covers is spent silently; a coin with more inscriptions than anyone reads
 *         by name blocks on every wallet, told as a count with the full list behind it; every
 *         count in a statement, the intro and an info line has its own list directly under
 *         it, one per destination, before the box is ticked; a confirmation gone stale at the
 *         click leaves an empty box and the new list; when
 *         nothing covers, the SDK's sentence for the case and the address to copy; with a dollar rate
 *         no sat amount in the checkout stands without its value, without one no value shows.
 *         LOAD-BEARING: the sibling specs read the component's view model (noticeView,
 *         expertNoticeView), so deleting the notice block or the <app-funding-expert-required>
 *         element from start.component.html leaves them green. This spec is the one that turns
 *         red then; do not drop it as a duplicate.
 */
// NgbPagination translates its labels through $localize, which the app's polyfills load.
import '@angular/localize/init';
import { Input, Output, TemplateRef, ViewChild, provideZonelessChangeDetection, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Subject, firstValueFrom, of } from 'rxjs';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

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
  cat21OrdKeyOfCat,
  createInscribeTransactions,
  getDummyKeypair,
  formatSatsWithFiat,
  InscribeInputError,
  InscribeMintOrchestrator,
  InsufficientFunds,
  KnownOrdinalWalletType,
  LAST_CONNECTED_WALLET,
  Network,
  parseCatId,
  FEE_RAISED_KEEP_PAGE,
  KEEP_FIRST_FEE,
  OPEN_INSCRIBE_REMADE,
  ASK_MAX_MS,
  ONLY_COPY_QUESTION,
  OPEN_SEND_SENT,
  REPEAT_INSCRIBE,
  toScureNetwork,
  ToldSentence,
  TxnOutput,
  UtxoContentScanner,
  WalletService,
  WALLET_WAITING_AFTER_MS,
  type RecommendedFees,
} from 'ordpool-sdk';
import {
  cleanOutputFixture,
  catWithInscriptionAt1000CoinAnswers,
  CapturedCoinAnswers,
  inscribedAt0CoinAnswers,
  builtCoinAnswers,
  notIndexedOutputFixture,
  OUTSPEND_ANSWERS,
  OutputFixture,
  rareSatOutputFixture,
  routesForCoinAnswers,
  runeOutputFixture,
  runeAnswerFixture,
} from 'ordpool-sdk/testing';
import { electrsConfirmedUtxoFixture, preciseFeesFixture } from 'ordpool-sdk/testing';
import { base64, hex } from '@scure/base';
import { p2wpkh, Transaction } from '@scure/btc-signer';

import { environment } from '../../environments/environment';
import { bitcoinNetwork, cat21Config } from '../shared/sdk-tokens';
import { CubePreviewComponent } from '../layout/cube-preview/cube-preview.component';
import { MAX_CUBE_BYTES } from '../../shared/ordinals/cube-size';
import { CubePreviewTitleComponent } from '../layout/cube-preview/cube-preview-title.component';
import { OpenSendsList } from '../layout/open-sends';
import { InscriptionListItemComponent } from '../layout/inscription-list-item/inscription-list-item.component';
import { ToggleIframeDirective } from '../layout/toggle-iframe.directive';
import { AssetLine } from './asset-line';
import { AssetLineText } from './asset-line-text';
import { CoinCard } from './coin-card';
import { FundingDroppedSelection } from './funding-dropped-selection';
import { FundingExpertRequired } from './funding-expert-required';
import { MintError } from './mint-error';
import { PastMints } from './past-mints';
import { TxRef } from './tx-ref';
import { MintHistoryService } from '../services/mint-history.service';
import { OpenSendsService } from '../services/open-sends.service';
import { PastMintsService } from '../services/past-mints.service';
import { SentenceCounts } from './sentence-counts';
import { Moment } from '../layout/moment';
import { CopyId } from '../layout/copy-id';
import { ShortId } from '../layout/short-id';
import { SideImageProbeService } from './side-image-probe.service';
import { ORDINAL_ROUTES } from '../ordinal.routes';
import { StartComponent } from './start.component';

const dummy = getDummyKeypair(toScureNetwork(Network.Regtest));
/** Watch-only identity with a SEPARATE payment address. */
const SEPARATE = { ordinals: dummy.addressP2TR, payment: dummy.addressP2WPKH };
/** Watch-only identity that keeps ordinals and spending money on ONE address. */
const ONE_ADDRESS = { ordinals: dummy.addressP2TR, payment: dummy.addressP2TR };

/** The id of the wallet's only coin in the nth test: the SDK keeps the coins a page has spent, and one file is one page. */
const coinTxid = (n: number) => `${'c'.repeat(8)}${n.toString(16).padStart(48, '0')}${'c'.repeat(8)}`;
/** The wallet's only coin; it covers the mint at the spec's fee rate. Every test has its own. */
const COIN: TxnOutput = electrsConfirmedUtxoFixture({ txid: coinTxid(0), vout: 0, value: 40_000 });
let testNumber = 0;
beforeEach(() => { COIN.txid = coinTxid(++testNumber); });
const outpoint = (u: TxnOutput) => `${u.txid}:${u.vout}`;

const INSCRIPTION = `${'1'.repeat(64)}i0`;
const CAT = parseCatId('3'.repeat(64));
const CAT_NUMBER = 4242;
const VALID_SIDE = `${'a'.repeat(64)}i0`;

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/** A `routes` entry that answers 404, as ord does for an id its index cannot find. */
const NOT_FOUND = Symbol('404');

/** A `routes` entry that answers 503 every time, as an index that is down does. */
const SILENT = Symbol('503');

/**
 * The network as the SDK sees it: the wallet's coins at the payment address
 * (by default the one `COIN`), the fee estimate, both ord `/output` answers for
 * each coin and cat21-ord's cat number. `content` is one answer for `COIN`, or
 * one per outpoint. `routes` is a captured URL to answer table served as is
 * (`routesForCoinAnswers`, ordpool-sdk); a URL in `failAfterFirst` answers once,
 * then 503 on every later request, as an ord that goes down mid-session does.
 * Anything else fails loudly rather than hanging.
 */
function stubNetwork(
  payment: string,
  content: OutputFixture | Record<string, OutputFixture>,
  coins: TxnOutput[] = [COIN],
  routes: Record<string, unknown> = {},
  failAfterFirst: readonly string[] = [],
): void {
  const answered = new Set<string>();
  const byOutpoint: Record<string, OutputFixture> = 'ord' in content && 'cat21Ord' in content
    ? { [outpoint(COIN)]: content as OutputFixture }
    : content as Record<string, OutputFixture>;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${environment.mempoolApiUrl}/api/address/${payment}/utxo`) return json(coins);
    if (url === `${environment.mempoolApiUrl}/api/v1/fees/precise`) return json(preciseFeesFixture());
    if (failAfterFirst.includes(url)) {
      if (answered.has(url)) return new Response('Service Unavailable', { status: 503 });
      answered.add(url);
    }
    if (routes[url] === SILENT) return new Response('Service Unavailable', { status: 503 });
    if (url in routes) return routes[url] === NOT_FOUND ? new Response('not found', { status: 404 }) : json(routes[url]);
    if (url === `${environment.cat21OrdApiUrl}/inscription/${cat21OrdKeyOfCat(CAT)}`) {
      return json({ id: cat21OrdKeyOfCat(CAT), number: CAT_NUMBER });
    }
    for (const [op, answer] of Object.entries(byOutpoint)) {
      if (url === `${environment.ordApiUrl}/output/${op}`) return json(answer.ord);
      if (url === `${environment.cat21OrdApiUrl}/output/${op}`) return json(answer.cat21Ord);
      if (url === `${environment.mempoolApiUrl}/api/tx/${op.replace(':', '/outspend/')}`) return json(OUTSPEND_ANSWERS.unspent);
    }
    // ord's `/rune/<name>` answer (captured, ordpool-sdk), for the etching a rune line links to.
    if (url.startsWith(`${environment.ordApiUrl}/rune/`)) {
      return json(runeAnswerFixture(decodeURIComponent(url.slice(`${environment.ordApiUrl}/rune/`.length))));
    }
    throw new Error(`unexpected request in spec: ${url}`);
  }));
}

/**
 * Where a built coin's asset sits: off its first sat, which the new
 * inscription goes onto, and inside the change, so it returns home and the
 * notice names it. On `COIN` at the spec's fee rate the ledger shows 37 026 sat
 * of change and a 461 sat commit fee: the commit output and the tip fill the
 * coin's first sats, the change holds offsets 2 513 to 39 538, and the fee
 * takes the last sats.
 */
const OFF_LANDING = 10_000;

/**
 * Where a built coin's asset sits when it leaves the wallet: off its first
 * sat and before the change, in the commit's output to the tip address
 * (`environment.haushoppeTipAddress`), which is not the reader's.
 */
const TO_TIP = 1_000;

/** The first sat of block 2016, a difficulty adjustment: a rare sat (2016 blocks of 50 BTC before it). */
/** The SDK's info line for a new inscription on the uncommon first sat of block 1. */
const RARE_LANDING_LINE = 'The new inscription is inscribed on the uncommon sat from block 1. The rare sat is not lost: '
  + 'it stays yours and now carries the new inscription.';

const BLOCK_2016_FIRST_SAT = 2016 * 5_000_000_000;

/** `COIN` built with the given assets and first sat (`builtCoinAnswers`, ordpool-sdk; a common first sat by default). */
function builtCoin(assets: Pick<Parameters<typeof builtCoinAnswers>[0], 'inscriptions' | 'cats' | 'firstSat'>): CapturedCoinAnswers {
  return builtCoinAnswers({ outpoint: outpoint(COIN), value: COIN.value, ...assets });
}

/** `stubNetwork` for `COIN` alone; a built coin also answers its assets' `/inscription` lookups. */
function stubCoin(payment: string, content: OutputFixture | CapturedCoinAnswers): void {
  if (!('ordInscriptions' in content)) return stubNetwork(payment, content);
  const urls = { ordApiUrl: environment.ordApiUrl, cat21OrdApiUrl: environment.cat21OrdApiUrl, esploraApiUrl: `${environment.mempoolApiUrl}/api` };
  stubNetwork(payment, content as unknown as OutputFixture, [COIN], routesForCoinAnswers(content, urls));
}

const USD_RATE = 65_000;

/** Answers the page's open request for the rate, dated now, and renders it. */
function answerRate(): void {
  const requests = TestBed.inject(HttpTestingController).match(`${environment.mempoolApiUrl}/api/v1/prices`);
  expect(requests).toHaveLength(1);
  requests[0].flush({ time: Math.floor(Date.now() / 1000), USD: USD_RATE });
  TestBed.tick();
}

/**
 * Every sat amount a reader or a screen reader gets in `el` that has no dollar
 * value: neither in brackets behind it nor in the ledger's cell for it.
 */
function amountsWithoutValue(el: HTMLElement): string[] {
  const bare = (text: string) => text.match(/\d[\d\u00a0 ]*(?:\.\d{8})?[\u00a0 ](?:sats|BTC)(?![\u00a0 ]\([^)]*\$)/g) ?? [];
  const missing: string[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
  for (let node = walker.currentNode as Element | null; node; node = walker.nextNode() as Element | null) {
    const own = [...node.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('');
    const cell = node.getAttribute('data-testid');
    const partner = cell === 'mint-total-cost' ? 'mint-total-fiat' : `${cell?.replace(/-fee$/, '')}-fiat`;
    const valued = cell !== null && /\$/.test(el.querySelector(`[data-testid="${partner}"]`)?.textContent ?? '');
    if (!valued) missing.push(...bare(own));
    for (const name of ['aria-label', 'title']) missing.push(...bare(node.getAttribute(name) ?? ''));
  }
  return missing;
}

/** The SDK's own refusal of a 700 sat coin. */
function tooSmallACoin(): InscribeInputError {
  try {
    createInscribeTransactions({
      paymentOutput: { ...COIN, value: 700 },
      paymentPublicKey: dummy.dummyPublicKey,
      paymentAddress: SEPARATE.payment,
      recipientAddress: SEPARATE.ordinals,
      body: new TextEncoder().encode('x'),
      contentType: 'text/plain',
      feeRatePerVbyte: 10,
      network: Network.Regtest,
    });
  } catch (err) {
    if (err instanceof InscribeInputError) return err;
    throw err;
  }
  throw new Error('the SDK priced a coin that is too small');
}

/** Waits for the one checkbox the SDK asks for after a pick and ticks it. */
async function tickOnlyConsent(el: HTMLElement): Promise<void> {
  const box = await vi.waitFor(() => {
    TestBed.tick();
    const found = el.querySelector<HTMLInputElement>('[data-testid="mint-consent-input-0"]');
    if (!found) throw new Error('no confirmation after the pick');
    return found;
  }, { timeout: 10_000, interval: 50 });
  expect(el.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
  box.click();
}

function storageWith(identity: { ordinals: string; payment: string; type?: KnownOrdinalWalletType }) {
  const map = new Map<string, string>([[LAST_CONNECTED_WALLET, JSON.stringify({
    type: identity.type ?? KnownOrdinalWalletType.xpub,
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

/** The component's protected members this spec drives. */
interface StartDriver {
  fundingScanning(): boolean;
  walletReady(): boolean;
  priceChecking(): boolean;
  effectiveFundingUtxo(): TxnOutput | null;
  fundingExpertRequired(): boolean;
  landingInfo(): ToldSentence[];
  insufficientFunds(): InsufficientFunds | null;
  orch: { refreshUtxos(): Promise<unknown> };
  consentTicks(): ReadonlySet<string>;
  consentRequests(): { token: string; outpoint: string; statements: string[] }[];
  startCheckout(): void;
  mint(): Promise<void>;
  mintFormData: { update(fn: (v: Record<string, unknown>) => Record<string, unknown>): void };
}

/**
 * The real StartComponent rendered the way the app renders it, with a restored
 * watch-only wallet, the six sides filled, the checkout opened and the content
 * scan settled.
 */
async function renderedCheckout(
  identity: { ordinals: string; payment: string; type?: KnownOrdinalWalletType },
  rarePalindromes: 'on' | 'off' = 'off',
  feeRate = 10,
): Promise<HTMLElement> {
  const config: Cat21SdkConfig = {
    mempoolApiUrl: environment.mempoolApiUrl,
    cat21ApiUrl: 'http://127.0.0.1:3011',
    ordApiUrl: environment.ordApiUrl,
    cat21OrdApiUrl: environment.cat21OrdApiUrl,
    // Regtest with the rare palindrome check off unless a test turns it on:
    // a coin's content is then only what the spec puts on it.
    contentScan: { network: Network.Regtest, rarePalindromes },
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
      { provide: Cat21Service, useFactory: () => Object.assign(new Cat21Service(config, Network.Regtest), liveFees && { recommendedFees$: liveFees }) },
      { provide: UtxoContentScanner, useFactory: () => new UtxoContentScanner(config) },
      { provide: WalletService, useFactory: () => new WalletService({ storage: storageWith(identity), network: Network.Regtest }) },
      {
        provide: SideImageProbeService,
        useValue: { probe: (ids: readonly string[]) => of(Object.fromEntries(ids.map((id) => [id, 'ok']))) },
      },
    ],
  });
  // The app shows the list of open sends above every page. Made first: creating a fixture takes the one before off the document.
  const list = TestBed.createComponent(OpenSendsList);
  list.detectChanges();
  const fixture: ComponentFixture<StartComponent> = TestBed.createComponent(StartComponent);
  (fixture.nativeElement as HTMLElement).prepend(list.nativeElement as HTMLElement);
  const component = fixture.componentInstance as unknown as StartDriver;
  component.mintFormData.update((v) => ({
    ...v,
    inscriptionId1: VALID_SIDE, inscriptionId2: VALID_SIDE, inscriptionId3: VALID_SIDE,
    inscriptionId4: VALID_SIDE, inscriptionId5: VALID_SIDE, inscriptionId6: VALID_SIDE,
    feeRate,
  }));
  fixture.detectChanges();
  component.startCheckout();
  await vi.waitFor(() => {
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    if (!el.querySelector('[data-testid="mint-checkout"]')) throw new Error('checkout not open');
    if (component.fundingScanning()) throw new Error('still scanning');
    if (!component.walletReady()) throw new Error('wallet not restored yet');
    if (component.priceChecking()) throw new Error('price still being computed');
    // Settled: a coin resolved for the spend, the SDK blocked on purpose, it refused
    // the coin (with or without a request to confirm), or nothing covers.
    if (component.effectiveFundingUtxo() === null && !component.fundingExpertRequired()
      && !el.querySelector('[data-testid="mint-refusal"], [data-testid="mint-consents"], [data-testid="mint-insufficient-funds"]')) {
      throw new Error('funding not resolved yet');
    }
    if (!el.querySelector('[data-testid="mint-btn"]')) throw new Error('no Mint button yet');
  }, { timeout: 20_000, interval: 50 });
  fixture.detectChanges();
  rendered = { component, fixture };
  return fixture.nativeElement as HTMLElement;
}

/** The live fee recommendations the next page reads, where a test moves them; null leaves the service's own reading. */
let liveFees: Subject<RecommendedFees> | null = null;

/** The component and fixture of the last `renderedCheckout`, for a test that changes the form afterwards. */
let rendered: { component: StartDriver; fixture: ComponentFixture<StartComponent> } | null = null;

/**
 * The component templates under `src/app`, by file name. The Angular builder
 * inlines `templateUrl` at build time; under vitest the JIT compiler needs each
 * one handed over. Stylesheets come back empty: jsdom lays nothing out, and
 * every assertion here reads document order and attributes, not style.
 */
async function resolveTemplates(): Promise<void> {
  const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
  const byName = new Map<string, string>();
  for (const entry of readdirSync(appDir, { recursive: true, encoding: 'utf8' })) {
    if (entry.endsWith('.html')) byName.set(basename(entry), join(appDir, entry));
  }
  await resolveComponentResources(async (url: string) => {
    if (!url.endsWith('.html')) return '';
    const path = byName.get(basename(url));
    if (!path) throw new Error(`template ${url} not found under ${appDir}`);
    return readFileSync(path, 'utf8');
  });
}

/**
 * vitest runs the components through JIT, which cannot see an `input()` or
 * `output()` field before the class is instantiated. The Angular CLI adds exactly this decorator
 * for JIT builds; this spec does the same for every signal input the start page
 * binds, so the real children render. A child that gains an input and is
 * missing here fails loudly (NG0303), it is never skipped; a missing output leaves its
 * handler unreached, which the pick case below would show as a missing notice.
 */
function registerSignalInputs(): void {
  const signalInputs: [object, string, boolean, string?][] = [
    [StartComponent.prototype, 'collectionSymbol', false],
    [StartComponent.prototype, 'sortParam', false, 'sort'],
    [StartComponent.prototype, 'pageParam', false, 'page'],
    [CubePreviewComponent.prototype, 'cubeDetails', false],
    [CubePreviewTitleComponent.prototype, 'title', false],
    [InscriptionListItemComponent.prototype, 'inscription', false],
    [InscriptionListItemComponent.prototype, 'rarity', false],
    [ToggleIframeDirective.prototype, 'toggleInscriptionId', false],
    [ToggleIframeDirective.prototype, 'previewBase', false],
    [ToggleIframeDirective.prototype, 'cubeHtml', false],
    [AssetLineText.prototype, 'line', true],
    [AssetLine.prototype, 'line', true],
    [AssetLine.prototype, 'testId', false],
    [AssetLine.prototype, 'complete', false],
    [SentenceCounts.prototype, 'counts', true],
    [CoinCard.prototype, 'view', true],
    [CoinCard.prototype, 'index', true],
    [CoinCard.prototype, 'bucket', true],
    [FundingDroppedSelection.prototype, 'dropped', true],
    [FundingExpertRequired.prototype, 'view', true],
    [FundingExpertRequired.prototype, 'cause', true],
    [MintError.prototype, 'userMessage', true],
    [MintError.prototype, 'userMessageCounts', true],
    [MintError.prototype, 'errorMessage', true],
    [MintError.prototype, 'failureCode', false],
    [TxRef.prototype, 'txid', true],
    [TxRef.prototype, 'label', false],
    [TxRef.prototype, 'copy', false],
    [CopyId.prototype, 'value', true],
    [CopyId.prototype, 'what', false],
    [ShortId.prototype, 'value', true],
    [ShortId.prototype, 'opened', false],
    [Moment.prototype, 'seconds', true],
  ];
  for (const [proto, name, required, alias] of signalInputs) {
    Input({ isSignal: true, alias: alias ?? name, required } as never)(proto, name);
  }
  // `viewChild()` likewise: the export/paste modal's template.
  ViewChild('psbtSignModal', { isSignal: true } as never)(StartComponent.prototype, 'psbtSignTemplate');
  ViewChild('keepButton', { isSignal: true } as never)(PastMints.prototype, 'keepButton');
  ViewChild('keep', { isSignal: true } as never)(OpenSendsList.prototype, 'keepButton');
  // `output()` likewise: without this the parent's `(pick)` listens for a DOM event nobody fires.
  const outputs: [object, string][] = [
    [CoinCard.prototype, 'pick'],
    [CoinCard.prototype, 'scan'],
    [FundingExpertRequired.prototype, 'chooseCoin'],
  ];
  for (const [proto, name] of outputs) {
    Output(name)(proto, name);
  }
  Output('openedChange')(ShortId.prototype, 'opened');
}

/** The line that stands for an inscription a sentence shortens: the whole id in the tooltip and in the link. */
const inscriptionLink = (id: string) => ({ href: `https://ordpool.space/tx/${id.slice(0, 64)}?artifact=${id}`, title: id });

/** The links between the nth statement of the box and the next one: outside the label, so opening one never ticks the box. */
function linksUnderStatement(el: HTMLElement, n: number): { href: string | null; title: string | null }[] {
  const holder = el.querySelectorAll('[data-testid="mint-consent-statement"]')[n]?.nextElementSibling;
  expect(holder?.tagName.toLowerCase()).toBe('app-sentence-counts');
  return [...(holder?.querySelectorAll('a') ?? [])].map((a) => ({ href: a.getAttribute('href'), title: a.getAttribute('title') }));
}

const mintButton = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('[data-testid="mint-btn"]');

/** True when `a` comes before `b` in document order, which is reading order in this one-column form. */
const before = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/** One asset line as a reader sees it, whitespace collapsed. */
const lineText = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();

// Rendering the whole start page through JIT takes seconds per test, so each test gets more than the default 5 s.
describe('the checkout SHOWS the assets on the coin it spends, above the Mint button', { timeout: 30_000 }, () => {
  beforeAll(async () => {
    registerSignalInputs();
    await resolveTemplates();
    // jsdom lays nothing out and has no scrollIntoView; the page calls it when
    // the coin list opens. Recorded here so a test can check the list is what
    // gets scrolled to.
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value(this: Element) { scrolledTo.push(this); },
    });
  });

  afterAll(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  beforeEach(() => {
    TestBed.resetTestingModule();
  });

  afterEach(() => {
    // The list of a page goes on asking and storing for as long as the page lives, which here is longer than its test.
    if (rendered) { const { sends } = TestBed.inject(OpenSendsService); for (const { id } of sends.list) sends.close(id, { losesOnlyCopy: true }); }
    vi.unstubAllGlobals();
  });

  describe('a wallet with a separate payment address: a notice, and Mint stays enabled', () => {
    const cases: { name: string; content: () => OutputFixture | CapturedCoinAnswers; names: (lines: Element[]) => void }[] = [
      {
        name: 'an inscription, by its id',
        content: () => builtCoin({ inscriptions: [{ id: INSCRIPTION, offset: OFF_LANDING }] }),
        names: (lines) => expect(lines.map((l) => l.getAttribute('title'))).toEqual([INSCRIPTION]),
      },
      {
        name: 'a cat, by its number',
        content: () => builtCoin({ cats: [{ key: cat21OrdKeyOfCat(CAT), number: CAT_NUMBER, offset: OFF_LANDING }] }),
        names: (lines) => expect(lines.map(lineText)).toEqual([`Cat #${CAT_NUMBER}`]),
      },
      {
        name: 'a rune, by its name and the amount on this coin',
        content: () => runeOutputFixture(),
        // The captured regtest rune: 1000.00 ORDPOOL•PSNYYLKJ, symbol '@', printed as ord prints a pile.
        names: (lines) => expect(lines.map(lineText)).toEqual(['Rune ORDPOOL•PSNYYLKJ 1000 @']),
      },
      {
        name: 'a rare sat off the first sat, by the block it opens',
        // The coin's sat at OFF_LANDING opens block 2016, a difficulty adjustment; its first sat is common.
        content: () => builtCoin({ firstSat: BLOCK_2016_FIRST_SAT - OFF_LANDING }),
        names: (lines) => expect(lines.map(lineText)).toEqual(['Rare sat from block 2016']),
      },
    ];

    for (const c of cases) {
      it(`names ${c.name}`, async () => {
        stubCoin(SEPARATE.payment, c.content());
        const el = await renderedCheckout(SEPARATE);

        const notice = el.querySelector('[data-testid="mint-asset-notice"]');
        const button = mintButton(el);
        expect(notice).not.toBeNull();
        expect(button).not.toBeNull();
        if (!notice || !button) return;
        expect(lineText(notice.querySelector('[data-testid="mint-asset-notice-heading"]') ?? notice))
          .toBe('This payment uses a coin that carries assets');
        c.names([...notice.querySelectorAll('[data-testid="mint-asset-notice-item"]')]);
        // The SDK followed every asset on the coin through the build, so what
        // the notice still names comes back to the wallet, in the SDK's words.
        expect(lineText(notice.querySelector('[data-testid="mint-asset-notice-destination"]') ?? notice))
          .toBe('They leave the coin and come back to you, so they stay yours.');
        expect(before(notice, button)).toBe(true);
        expect(button.disabled).toBe(false);
        expect(el.querySelector('[data-testid="mint-expert-required"]')).toBeNull();
      });
    }
  });

  /**
   * An asset the build sends away from the wallet is no line of the notice:
   * the SDK names it in the sentence above a box and in the box's statement
   * with the full address, and Mint waits for the box.
   */
  describe('a wallet with a separate payment address: an asset that leaves the wallet needs a box', () => {
    const shortInscription = `Inscription ${INSCRIPTION.slice(0, 8)}…${INSCRIPTION.slice(-8)}`;
    const cases: { name: string; content: () => CapturedCoinAnswers; short: string; linked: { href: string; title: string }[] }[] = [
      {
        name: 'an inscription',
        content: () => builtCoin({ inscriptions: [{ id: INSCRIPTION, offset: TO_TIP }] }),
        short: shortInscription,
        linked: [inscriptionLink(INSCRIPTION)],
      },
      {
        name: 'a cat',
        content: () => builtCoin({ cats: [{ key: cat21OrdKeyOfCat(CAT), number: CAT_NUMBER, offset: TO_TIP }] }),
        short: `Cat #${CAT_NUMBER}`,
        linked: [],
      },
      {
        name: 'a rare sat',
        // The coin's sat at TO_TIP opens block 2016; its first sat is common.
        content: () => builtCoin({ firstSat: BLOCK_2016_FIRST_SAT - TO_TIP }),
        short: 'the rare sat from block 2016',
        linked: [],
      },
    ];

    for (const c of cases) {
      it(`${c.name}: the SDK's sentence and statement, Mint enabled only once the box is ticked`, async () => {
        stubCoin(SEPARATE.payment, c.content());
        const el = await renderedCheckout(SEPARATE);

        const intro = el.querySelector('[data-testid="mint-consent-intro"]');
        expect(intro).not.toBeNull();
        expect(lineText(intro ?? el)).toBe(`The coin paying for this inscription carries ${c.short}, which leaves your wallet `
          + 'with this transaction. Confirm it below to use this coin.');
        expect([...el.querySelectorAll('[data-testid="mint-consent-statement"]')].map(lineText))
          .toEqual([`I know that ${c.short} goes to an address that is not yours (${environment.haushoppeTipAddress}).`]);
        expect(linksUnderStatement(el, 0)).toEqual(c.linked);
        expect([...el.querySelectorAll('[data-testid="mint-asset-notice-item"]')].map(lineText)).not.toContain(c.short);
        expect(mintButton(el)?.disabled).toBe(true);

        await tickOnlyConsent(el);
        await vi.waitFor(() => {
          TestBed.tick();
          if (mintButton(el)?.disabled !== false) throw new Error('Mint still disabled after the box');
        }, { timeout: 10_000, interval: 50 });
      });
    }
  });

  it('a wallet with one address for everything: the warning names the inscription, and Mint is disabled', async () => {
    stubCoin(ONE_ADDRESS.payment, builtCoin({ inscriptions: [{ id: INSCRIPTION, offset: OFF_LANDING }] }));
    const el = await renderedCheckout(ONE_ADDRESS);

    const warning = el.querySelector('[data-testid="mint-expert-required"]');
    const button = mintButton(el);
    expect(warning).not.toBeNull();
    expect(button).not.toBeNull();
    if (!warning || !button) return;
    expect(lineText(warning.querySelector('[data-testid="mint-expert-required-heading"]') ?? warning))
      .toBe('Choose a coin for this payment');
    // What it carries is the box's to say, how to go on the line's over the list: neither says both.
    expect(lineText(el.querySelector('[data-testid="mint-expert-list-line"]') ?? el))
      .toBe('Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.');
    expect([...warning.querySelectorAll('[title]')].map((l) => l.getAttribute('title'))).toEqual([INSCRIPTION]);
    expect(before(warning, button)).toBe(true);
    expect(button.disabled).toBe(true);
  });

  for (const [layout, wallet] of [['a separate payment address', SEPARATE], ['one address for everything', ONE_ADDRESS]] as const) {
    it(`${layout}, twelve inscriptions on the only coin: the box counts them, opens the full list, and Mint is disabled`, async () => {
      const ids = Array.from({ length: 12 }, (_, i) => `${(i + 1).toString(16).padStart(64, '0')}i0`);
      stubCoin(wallet.payment, builtCoin({ inscriptions: ids.map((id, i) => ({ id, offset: OFF_LANDING + i })) }));
      const el = await renderedCheckout(wallet);

      const box = el.querySelector('[data-testid="mint-expert-required"]');
      const button = mintButton(el);
      expect(box).not.toBeNull();
      expect(button).not.toBeNull();
      if (!box || !button) return;
      expect(box.getAttribute('data-cause')).toBe('many-assets');
      expect(before(box, button)).toBe(true);
      expect(button.disabled).toBe(true);
      const count = box.querySelector<HTMLButtonElement>('[data-role="asset-count"]');
      expect(count ? lineText(count) : null).toBe('12 inscriptions');
      count?.click();
      TestBed.tick();
      expect([...box.querySelectorAll('[data-role="asset-items"] a')].map((a) => a.getAttribute('title'))).toEqual(ids);
      // The one coin there is, and still no fit for spending.
      expect(el.querySelector('[data-testid="mint-row-value-0"]')).not.toBeNull();
      expect(el.querySelector('[data-testid="mint-row-badge-0"]')).toBeNull();
    });
  }

  describe('nothing covers: the SDK\'s sentence for the case, word for word, and the address to copy', () => {
    const small = (digit: string, value: number) => electrsConfirmedUtxoFixture({ txid: digit.repeat(64), vout: 0, value });
    const cases: { kind: InsufficientFunds['kind']; coins: TxnOutput[]; sentence: (amount: string) => string }[] = [
      {
        kind: 'no-coins', coins: [],
        sentence: (amount) => `There is no bitcoin in your wallet to pay with. Send at least ${amount} sats to ${SEPARATE.payment} to continue.`,
      },
      {
        kind: 'too-little', coins: [small('d', 1_000)],
        sentence: (amount) => `There is not enough bitcoin in your wallet to pay for this inscription at this fee rate. Send at least ${amount} sats to ${SEPARATE.payment}, or lower the fee rate.`,
      },
      {
        kind: 'no-single-coin', coins: [small('d', 2_000), small('e', 2_000)],
        sentence: (amount) => `No single coin in your wallet is large enough to pay for this inscription at this fee rate. Send at least ${amount} sats to ${SEPARATE.payment} in one payment, or lower the fee rate.`,
      },
    ];

    for (const c of cases) {
      it(c.kind, async () => {
        stubNetwork(SEPARATE.payment, Object.fromEntries(c.coins.map((coin) => [outpoint(coin), cleanOutputFixture()])), c.coins);
        const el = await renderedCheckout(SEPARATE);
        await vi.waitFor(() => {
          TestBed.tick();
          if (!rendered?.component.insufficientFunds()?.requiredSats) throw new Error('the amount is not known yet');
        }, { timeout: 10_000, interval: 50 });

        const shortfall = rendered?.component.insufficientFunds();
        expect(shortfall?.kind).toBe(c.kind);
        const amount = String(shortfall?.requiredSats).replace(/\B(?=(\d{3})+$)/g, ' ');
        const box = el.querySelector('[data-testid="mint-insufficient-funds"]');
        const message = box?.querySelector('[data-testid="mint-insufficient-funds-message"]');
        expect(message?.textContent).toBe(shortfall?.userMessage);
        expect(lineText(message ?? el)).toBe(c.sentence(amount));
        // Nothing of the page's own beside the sentence but the copy button.
        const copy = box?.querySelector<HTMLButtonElement>('[data-testid="mint-copy-payment-address"]');
        expect(lineText(box ?? el)).toBe(`${c.sentence(amount)}Copy address`);
        expect(mintButton(el)?.disabled).toBe(true);

        // With the rate the value stands behind the amount, and the button still copies the address alone.
        answerRate();
        const valued = formatSatsWithFiat(shortfall?.requiredSats ?? 0, USD_RATE, { currency: 'USD' }).replace(/\u00a0/g, ' ');
        expect(valued).toMatch(/^\d[\d ]* sats \(\$\d+\.\d\d\)$/);
        expect(lineText(message ?? el)).toBe(c.sentence(amount).replace(`${amount} sats`, valued));

        const writeText = vi.fn(async () => undefined);
        vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
        copy?.click();
        await vi.waitFor(() => {
          TestBed.tick();
          if (lineText(copy ?? el) !== 'Copied') throw new Error('not copied yet');
        }, { timeout: 10_000, interval: 50 });
        expect(writeText.mock.calls).toEqual([[SEPARATE.payment]]);
      });
    }
  });

  it('with a rate no amount in the checkout stands without its value, without one no value shows', async () => {
    // One coin that pays and one too small to be picked, so the list shows both kinds of card.
    const small = electrsConfirmedUtxoFixture({ txid: 'd'.repeat(64), vout: 0, value: 700 });
    stubNetwork(SEPARATE.payment, { [outpoint(COIN)]: cleanOutputFixture(), [outpoint(small)]: cleanOutputFixture() }, [COIN, small]);
    const el = await renderedCheckout(SEPARATE);
    await openCoinList(el);
    expect(el.textContent).not.toContain('$');
    // The page without a rate is what the finder calls bare, so it can find one.
    const sats = amountsWithoutValue(el);
    expect(sats.map((t) => t.replace(/\u00a0/g, ' '))).toEqual(expect.arrayContaining(['40 000 sats', '700 sats']));

    answerRate();
    expect(amountsWithoutValue(el)).toEqual([]);
    expect(['mint-row-value-0', 'mint-row-value-1'].map((id) => lineText(el.querySelector(`[data-testid="${id}"]`) ?? el)))
      .toEqual(['40 000 sats ($26.00)', '700 sats ($0.46)']);
    expect(el.querySelector('[data-testid="mint-expert-pick-0"]')?.getAttribute('aria-label')).toBe('40\u00a0000\u00a0sats\u00a0($26.00)');
    expect(lineText(el.querySelector('[data-testid="mint-row-fee-0"]') ?? el)).toMatch(/^Fee [\d ]+ sats \(\$\d+\.\d\d\)$/);
  });

  it('from 0.01 BTC on an amount reads in bitcoin, one sat below it in sats, on the coin cards and in Details', async () => {
    const coins = [1_500_000, 1_000_000, 999_999].map((value, i) => electrsConfirmedUtxoFixture({ txid: String(i + 1).repeat(64), vout: 0, value }));
    stubNetwork(SEPARATE.payment, Object.fromEntries(coins.map((c) => [outpoint(c), cleanOutputFixture()])), coins);
    const el = await renderedCheckout(SEPARATE);
    await openCoinList(el);
    const cards = () => coins.map((_, i) => lineText(el.querySelector(`[data-testid="mint-row-value-${i}"]`) ?? el));
    expect(cards()).toEqual(['0.01500000 BTC', '0.01000000 BTC', '999 999 sats']);
    // The finder sees an amount in bitcoin too, so its empty list below says something.
    expect(amountsWithoutValue(el).map((t) => t.replace(/\u00a0/g, ' '))).toEqual(expect.arrayContaining(['0.01500000 BTC', '0.01000000 BTC', '999 999 sats']));

    answerRate();
    expect(cards()).toEqual(['0.01500000 BTC ($975.00)', '0.01000000 BTC ($650.00)', '999 999 sats ($650.00)']);
    expect(coins.map((_, i) => el.querySelector(`[data-testid="mint-expert-pick-${i}"]`)?.getAttribute('aria-label')))
      .toEqual(['0.01500000\u00a0BTC\u00a0($975.00)', '0.01000000\u00a0BTC\u00a0($650.00)', '999\u00a0999\u00a0sats\u00a0($650.00)']);

    // The change of the largest coin is in bitcoin, the fees beside it in sats, each with its value.
    el.querySelector<HTMLInputElement>('[data-testid="mint-expert-pick-0"]')?.click();
    await vi.waitFor(() => {
      TestBed.tick();
      expect(lineText(el.querySelector('[data-testid="mint-found-funds-change"]') ?? el)).toMatch(/^0\.014\d{5} BTC$/);
    }, { timeout: 10_000, interval: 50 });
    expect(lineText(el.querySelector('[data-testid="mint-found-funds-commit-fee"]') ?? el)).toMatch(/^[\d ]+ sats$/);
    expect(amountsWithoutValue(el)).toEqual([]);
  });

  it('a card says why its coin cannot be picked in sentences for people, each amount with its value', async () => {
    // One coin that pays and three below what the mint needs: 700 and 300 sats below the commit output too.
    const small = [700, 300, 1_600].map((value, i) => electrsConfirmedUtxoFixture({ txid: String(i + 1).repeat(64), vout: 0, value }));
    stubNetwork(SEPARATE.payment, Object.fromEntries([COIN, ...small].map((c) => [outpoint(c), cleanOutputFixture()])), [COIN, ...small]);
    const el = await renderedCheckout(SEPARATE);
    const orch = rendered?.component.orch as unknown as { patch(next: object): void };
    const snap = () => (rendered?.component as unknown as { snap(): { candidateFees: { value: number; finalFeeSats: number | null }[] } }).snap();
    (rendered?.component as unknown as { setFeePreset(rate: number): void }).setFeePreset(10);
    await openCoinList(el);
    answerRate();

    const reasons = () => [...el.querySelectorAll('[data-role="disabled-reason"]')].map((r) => lineText(r));
    await vi.waitFor(() => {
      TestBed.tick();
      if (reasons().length !== small.length) throw new Error(`${reasons().length} reasons`);
    }, { timeout: 10_000, interval: 50 });
    expect(reasons()).toEqual(small.map(() => 'Can\u2019t be picked: too small at 10 sat/vB.'));

    // The builder fails with a developer's text: the card says the SDK's sentence, never the text.
    const rows = snap().candidateFees;
    const withRow = (extra: object) => {
      orch.patch({ candidateFees: rows.map((r) => (r.finalFeeSats === null ? { ...r, ...extra } : r)) });
      TestBed.tick();
      return new Set(reasons());
    };
    const forTheLog = 'Funding insufficient: input=700, padding=0, commitOutput=1546, commitFee=0';
    expect(withRow({ unavailableReason: forTheLog })).toEqual(new Set(['Can\u2019t be picked: the transaction cannot be built with this coin.']));
    expect(el.innerHTML).not.toContain('commitOutput');

    // The builder worded it for the person: its sentence, the amount with its value.
    const { userMessageParts } = tooSmallACoin();
    expect(withRow({ unavailableReason: forTheLog, unavailableReasonParts: userMessageParts }))
      .toEqual(new Set(['Can\u2019t be picked: This coin holds 700 sats ($0.46), which does not cover the inscription and its fees.']));
    expect(amountsWithoutValue(el)).toEqual([]);
  });

  it('a failed mint whose sentence names an amount shows its value with a rate, and the sentence alone without', async () => {
    stubNetwork(SEPARATE.payment, cleanOutputFixture());
    const el = await renderedCheckout(SEPARATE);
    const refusal = tooSmallACoin();
    (rendered?.component.orch as unknown as { patch(next: object): void }).patch({
      state: 'error', errorMessage: refusal.message, userMessage: refusal.userMessage,
      userMessageParts: refusal.userMessageParts, userMessageCounts: [], failureCode: refusal.code,
    });
    TestBed.tick();
    const shown = () => lineText(el.querySelector('[data-testid="mint-error-message"]') ?? el);
    expect(shown()).toBe('❌ This coin holds 700 sats, which does not cover the inscription and its fees.');
    answerRate();
    expect(shown()).toBe('❌ This coin holds 700 sats ($0.46), which does not cover the inscription and its fees.');
  });

  it('a coin whose content could not be checked, picked explicitly: the notice says so above Mint', async () => {
    stubNetwork(SEPARATE.payment, notIndexedOutputFixture());
    const el = await renderedCheckout(SEPARATE);

    // Unknown content blocks on every wallet layout until the reader decides.
    expect(mintButton(el)?.disabled).toBe(true);
    const radio = el.querySelector<HTMLInputElement>('[data-testid="mint-expert-pick-0"]');
    expect(radio).not.toBeNull();
    radio?.click();
    // The pick asks for the SDK's confirmation first; once it is given the coin is spent behind the notice.
    await tickOnlyConsent(el);
    const notice = await vi.waitFor(() => {
      TestBed.tick();
      const found = el.querySelector('[data-testid="mint-asset-notice"]');
      if (!found) throw new Error('no notice after the confirmation');
      return found;
    }, { timeout: 10_000, interval: 50 });

    const button = mintButton(el);
    expect(button).not.toBeNull();
    if (!button) return;
    expect(lineText(notice.querySelector('[data-testid="mint-asset-notice-heading"]') ?? notice))
      .toBe('This payment uses a coin whose contents could not be checked');
    expect(before(notice, button)).toBe(true);
  });

  it('a coin holding two block starts names each rare sat on its own linked line, above Mint', async () => {
    // Two ranges of 20 000 sats, opening on the first sats of blocks 1 and 2
    // (each block's first sat is uncommon); 40 000 in all, the coin's value.
    const base = cleanOutputFixture();
    const ranges: [number, number][] = [[5_000_000_000, 5_000_020_000], [10_000_000_000, 10_000_020_000]];
    stubNetwork(SEPARATE.payment, { ord: { ...base.ord, sat_ranges: ranges }, cat21Ord: { ...base.cat21Ord, sat_ranges: ranges } });
    const el = await renderedCheckout(SEPARATE);

    const notice = el.querySelector('[data-testid="mint-asset-notice"]');
    const button = mintButton(el);
    expect(notice).not.toBeNull();
    expect(button).not.toBeNull();
    if (!notice || !button) return;
    // Block 1's first sat is the coin's first sat, which the new inscription goes onto: it stays the
    // reader's, so it is an info line. Block 2's sat leaves with the coin, so the notice names it.
    const items = [...notice.querySelectorAll('[data-testid="mint-asset-notice-item"]')];
    expect(items.map(lineText)).toEqual(['Uncommon sat from block 2']);
    expect(items.map((i) => i.getAttribute('href')?.replace(/^.*(\/sat\/)/, '$1'))).toEqual(['/sat/10000000000']);
    const info = [...el.querySelectorAll('[data-testid="mint-landing-info-line"]')].map(lineText);
    expect(info).toEqual([RARE_LANDING_LINE]);
    expect(before(notice, button)).toBe(true);
    expect(button.disabled).toBe(false);
  });

  for (const [layout, wallet] of [['separate payment address', SEPARATE], ['one address, without a pick', ONE_ADDRESS]] as const) {
    it(`${layout}, a rare sat only on the coin's first sat: an info line in the SDK's words, no notice, Mint enabled`, async () => {
      // The captured coin opens on the first sat of block 2016, a difficulty adjustment, and carries nothing else.
      stubNetwork(wallet.payment, rareSatOutputFixture());
      const el = await renderedCheckout(wallet);
      // One address for everything too: the rare sat stays on the landing sat
      // at the wallet's own address, so the SDK uses the coin without a pick.
      await vi.waitFor(() => {
        TestBed.tick();
        if (!el.querySelector('[data-testid="mint-landing-info"]')) throw new Error('no landing info yet');
      }, { timeout: 10_000, interval: 50 });
      expect(el.querySelector('[data-testid="mint-expert-pick-0"]:checked')).toBeNull();

      const lines = [...el.querySelectorAll('[data-testid="mint-landing-info-line"]')].map(lineText);
      expect(lines).toEqual(['The new inscription is inscribed on the rare sat from block 2016. The rare sat is not lost: '
        + 'it stays yours and now carries the new inscription.']);
      expect(el.querySelector('[data-testid="mint-asset-notice"]')).toBeNull();
      expect(el.querySelector('[data-testid="mint-expert-required"]')).toBeNull();
      expect(el.querySelector('input[type="checkbox"]')).toBeNull();
      expect(mintButton(el)?.disabled).toBe(false);
    });
  }

  describe('a coin with a found inscription whose full ord could not say about runes (runes: null)', () => {
    /** The captured inscription answer with the rune index's answer missing: content only partly known. */
    function partlyChecked(): CapturedCoinAnswers {
      const f = builtCoin({ inscriptions: [{ id: INSCRIPTION, offset: OFF_LANDING }] });
      return { ...f, ord: { ...f.ord, runes: null } };
    }
    const INCOMPLETE = 'Other content on this coin could not be checked';

    it('is not spent on its own: Mint is disabled and its card names the inscription and what stays unknown', async () => {
      stubCoin(SEPARATE.payment, partlyChecked());
      const el = await renderedCheckout(SEPARATE);

      expect(mintButton(el)?.disabled).toBe(true);
      expect(el.querySelector('[data-testid="mint-asset-notice"]')).toBeNull();
      const card = el.querySelector('[data-testid="mint-expert-details"]');
      expect(card?.querySelector(`[title="${INSCRIPTION}"]`)).not.toBeNull();
      expect(lineText(card ?? el)).toContain(INCOMPLETE);
    });

    it('picked explicitly: the notice says it could not be checked, names the inscription and the unknown rest, above Mint', async () => {
      stubCoin(SEPARATE.payment, partlyChecked());
      const el = await renderedCheckout(SEPARATE);
      el.querySelector<HTMLInputElement>('[data-testid="mint-expert-pick-0"]')?.click();
      await tickOnlyConsent(el);
      const notice = await vi.waitFor(() => {
        TestBed.tick();
        const found = el.querySelector('[data-testid="mint-asset-notice"]');
        if (!found) throw new Error('no notice after the confirmation');
        return found;
      }, { timeout: 10_000, interval: 50 });

      const button = mintButton(el);
      expect(button).not.toBeNull();
      if (!button) return;
      expect(lineText(notice.querySelector('[data-testid="mint-asset-notice-heading"]') ?? notice))
        .toBe('This payment uses a coin whose contents could not be checked');
      expect([...notice.querySelectorAll('li')].map((li) => [lineText(li), li.querySelector('[title]')?.getAttribute('title') ?? null]))
        .toEqual([[`Inscription ${INSCRIPTION.slice(0, 8)}…${INSCRIPTION.slice(-8)}`, INSCRIPTION], [INCOMPLETE, null]]);
      expect(before(notice, button)).toBe(true);
      expect(button.disabled).toBe(false);
    });
  });

  it('the coin list runs largest value first, and the best fit is marked on its own row, not moved up', async () => {
    // Three coins that all carry an inscription, handed over by the wallet in
    // neither value order; on a one-address wallet the mint blocks and the list
    // is open. ord's best fit is the smallest covering coin, 40 000 sat.
    const small = electrsConfirmedUtxoFixture({ txid: 'd'.repeat(64), vout: 0, value: 40_000 });
    const big = electrsConfirmedUtxoFixture({ txid: 'e'.repeat(64), vout: 1, value: 300_000 });
    const mid = electrsConfirmedUtxoFixture({ txid: 'f'.repeat(64), vout: 2, value: 100_000 });
    // Each coin carries an inscription off its first sat, with both ords' answers.
    const coins = [[small, '4'], [big, '5'], [mid, '6']] as const;
    const built = coins.map(([coin, digit]) => builtCoinAnswers({
      outpoint: outpoint(coin), value: coin.value, inscriptions: [{ id: `${digit.repeat(64)}i0`, offset: OFF_LANDING }],
    }));
    const urls = { ordApiUrl: environment.ordApiUrl, cat21OrdApiUrl: environment.cat21OrdApiUrl, esploraApiUrl: `${environment.mempoolApiUrl}/api` };
    stubNetwork(
      ONE_ADDRESS.payment,
      Object.fromEntries(built.map((b) => [b.outpoint, b as unknown as OutputFixture])),
      [small, big, mid],
      Object.assign({}, ...built.map((b) => routesForCoinAnswers(b, urls))),
    );
    const el = await renderedCheckout(ONE_ADDRESS);

    const values = [0, 1, 2].map((i) => lineText(el.querySelector(`[data-testid="mint-row-value-${i}"]`) ?? el));
    expect(values).toEqual(['300 000 sats', '100 000 sats', '40 000 sats']);
    const badges = [0, 1, 2].map((i) => {
      const badge = el.querySelector(`[data-testid="mint-row-badge-${i}"]`);
      return badge ? lineText(badge) : null;
    });
    expect(badges).toEqual([null, null, 'Best fit, not picked']);
  });

  /** Elements the page scrolled into view, in order. */
  const scrolledTo: Element[] = [];

  /** Opens the coin list from the notice or the cost line, whichever the state offers. */
  async function openCoinList(el: HTMLElement): Promise<void> {
    const opener = el.querySelector<HTMLButtonElement>('[data-testid="mint-asset-notice-choose"]')
      ?? el.querySelector<HTMLButtonElement>('[data-testid="mint-change-coin"]');
    expect(opener).not.toBeNull();
    opener?.click();
    await vi.waitFor(() => {
      TestBed.tick();
      if (!el.querySelector('[data-testid="mint-row-value-0"]')) throw new Error('coin list not open');
      if (scrolledTo.at(-1)?.getAttribute('data-testid') !== 'mint-expert-details') throw new Error('not scrolled to the list yet');
    }, { timeout: 10_000, interval: 50 });
  }

  describe('the recommendation badge', () => {
    it('a coin with assets the SDK resolves to (asset-notice) reads "Best fit", never "Recommended"', async () => {
      stubCoin(SEPARATE.payment, builtCoin({ inscriptions: [{ id: INSCRIPTION, offset: OFF_LANDING }] }));
      const el = await renderedCheckout(SEPARATE);
      await openCoinList(el);

      const badge = el.querySelector('[data-testid="mint-row-badge-0"]');
      expect(badge ? lineText(badge) : null).toBe('Best fit');
      expect(lineText(el)).not.toContain('Recommended');
    });

    it('a clean coin the SDK picks on its own (auto) reads "Recommended"', async () => {
      stubNetwork(SEPARATE.payment, cleanOutputFixture());
      const el = await renderedCheckout(SEPARATE);
      await openCoinList(el);

      const badge = el.querySelector('[data-testid="mint-row-badge-0"]');
      expect(badge ? lineText(badge) : null).toBe('Recommended');
    });
  });

  it('with the rare palindrome check on, a coin holding a palindrome sat names it, linked, in the list and the notice above Mint', async () => {
    // 40 000 sats of block 1, from 5 000 100 000: the only palindrome in it with
    // at most three distinct digits is 5 000 110 005 (digits 5, 0, 1), and block
    // 1 is a palindromic height, so it is a paliblock too. No block start lies
    // in the range.
    const base = cleanOutputFixture();
    const ranges: [number, number][] = [[5_000_100_000, 5_000_140_000]];
    stubNetwork(SEPARATE.payment, { ord: { ...base.ord, sat_ranges: ranges }, cat21Ord: { ...base.cat21Ord, sat_ranges: ranges } });
    const el = await renderedCheckout(SEPARATE, 'on');

    const notice = el.querySelector('[data-testid="mint-asset-notice"]');
    const button = mintButton(el);
    expect(notice).not.toBeNull();
    expect(button).not.toBeNull();
    if (!notice || !button) return;
    // The SDK's lines, one per palindrome form, each linked to the sat's page.
    const lines = [
      ['Rare sat: Paliblock palindrome 5000110005', '/sat/5000110005'],
      ['Rare sat: 3D palindrome 5000110005', '/sat/5000110005'],
    ];
    const read = (root: Element) => [...root.querySelectorAll('a[href*="/sat/"]')]
      .map((a) => [lineText(a), a.getAttribute('href')?.replace(/^.*(\/sat\/)/, '$1')]);
    expect(read(notice)).toEqual(lines);
    expect(before(notice, button)).toBe(true);
    // A separate payment address: the notice informs, Mint goes ahead.
    expect(button.disabled).toBe(false);

    await openCoinList(el);
    const card = el.querySelector('[data-testid="mint-expert-details"]');
    expect(card).not.toBeNull();
    if (card) expect(read(card)).toEqual(lines);
  });

  it('a clean coin that covers is spent without a notice, and Mint is enabled', async () => {
    stubNetwork(SEPARATE.payment, cleanOutputFixture());
    const el = await renderedCheckout(SEPARATE);

    expect(el.querySelector('[data-testid="mint-asset-notice"]')).toBeNull();
    expect(el.querySelector('[data-testid="mint-expert-required"]')).toBeNull();
    expect(mintButton(el)?.disabled).toBe(false);
  });

  /**
   * What lands on the coin's first sat and stays the reader's is an info line
   * without a checkbox; what would leave the wallet, or what could not be
   * read, is a checkbox labelled with the SDK's statements, and Mint waits
   * for every box. The coins come from captured answers of both ords
   * (`routesForCoinAnswers`, ordpool-sdk), so the SDK reads each asset's real
   * position.
   */
  describe('confirmations and landing info, read from the DOM', () => {
    const urls = { ordApiUrl: environment.ordApiUrl, cat21OrdApiUrl: environment.cat21OrdApiUrl, esploraApiUrl: `${environment.mempoolApiUrl}/api` };

    /** The captured coin as the wallet's only coin, served with both ords' answers. */
    function stubCapturedCoin(payment: string, answers: CapturedCoinAnswers): void {
      const [txid, vout] = answers.outpoint.split(':');
      const coin = electrsConfirmedUtxoFixture({ txid, vout: Number(vout), value: Number(answers.ord['value']) });
      stubNetwork(payment, {}, [coin], routesForCoinAnswers(answers, urls));
    }

    /** Picks the one coin offered on a one-address wallet and waits for the SDK's answer to that pick. */
    async function pickOnlyCoin(el: HTMLElement, settled: string): Promise<void> {
      const radio = el.querySelector<HTMLInputElement>('[data-testid="mint-expert-pick-0"]');
      expect(radio).not.toBeNull();
      radio?.click();
      await vi.waitFor(() => {
        TestBed.tick();
        if (!el.querySelector(`[data-testid="${settled}"]`)) throw new Error(`no ${settled} after the pick`);
      }, { timeout: 10_000, interval: 50 });
    }

    const checkboxes = (el: HTMLElement) => [...el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];

    const infoCases: { name: string; answers: () => CapturedCoinAnswers; line: string; covered: string }[] = [
      {
        name: 'an inscription on the coin\'s first sat, which is also a rare sat',
        // Captured: the regtest coin opens on the first sat of block 1, which carries the inscription.
        answers: inscribedAt0CoinAnswers,
        line: 'The new inscription is inscribed on a sat that already carries Inscription 192146ab…0c6da7i0, '
          + 'which is also the uncommon sat from block 1. Both stay yours.',
        covered: 'Inscription 192146ab…0c6da7i0',
      },
      {
        name: 'an inscription on the coin\'s common first sat',
        answers: () => builtCoin({ inscriptions: [{ id: INSCRIPTION, offset: 0 }] }),
        line: `The new inscription is inscribed on a sat that already carries Inscription ${INSCRIPTION.slice(0, 8)}…${INSCRIPTION.slice(-8)}. Both stay yours.`,
        covered: `Inscription ${INSCRIPTION.slice(0, 8)}…${INSCRIPTION.slice(-8)}`,
      },
      {
        name: 'a cat on the coin\'s first sat',
        answers: () => builtCoin({ cats: [{ key: cat21OrdKeyOfCat(CAT), number: CAT_NUMBER, offset: 0 }] }),
        line: `The new inscription is inscribed on the sat of Cat #${CAT_NUMBER}. Cat #${CAT_NUMBER} is not lost: it stays yours `
          + 'and now also carries the new inscription.',
        covered: `Cat #${CAT_NUMBER}`,
      },
    ];

    for (const c of infoCases) {
      it(`one address, ${c.name}: an info line in the SDK's words, no checkbox, no pick, Mint enabled`, async () => {
        stubCapturedCoin(ONE_ADDRESS.payment, c.answers());
        const el = await renderedCheckout(ONE_ADDRESS, 'off', 1);
        await vi.waitFor(() => {
          TestBed.tick();
          if (!el.querySelector('[data-testid="mint-landing-info"]')) throw new Error('no landing info yet');
        }, { timeout: 10_000, interval: 50 });
        // Every asset on the coin stays on the landing sat, in output 0, at the
        // wallet's own address: the coin is used without a pick, and neither
        // the warning nor a notice shows.
        expect(el.querySelector('[data-testid="mint-expert-required"]')).toBeNull();
        expect(el.querySelector('[data-testid="mint-asset-notice"]')).toBeNull();

        const info = el.querySelector('[data-testid="mint-landing-info"]');
        const button = mintButton(el);
        expect(info).not.toBeNull();
        expect(button).not.toBeNull();
        if (!info || !button) return;
        const lines = [...info.querySelectorAll('[data-testid="mint-landing-info-line"]')].map(lineText);
        expect(lines).toEqual([c.line]);
        // The page renders the SDK's sentence as it comes; lineText folds its no-break spaces.
        expect(lines).toEqual(rendered?.component.landingInfo().map((l) => l.text.replace(/\s+/g, ' ')));
        // What the info line tells is never also a line of the funding notice.
        const noticeItems = [...el.querySelectorAll('[data-testid="mint-asset-notice-item"]')].map(lineText);
        expect(noticeItems).not.toContain(c.covered);
        // Information, not a warning: no checkbox, no alert, Mint goes ahead.
        expect(el.querySelector('[data-testid="mint-consents"]')).toBeNull();
        expect(checkboxes(el)).toEqual([]);
        expect(info.closest('[role="alert"], .text-danger')).toBeNull();
        expect(el.querySelector('[data-testid="mint-refusal"]')).toBeNull();
        expect(before(info, button)).toBe(true);
        expect(info.contains(button)).toBe(false);
        expect(button.disabled).toBe(false);
      });
    }

    it('one address, a cat on the first sat and assets that leave the wallet: one box for what leaves, the cat\'s info line beside it, before and after the tick', async () => {
      // Captured: Cat #0 on the coin's first sat, an inscription at offset 1000 and the uncommon sat of block 4, both in the tip output.
      stubCapturedCoin(ONE_ADDRESS.payment, catWithInscriptionAt1000CoinAnswers());
      const el = await renderedCheckout(ONE_ADDRESS, 'off', 1);
      await pickOnlyCoin(el, 'mint-consents');

      expect(lineText(el.querySelector('[data-testid="mint-consent-intro"]') ?? el)).toBe(
        'The coin paying for this inscription carries Inscription 7539e40d…9b1756i0 and the uncommon sat from block 4, '
        + 'which leave your wallet with this transaction. Confirm them below to use this coin.');
      expect([...el.querySelectorAll('[data-testid="mint-consent-statement"]')].map(lineText)).toEqual([
        `I know that Inscription 7539e40d…9b1756i0 goes to an address that is not yours (${environment.haushoppeTipAddress}).`,
        `I know that the uncommon sat from block 4 goes to an address that is not yours (${environment.haushoppeTipAddress}).`,
      ]);
      expect([linksUnderStatement(el, 0), linksUnderStatement(el, 1)]).toEqual([[inscriptionLink('7539e40d654f557031c3b70e0680b764c8a72c8d8c8c3b0d3f83fa855b9b1756i0')], []]);
      const infoLines = () => [...el.querySelectorAll('[data-testid="mint-landing-info-line"]')].map(lineText);
      const catStays = 'The new inscription is inscribed on the sat of Cat #0. Cat #0 is not lost: it stays yours and now also carries the new inscription.';
      expect(infoLines()).toEqual([catStays]);
      // Information, not a part of what is confirmed.
      expect(el.querySelector('[data-testid="mint-consents"] [data-testid="mint-landing-info-line"]')).toBeNull();
      // The coin is picked, so nothing asks for a pick any more, although the list stays open.
      expect(el.querySelector('[data-testid="mint-coin-list"]')).not.toBeNull();
      expect(el.querySelector('[data-testid="mint-expert-list-line"]')).toBeNull();
      expect(mintButton(el)?.disabled).toBe(true);

      await tickOnlyConsent(el);
      await vi.waitFor(() => {
        TestBed.tick();
        if (mintButton(el)?.disabled !== false) throw new Error('Mint still disabled after the box');
      }, { timeout: 10_000, interval: 50 });
      expect(infoLines()).toEqual([catStays]);
    });

    const asksBeforeUnload = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    /** Makes the browser refuse to store the mints, and nothing else. */
    const noRoomForMints = () => {
      const setItem = Storage.prototype.setItem;
      return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
        if (k.startsWith('cube_wallet_history')) throw new DOMException('full', 'QuotaExceededError');
        setItem.call(this, k, v);
      });
    };

    it('the paying address and the coin are shortened, whole in the tooltip, and open on a tap', async () => {
      stubCoin(SEPARATE.payment, builtCoin({}));
      const el = await renderedCheckout(SEPARATE);
      for (const [testId, whole, short] of [
        ['mint-payment-address', SEPARATE.payment, `${SEPARATE.payment.slice(0, 8)}…${SEPARATE.payment.slice(-8)}`],
        ['mint-found-funds-source', outpoint(COIN), 'cccccccc…cccccccc:0'],
      ]) {
        const holder = el.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
        const id = holder.querySelector('button')!;
        expect([holder.title, id.title, lineText(id)]).toEqual([whole, whole, short]);
        id.click();
        TestBed.tick();
        expect(lineText(id)).toBe(whole);
      }
    });

    it('a refused click names the coin shortened, whole in the tooltip and on a tap', async () => {
      stubCoin(SEPARATE.payment, builtCoin({}));
      const el = await renderedCheckout(SEPARATE);
      const page = rendered!.component as unknown as { fundingReconfirm: { set(parts: object): void } };
      page.fundingReconfirm.set({ before: 'The selected funding UTXO ', outpoint: { txid: 'b'.repeat(64), vout: 1 }, after: ' is no longer available.' });
      TestBed.tick();
      const notice = el.querySelector('[data-testid="mint-funding-reconfirm"]')!;
      expect(lineText(notice)).toContain('The selected funding UTXO bbbbbbbb…bbbbbbbb:1 is no longer available. Nothing was sent');
      const id = notice.querySelector<HTMLButtonElement>('[data-role="id"]')!;
      expect(id.title).toBe(`${'b'.repeat(64)}:1`);
      id.click();
      TestBed.tick();
      expect(lineText(notice)).toContain(`UTXO ${'b'.repeat(64)}:1 is no longer`);
    });

    it('a title too long for a cube: both buttons off, each with the sentence above it, and a shorter title brings Mint back', async () => {
      stubCoin(ONE_ADDRESS.payment, builtCoin({}));
      const el = await renderedCheckout(ONE_ADDRESS);
      const sentences = () => ['mint-title-too-long', 'mint-checkout-title-too-long'].map((id) => el.querySelector(`[data-testid="${id}"]`));
      const setTitle = (title: string) => { rendered!.component.mintFormData.update((v) => ({ ...v, title })); };
      const settled = (disabled: boolean) => vi.waitFor(() => { TestBed.tick(); expect(mintButton(el)?.disabled).toBe(disabled); }, { timeout: 10_000, interval: 50 });
      await settled(false);
      expect(sentences()).toEqual([null, null]);

      setTitle('&'.repeat(MAX_CUBE_BYTES / 5));
      await settled(true);
      const [inForm, inCheckout] = sentences();
      expect([inForm!, inCheckout!].map(lineText)).toEqual(Array(2).fill('This title is too long for a cube. Please shorten it.'));
      const cta = el.querySelector<HTMLButtonElement>('[data-testid="mint-cta"]')!;
      expect(before(inForm!, cta)).toBe(true);
      expect(before(inCheckout!, mintButton(el)!)).toBe(true);
      el.querySelector<HTMLButtonElement>('[data-testid="mint-cancel"]')!.click();
      TestBed.tick();
      expect(cta.disabled).toBe(true);
      // One reason, not two: the lines about a suggestion stay away while the title is the reason.
      expect(el.querySelector('[data-testid="suggestion-error"]')).toBeNull();
      expect(lineText(el)).not.toContain('Loading a suggestion');

      setTitle('My cube');
      await vi.waitFor(() => { TestBed.tick(); expect(cta.disabled).toBe(false); }, { timeout: 10_000, interval: 50 });
      expect(sentences()).toEqual([null, null]);
    });

    describe('while a mint runs, nothing on the page pretends to cancel it', () => {
      const closers = (el: HTMLElement) => ['mint-cancel', 'mint-close', 'craft-another-cube', 'mint-btn']
        .map((id) => el.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)?.disabled);
      const shownError = (el: HTMLElement) => { TestBed.tick(); const p = el.querySelector('[data-testid="mint-error-message"]'); return p && lineText(p); };
      const wentOut = (el: HTMLElement) => { TestBed.tick(); const p = el.querySelector('[data-testid="mint-went-out"]'); return p && lineText(p); };
      const kept = (): { status: string; commit: { txid: string }; reveal: { txid: string; hex: string } }[] => JSON.parse(localStorage.getItem('cube_wallet_history_regtest') ?? '[]');
      const mintLocked = (el: HTMLElement) => { TestBed.tick(); return mintButton(el)!.disabled; };
      const startOver = (el: HTMLElement) => { TestBed.tick(); return el.querySelector<HTMLButtonElement>('[data-testid="mint-start-over"]'); };
      const repeatWarning = (el: HTMLElement) => { TestBed.tick(); const p = el.querySelector('[data-testid="mint-repeat-warning"]'); return p && lineText(p); };
      /** Waits until the same cube is priced again and only the reader's word is missing, if anything is. */
      const pricedAgain = async () => {
        const { orch } = rendered!.component as unknown as { orch: InscribeMintOrchestrator };
        await vi.waitFor(() => { TestBed.tick(); const s = orch.getSnapshot(); expect([s.state, s.previewUpToDate, s.content !== null]).toEqual(['ready', true, true]); }, { timeout: 10_000, interval: 50 });
      };
      /** The way out of a failure that keeps Mint off: "Start over", then the tick under the warning where the first payment may be out. */
      const mintFreeAgain = async (el: HTMLElement, mayBeOut = true) => {
        // Beside the failure the tick would do nothing, so it is not there yet.
        expect([mintLocked(el), repeatWarning(el)]).toEqual([true, null]);
        startOver(el)!.click();
        await pricedAgain();
        expect([shownError(el), startOver(el), repeatWarning(el)]).toEqual([null, null, mayBeOut ? REPEAT_INSCRIBE.cube.warning : null]);
        if (mayBeOut) {
          expect(mintLocked(el)).toBe(true);
          el.querySelector<HTMLInputElement>('[data-testid="mint-repeat-input"]')!.click();
        }
        expect(mintLocked(el)).toBe(false);
      };
      const told = (el: HTMLElement) => {
        TestBed.tick();
        const line = el.querySelector('[data-testid="mint-running"]');
        return line && lineText(line);
      };
      const txidOf = (raw: string) => Transaction.fromRaw(hex.decode(raw), {
        allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true,
      }).id;
      /** The txids of the pair the page last had checked: commit, reveal. */
      let sentPair: string[] = [];
      let sentHexes: string[] = [];
      /** What the network says about the payment of that pair; it never knows the reveal. */
      let payment: 'absent' | 'known' | 'no answer' = 'absent';
      /** Payments the network knows whatever it says about that pair. */
      let knownPayments: string[] = [];
      /** Payments the reader's wallet sent in place of the page's, raw by txid. */
      let replacements = new Map<string, string>();
      /** What was sent on its own, and whether the network takes it. */
      let sentAlone: string[] = [];
      let takesReveals = true;
      /** The txids of what it took: it knows them from then on. */
      const taken = new Set<string>();
      /** What the node says about the coin of the payment. */
      let coinAnswer: () => Response = () => json({ spent: false });
      /** The node would take the payment if it were sent now. */
      let takesPayment = false;
      beforeEach(() => {
        payment = 'absent';
        [knownPayments, sentAlone, takesReveals] = [[], [], true];
        taken.clear();
        coinAnswer = () => json({ spent: false });
        replacements = new Map();
        takesPayment = false;
        // The list under the form draws cubes, and jsdom has no viewport to see them in.
        vi.stubGlobal('IntersectionObserver', class { observe(): void { /* never in view */ } disconnect(): void { /* nothing held */ } unobserve(): void { /* nothing held */ } });
      });
      afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });
      /**
       * The SDK's list of open sends asks in a rhythm of its own. Here the reader comes back to the tab each time after a
       * pause, longer than the longest the list waits, so what is due is asked at once.
       */
      const listAsksUntil = async (settled: () => void) => {
        const now = Date.now.bind(Date);
        let pause = 0;
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + pause);
        try {
          await vi.waitFor(() => {
            TestBed.tick();
            try { settled(); } catch (err) {
              pause += ASK_MAX_MS;
              document.dispatchEvent(new Event('visibilitychange'));
              throw err;
            }
          }, { timeout: 10_000, interval: 100 });
        } finally {
          clock.mockRestore();
        }
      };
      const WAITING = 'Waiting for your wallet. To cancel, reject the request in your wallet.';

      /** Clicks Mint and hands back the wallet's side of the open request: the export/paste modal. */
      async function mintAsked(inBrowser = false): Promise<{ el: HTMLElement; unsigned: () => string; sign(psbt: string): void; reject(): void; sends: string[]; open: ReturnType<typeof vi.fn>; requests(): number; failSends(): void; answerSends(answers: (() => Response | Promise<Response>)[]): void }> {
        const identity = inBrowser ? { ...ONE_ADDRESS, type: KnownOrdinalWalletType.unisat } : SEPARATE;
        stubCoin(identity.payment, builtCoin({}));
        // Counted from before the page exists: the SDK's transport keeps the `fetch` it is built with.
        const sends: string[] = [];
        let failSends: () => void = () => undefined;
        let queued: (() => Response | Promise<Response>)[] = [];
        const answers = globalThis.fetch;
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const looked = /\/api\/tx\/([0-9a-f]{64})(\/hex|\/outspend\/\d+)?$/.exec(String(input));
          if (looked?.[2]?.startsWith('/outspend')) return coinAnswer();
          if (looked?.[2]) return new Response(replacements.get(looked[1]) ?? sentHexes[0]);
          if (looked) {
            if (taken.has(looked[1])) return json({ txid: looked[1], status: { confirmed: false } });
            if (knownPayments.includes(looked[1])) return json({ txid: looked[1], status: { confirmed: true, block_height: 1 } });
            if (payment === 'no answer') return new Response('upstream down', { status: 502 });
            return payment === 'known' && looked[1] === sentPair[0]
              ? json({ txid: looked[1], status: { confirmed: true, block_height: 1 } }) : new Response('Transaction not found', { status: 404 });
          }
          if (init?.method !== 'POST') return answers(input, init);
          sends.push(String(input));
          if (String(input).endsWith('/txs/test')) {
            const checked = JSON.parse(String(init.body)) as string[];
            // The history asks about the payment alone.
            if (checked.length === 2) sentHexes = checked;
            // The node would take a payment it does not have yet.
            else if (takesPayment || knownPayments.length > 0) return json([{ allowed: true }]);
            sentPair = sentHexes.map(txidOf);
          }
          const next = queued.shift();
          if (next) return next();
          // Asked for by the history, once it finds the payment.
          if ((payment === 'known' || knownPayments.length > 0) && String(input).endsWith('/api/tx')) {
            sentAlone.push(String(init.body));
            if (takesReveals) taken.add(txidOf(String(init.body)));
            return takesReveals ? new Response(txidOf(String(init.body))) : new Response('min relay fee not met', { status: 400 });
          }
          return new Promise<Response>((_, rej) => { failSends = () => rej(new Error('network down')); });
        }));
        let sign: (psbt: string) => void = () => undefined;
        let reject: () => void = () => undefined;
        // Unisat takes and returns the PSBT as hex.
        let asked = '';
        const signPsbt = vi.fn((psbt: string) => { asked = base64.encode(hex.decode(psbt)); return new Promise<string>((res, rej) => {
          sign = (signed) => res(hex.encode(base64.decode(signed)));
          reject = () => rej(new Error('User rejected the request.'));
        }); });
        if (inBrowser) vi.stubGlobal('unisat', { signPsbt });
        const el = await renderedCheckout(identity);
        const open = TestBed.inject(NgbModal).open as unknown as ReturnType<typeof vi.fn>;
        open.mockImplementation(() => ({
          result: new Promise((res, rej) => { sign = res; reject = () => rej(new Error('dismissed')); }),
          dismiss: vi.fn(),
        }));
        expect(closers(el)).toEqual([false, false, false, false]);
        expect(told(el)).toBeNull();
        mintButton(el)!.click();
        await vi.waitFor(() => { expect(inBrowser ? signPsbt : open).toHaveBeenCalled(); }, { timeout: 10_000, interval: 50 });
        TestBed.tick();
        const component = rendered!.component as unknown as { psbtUnsigned(): { base64: string } };
        return { el, unsigned: () => (inBrowser ? asked : component.psbtUnsigned().base64), sign: (psbt) => sign(psbt), reject: () => reject(), sends, open, requests: () => (inBrowser ? signPsbt : open).mock.calls.length, failSends: () => failSends(), answerSends: (list) => { queued = [...list]; } };
      }

      it('the wallet does not answer: every way out is off and the page says how to cancel; it refuses: all are back, nothing was sent', async () => {
        const { el, reject, sends, open } = await mintAsked();
        expect(told(el)).toBe(WAITING);
        expect(closers(el)).toEqual([true, true, true, true]);

        // The shuffle links close the checkout by a click handler of their own, and a route change takes the page away.
        (rendered!.component as unknown as { craftAnotherCube(): void }).craftAnotherCube();
        TestBed.tick();
        expect(el.querySelector('[data-testid="mint-checkout"]')).not.toBeNull();
        const start = rendered!.component as unknown as StartComponent;
        const scrolled = vi.fn();
        Object.defineProperty(el.querySelector('[data-testid="mint-running"]')!, 'scrollIntoView', { value: scrolled });
        document.body.append(el);
        for (const route of ORDINAL_ROUTES.filter((r) => r.component === StartComponent)) {
          expect(route.canDeactivate?.map((guard) => (guard as (c: StartComponent) => boolean)(start)), route.path).toEqual([false]);
        }
        expect(scrolled).toHaveBeenCalled();

        // The payment was handed out, so Mint is back only once the reader starts over and takes the risk of a second one.
        reject();
        await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
        expect(closers(el)).toEqual([false, false, false, true]);
        await mintFreeAgain(el);
        expect(closers(el)).toEqual([false, false, false, false]);
        expect(start.mayLeave()).toBe(true);
        expect(sends).toEqual([]);
        expect(kept().map((e) => e.status)).toEqual(['exported']);

        // The next click asks the wallet again.
        mintButton(el)!.click();
        await vi.waitFor(() => { expect(open).toHaveBeenCalledTimes(2); }, { timeout: 10_000, interval: 50 });
        expect(told(el)).toBe(WAITING);
        reject();
        await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
        expect(sends).toEqual([]);
        el.querySelector<HTMLButtonElement>('[data-testid="mint-cancel"]')!.click();
        TestBed.tick();
        expect(el.querySelector('[data-testid="mint-checkout"]')).toBeNull();
      });

      it('a wallet that does not know the site any more: the sentence stays without a wallet, the button connects one, and it goes with the next wallet', async () => {
        const identity = { ...ONE_ADDRESS, type: KnownOrdinalWalletType.cat21wallet };
        stubCoin(identity.payment, builtCoin({}));
        // The answer of the CAT-21 wallet's RPC to a site that has to connect first: code 16 (`UNAUTHENTICATED`).
        const request = vi.fn(async (_method: string) => { throw { jsonrpc: '2.0', id: '1', error: { code: 16, message: 'words for developers' } }; });
        vi.stubGlobal('Cat21Provider', { isCat21: true, request });
        const el = await renderedCheckout(identity);
        const cta = () => { TestBed.tick(); return el.querySelector<HTMLButtonElement>('[data-testid="mint-cta"]')!; };
        const wallets = TestBed.inject(WalletService);
        const before = wallets.connectedWallet$.value!;
        expect(cta().disabled).toBe(true);
        mintButton(el)!.click();
        await vi.waitFor(() => { TestBed.tick(); expect(wallets.connectedWallet$.value).toBeNull(); }, { timeout: 10_000, interval: 50 });
        // The page tells the SDK about the lost wallet only after the error, so what stands once everything has settled counts.
        await new Promise((resolve) => { setTimeout(resolve, 50); });
        expect(shownError(el)).toBe('❌ Your wallet is not connected to this site any more. Connect it and try again.');
        expect(el.querySelector('[data-testid="mint-error"]')!.getAttribute('data-failure-code')).toBe('wallet-not-connected');
        expect(el.querySelectorAll('[data-testid="mint-error"]')).toHaveLength(1);
        expect(mintButton(el)).toBeNull();
        expect(request.mock.calls.map(([method]) => method)).toEqual(['signPsbt']);
        // No window opens by itself; the button above the checkout asks for one.
        const asked = vi.fn();
        wallets.walletConnectRequested$.subscribe(asked);
        expect([cta().disabled, lineText(cta())]).toEqual([false, 'Connect a wallet']);
        expect(asked).not.toHaveBeenCalled();
        cta().click();
        expect(asked).toHaveBeenCalledTimes(1);

        wallets.connectedWallet$.next(before);
        await vi.waitFor(() => { expect(shownError(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
        await vi.waitFor(() => { TestBed.tick(); expect(mintButton(el)?.disabled).toBe(false); }, { timeout: 10_000, interval: 50 });
        expect(kept()).toEqual([]);
      });

      it('the wallet signed: the page says it is sending, without the way to cancel, and every way out stays off', async () => {
        const { el, unsigned, sign, sends, failSends } = await mintAsked();
        const tx = Transaction.fromPSBT(base64.decode(unsigned()));
        tx.sign(dummy.dummyPrivateKey);
        sign(base64.encode(tx.toPSBT()));
        await vi.waitFor(() => { expect(sends).toHaveLength(1); }, { timeout: 10_000, interval: 50 });
        expect(told(el)).toBe('Signed. Sending now, please wait.');
        expect(lineText(mintButton(el)!)).toBe('Sending…');
        expect(closers(el)).toEqual([true, true, true, true]);

        expect(asksBeforeUnload()).toBe(true);

        // The check fails: every way out is back, and Mint after "Start over" and the tick.
        failSends();
        await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
        expect(closers(el)).toEqual([false, false, false, true]);
        await mintFreeAgain(el);
        expect(closers(el)).toEqual([false, false, false, false]);
        expect(asksBeforeUnload()).toBe(false);
      });

      describe('the wallet that was asked is gone', () => {
        const leftOpen = (el: HTMLElement) => { TestBed.tick(); return el.querySelector('[data-testid="mint-request-left-open"]'); };
        const stop = (el: HTMLElement) => leftOpen(el)!.querySelector<HTMLButtonElement>('[data-testid="mint-stop-waiting"]')!;
        const signed = (unsigned: string) => {
          const tx = Transaction.fromPSBT(base64.decode(unsigned));
          tx.sign(dummy.dummyPrivateKey);
          return base64.encode(tx.toPSBT());
        };
        /** Lets every answer that is under way arrive. */
        const settled = () => new Promise((resolve) => { setTimeout(resolve, 50); });

        it('the page names the open request and offers "Stop waiting", without a wallet too; Mint stays off for every wallet meanwhile', async () => {
          const { el, open, reject } = await mintAsked();
          expect(leftOpen(el)).toBeNull();
          const wallets = TestBed.inject(WalletService);
          const asked = wallets.connectedWallet$.value!;
          wallets.connectedWallet$.next(null);
          await vi.waitFor(() => { expect(leftOpen(el)).not.toBeNull(); }, { timeout: 10_000, interval: 50 });
          expect(lineText(leftOpen(el)!.querySelector('p')!)).toBe('You disconnected the wallet while it was asked to sign. If it still shows the request, reject it there.');
          expect(lineText(stop(el))).toBe('Stop waiting');
          const page = rendered!.component as unknown as { canMint(): boolean; mint(): Promise<void>; mayLeave(): boolean };
          expect([page.canMint(), page.mayLeave()]).toEqual([false, false]);

          for (const next of [asked, { ...asked, ordinalsAddress: ONE_ADDRESS.payment, paymentAddress: ONE_ADDRESS.payment }]) {
            wallets.connectedWallet$.next(next);
            await settled();
            TestBed.tick();
            expect(page.canMint()).toBe(false);
            expect(mintButton(el)?.disabled ?? true).toBe(true);
            await page.mint();
          }
          expect(open).toHaveBeenCalledTimes(1);
          // The line that tells how to cancel in the wallet makes way for the one about the open request.
          expect([leftOpen(el) !== null, told(el)]).toEqual([true, null]);
          reject();
          await vi.waitFor(() => { expect(leftOpen(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
        });

        it('after "Stop waiting" the page is free, and a signature that still comes sends nothing', async () => {
          const { el, unsigned, sign, sends, answerSends } = await mintAsked();
          answerSends([accepted]);
          const late = signed(unsigned());
          TestBed.inject(WalletService).connectedWallet$.next(null);
          await vi.waitFor(() => { expect(leftOpen(el)).not.toBeNull(); }, { timeout: 10_000, interval: 50 });
          stop(el).click();
          await vi.waitFor(() => { expect(leftOpen(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
          expect((rendered!.component as unknown as StartComponent).mayLeave()).toBe(true);
          sign(late);
          // The check asks the node and sends nothing; it would take the pair, and still nothing follows.
          await vi.waitFor(() => { expect(sends).toHaveLength(1); }, { timeout: 10_000, interval: 50 });
          await settled();
          expect(sends).toEqual([`${environment.mempoolApiUrl}/api/txs/test`]);
          // What was handed out stays kept: the reader may still have sent it.
          expect(kept().map((e) => e.status)).toEqual(['exported']);
        });

        it('the signature of a request given up comes while the next one is open: the page still waits for the wallet', async () => {
          const { el, unsigned, sign, sends, open, answerSends } = await mintAsked();
          let answer: (response: Response) => void = () => undefined;
          answerSends([() => new Promise<Response>((resolve) => { answer = resolve; })]);
          const late = signed(unsigned());
          const { connectedWallet$ } = TestBed.inject(WalletService);
          const asked = connectedWallet$.value;
          connectedWallet$.next(null);
          await vi.waitFor(() => { expect(leftOpen(el)).not.toBeNull(); }, { timeout: 10_000, interval: 50 });
          stop(el).click();
          await vi.waitFor(() => { expect(leftOpen(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
          connectedWallet$.next(asked);
          await pricedAgain();
          expect([mintLocked(el), repeatWarning(el)]).toEqual([true, REPEAT_INSCRIBE.cube.warning]);
          el.querySelector<HTMLInputElement>('[data-testid="mint-repeat-input"]')!.click();
          expect(mintLocked(el)).toBe(false);

          // `sign` stays with the first request.
          let rejectNext: () => void = () => undefined;
          open.mockImplementation(() => ({ result: new Promise((_, rej) => { rejectNext = () => rej(new Error('dismissed')); }), dismiss: vi.fn() }));
          mintButton(el)!.click();
          await vi.waitFor(() => { expect(open).toHaveBeenCalledTimes(2); }, { timeout: 10_000, interval: 50 });
          const waits = () => [told(el), lineText(mintButton(el)!), asksBeforeUnload()];
          expect(waits()).toEqual([WAITING, 'Waiting for your wallet to confirm…', false]);

          // The node checks the late pair; neither the check nor its answer is about the open request.
          sign(late);
          await vi.waitFor(() => { expect(sends).toHaveLength(1); }, { timeout: 10_000, interval: 50 });
          expect(waits()).toEqual([WAITING, 'Waiting for your wallet to confirm…', false]);
          answer(accepted());
          await settled();
          expect(waits()).toEqual([WAITING, 'Waiting for your wallet to confirm…', false]);
          expect(sends).toEqual([`${environment.mempoolApiUrl}/api/txs/test`]);
          rejectNext();
          await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
        });
      });

      it('the watch-only window exports in step 1, warns there not to broadcast in the own wallet, and takes the signed PSBT in step 2', async () => {
        const { el, reject } = await mintAsked();
        const template = (rendered!.component as unknown as { psbtSignTemplate(): TemplateRef<unknown> }).psbtSignTemplate();
        const view = template.createEmbeddedView({});
        view.detectChanges();
        const host = document.createElement('div');
        host.append(...view.rootNodes as Node[]);
        const warning = host.querySelector('[data-testid="watch-only-sign-only"]')!;
        expect(lineText(warning)).toBe('Only sign it in your wallet, do not broadcast it there. This page sends it together with '
          + 'the second transaction, and without that one your inscription is lost.');
        const steps = [...host.querySelectorAll('.psbt-steps > li')];
        expect(steps.map((step) => lineText(step.querySelector('h5')!))).toEqual(['Sign the transaction in your wallet', 'Bring the signed PSBT back']);
        const ids = (step: Element) => [...step.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid'));
        expect(steps.map(ids)).toEqual([
          ['watch-only-download', 'watch-only-copy', 'watch-only-sign-only'],
          ['watch-only-file', 'watch-only-upload', 'watch-only-signed-psbt'],
        ]);
        view.destroy();
        reject();
        await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
      });

      it('copies the unsigned PSBT, and shows it to copy by hand when the browser refuses or has no clipboard', async () => {
        const { unsigned, reject, el } = await mintAsked();
        const page = rendered!.component as unknown as { psbtSignTemplate(): TemplateRef<unknown>; copyUnsignedPsbt(): Promise<void>; psbtCopyFailed(): boolean };
        const view = page.psbtSignTemplate().createEmbeddedView({});
        view.detectChanges();
        const host = document.createElement('div');
        host.append(...view.rootNodes as Node[]);
        const find = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
        const shown = () => { view.detectChanges(); const note = find('watch-only-copy-failed'); return [note && lineText(note), find<HTMLTextAreaElement>('watch-only-unsigned-psbt')?.value]; };
        const byHand = ['Copying did not work. Select the text here and copy it yourself.', unsigned()];
        const own = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
        const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
        try {
          const writeText = vi.fn(async (_text: string) => undefined);
          clipboard({ writeText });
          find('watch-only-copy')!.click();
          await vi.waitFor(() => { expect(writeText).toHaveBeenCalledExactlyOnceWith(unsigned()); }, { timeout: 10_000, interval: 50 });
          expect(shown()).toEqual([null, undefined]);

          clipboard({ writeText: async () => { throw new DOMException('denied', 'NotAllowedError'); } });
          find('watch-only-copy')!.click();
          await vi.waitFor(() => { expect(shown()).toEqual(byHand); }, { timeout: 10_000, interval: 50 });

          clipboard({ writeText });
          find('watch-only-copy')!.click();
          await vi.waitFor(() => { expect(shown()).toEqual([null, undefined]); }, { timeout: 10_000, interval: 50 });

          clipboard(undefined);
          find('watch-only-copy')!.click();
          await vi.waitFor(() => { expect(shown()).toEqual(byHand); }, { timeout: 10_000, interval: 50 });

          // Refused only after the window was closed: the next one opens without the note.
          clipboard({ writeText });
          await page.copyUnsignedPsbt();
          let refuse!: (e: Error) => void;
          clipboard({ writeText: () => new Promise((_, no) => { refuse = no; }) });
          const late = page.copyUnsignedPsbt();
          view.destroy();
          reject();
          await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
          refuse(new Error('denied'));
          await late;
          expect(page.psbtCopyFailed()).toBe(false);
        } finally {
          if (own) Object.defineProperty(navigator, 'clipboard', own);
          else delete (navigator as { clipboard?: unknown }).clipboard;
        }
      });

      it('takes the signed PSBT as a file, binary or text, shows it in the field, and says when it is none or not signed', async () => {
        const { unsigned, reject, el } = await mintAsked();
        const page = rendered!.component as unknown as { psbtSignTemplate(): TemplateRef<unknown> };
        const view = page.psbtSignTemplate().createEmbeddedView({});
        view.detectChanges();
        const host = document.createElement('div');
        host.append(...view.rootNodes as Node[]);
        const find = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`)!;
        const field = () => find<HTMLTextAreaElement>('watch-only-signed-psbt').value;
        const problem = () => { const p = find('watch-only-problem'); return p && lineText(p); };
        const send = () => find<HTMLButtonElement>('watch-only-submit');
        const upload = async (content: string | Uint8Array, shows: () => void, size?: number) => {
          const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : Uint8Array.from(content);
          // jsdom's File has no arrayBuffer(); every browser's has.
          const file = Object.assign(new File([], 'signed.psbt'), { arrayBuffer: async () => bytes.buffer });
          Object.defineProperty(file, 'size', { value: size ?? bytes.length });
          const picker = find<HTMLInputElement>('watch-only-file');
          Object.defineProperty(picker, 'files', { value: [file], configurable: true });
          picker.dispatchEvent(new Event('change'));
          await vi.waitFor(() => { view.detectChanges(); shows(); }, { timeout: 10_000, interval: 50 });
        };
        const tx = Transaction.fromPSBT(base64.decode(unsigned()));
        tx.sign(dummy.dummyPrivateKey);
        const signed = tx.toPSBT();
        const text = base64.encode(signed);

        // The orange button is the next step: the download until a signed PSBT is back.
        const next = () => [...host.querySelectorAll('.btn-primary')].filter((b) => !(b as HTMLButtonElement).disabled).map((b) => b.getAttribute('data-testid'));
        expect(next()).toEqual(['watch-only-download']);
        await upload(signed, () => { expect(field()).toBe(text); });
        expect(next()).toEqual(['watch-only-submit']);
        expect(problem()).toBeNull();
        expect(send().disabled).toBe(false);

        await upload('holiday photo', () => { expect(problem()).toBe('This file is not a PSBT. Choose the file your wallet saved after signing.'); });
        expect(field()).toBe(text);
        expect(send().disabled).toBe(true);

        await upload(`${hex.encode(signed)}\n`, () => { expect(field()).toBe(hex.encode(signed)); });
        expect(problem()).toBeNull();
        await upload(text.replace(/(.{64})/g, '$1\r\n'), () => { expect(field()).toBe(text); });
        expect(problem()).toBeNull();

        await upload(base64.decode(unsigned()), () => { expect(field()).toBe(unsigned()); });
        expect(problem()).toBe('This PSBT is not signed yet. Sign it in your wallet, then upload or paste the signed one.');
        expect(send().disabled).toBe(true);

        // Signed for an earlier try: a good PSBT, but not the payment this mint waits for.
        const earlier = Transaction.fromPSBT(base64.decode(unsigned()));
        earlier.updateOutput(0, { amount: earlier.getOutput(0).amount! - 1n });
        earlier.sign(dummy.dummyPrivateKey);
        await upload(earlier.toPSBT(), () => { expect(field()).toBe(base64.encode(earlier.toPSBT())); });
        expect(problem()).toBe('This is a different transaction than the one you exported. Upload or paste the one you just signed.');
        expect(send().disabled).toBe(true);

        // More than a signed payment can be: refused by its size, the content is not read.
        await upload(signed, () => { expect(problem()).toBe('This file is not a PSBT. Choose the file your wallet saved after signing.'); }, 4_000_001);
        expect(field()).toBe(base64.encode(earlier.toPSBT()));
        await upload(signed, () => { expect(field()).toBe(text); }, 4_000_000);
        expect(send().disabled).toBe(false);

        const area = find<HTMLTextAreaElement>('watch-only-signed-psbt');
        area.value = 'cHNidP';
        area.dispatchEvent(new Event('input'));
        view.detectChanges();
        expect(problem()).toBe('This is not a PSBT. Paste the signed PSBT as base64 or hex, or upload the file.');
        expect(send().disabled).toBe(true);

        // Cut off while copying to the card: it starts like a PSBT and is none.
        await upload(signed.slice(0, 60), () => { expect(problem()).toBe('This file is not a PSBT. Choose the file your wallet saved after signing.'); });

        const picker = find<HTMLInputElement>('watch-only-file');
        const opened = vi.spyOn(picker, 'click').mockImplementation(() => undefined);
        find('watch-only-upload').click();
        expect(opened).toHaveBeenCalledTimes(1);

        // Pasted with the line breaks a text file or a mail puts in, it is as good, and goes out without them.
        area.value = text.replace(/(.{64})/g, '$1\n');
        area.dispatchEvent(new Event('input'));
        view.detectChanges();
        expect(problem()).toBeNull();
        const close = vi.fn();
        (rendered!.component as unknown as { psbtModalRef: { close(psbt: string): void } }).psbtModalRef.close = close;
        find('watch-only-submit').click();
        expect(close).toHaveBeenCalledExactlyOnceWith(text);
        view.destroy();
        reject();
        await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
      });

      let againAnswers: (answers: (() => Response)[]) => void = () => undefined;
      /** One more mint on the page of `failedMint`: clicks, signs and waits until it has failed too. */
      let signAgain: (el: HTMLElement) => Promise<void> = async () => undefined;
      /** Signs a mint whose sends the node answers one after the other, and waits until it has failed. */
      const failedMint = async (answers: (() => Response)[], inBrowser = false) => {
        const { el, unsigned, sign, sends, requests, answerSends } = await mintAsked(inBrowser);
        answerSends(answers);
        againAnswers = answerSends;
        signAgain = async () => {
          const asked = requests();
          mintButton(el)!.click();
          await vi.waitFor(() => { expect(requests()).toBe(asked + 1); }, { timeout: 10_000, interval: 50 });
          const again = Transaction.fromPSBT(base64.decode(unsigned()));
          again.sign(dummy.dummyPrivateKey);
          sign(base64.encode(again.toPSBT()));
          await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
        };
        const tx = Transaction.fromPSBT(base64.decode(unsigned()));
        tx.sign(dummy.dummyPrivateKey);
        sign(base64.encode(tx.toPSBT()));
        await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
        const mints = rendered!.component as unknown as { mintFailureCode(): string | null };
        return { code: mints.mintFailureCode(), sends: sends.map((u) => u.replace(/^.*\/api/, '')), el };
      };
      const accepted = () => json([{ allowed: true }, { allowed: true }]);
      const refused = (reason: string) => () => json([{ allowed: false, 'reject-reason': reason }, { allowed: false, 'reject-reason': 'missing-inputs' }]);
      const down = () => new Response('upstream down', { status: 502 });

      const IF_SENT_YOURSELF = 'If you sent the first transaction from your wallet, keep this page open or come back in this browser';

      describe('the reader raises the fee of the payment in the wallet while the page is open', () => {
        /** The same payment with 2,000 sats more for the miner, taken from the change: the network has it now and knows the first one no more. */
        const raiseFee = () => {
          const first = Transaction.fromRaw(hex.decode(sentHexes[0]));
          const raised = new Transaction();
          raised.addInput({ txid: COIN.txid, index: COIN.vout, witnessUtxo: { script: p2wpkh(dummy.dummyPublicKey).script, amount: BigInt(COIN.value) } });
          for (let i = 0; i < first.outputsLength; i++) {
            const { script, amount } = first.getOutput(i);
            if (!script || amount === undefined) throw new Error('an output without a script or an amount');
            raised.addOutput({ script, amount: i === first.outputsLength - 1 ? amount - 2_000n : amount });
          }
          raised.sign(dummy.dummyPrivateKey);
          raised.finalize();
          replacements.set(raised.id, raised.hex);
          [payment, knownPayments] = ['absent', [raised.id]];
          coinAnswer = () => json({ ...OUTSPEND_ANSWERS.mempool, txid: raised.id });
          return raised.id;
        };
        /** Waits until the SDK has looked, for the first time after 15 seconds, and made the second transaction again. */
        const remade = async (state: 'sent' | 'unclear' = 'sent') => {
          await vi.waitFor(() => { expect(TestBed.inject(OpenSendsService).sends.list.map((e) => [e.state, e.replacedTxids.length])).toEqual([[state, 1]]); }, { timeout: 30_000, interval: 100 });
          TestBed.tick();
        };
        const recorded = () => { TestBed.tick(); return TestBed.inject(PastMintsService).pastMints().map((m) => [m.commitTxId, m.revealTxId, m.inscriptionIds]); };
        const inStorage = () => (JSON.parse(localStorage.getItem('cube_past') ?? '[]') as { commitTxId: string; revealTxId: string }[]).map((m) => [m.commitTxId, m.revealTxId]);
        const sides = Array(6).fill(VALID_SIDE);
        /** The hint about the fee in the success panel and in the entries of the open sends. */
        const feeHints = (el: HTMLElement) => {
          TestBed.tick();
          return ['mint-fee-warning', 'open-send-fee-warning'].map((id) => [...el.querySelectorAll(`[data-testid="${id}"]`)].map(lineText));
        };

        it('after a success: the panel, its link and the local list are about the new pair, and the page says what happened', async () => {
          const { el, unsigned, sign, answerSends } = await mintAsked();
          answerSends([accepted, () => json({ package_msg: 'success', 'tx-results': {} })]);
          const tx = Transaction.fromPSBT(base64.decode(unsigned()));
          tx.sign(dummy.dummyPrivateKey);
          sign(base64.encode(tx.toPSBT()));
          const panel = () => {
            TestBed.tick();
            const link = el.querySelector<HTMLAnchorElement>('[data-testid="mint-success"] a[href*="/tx/"]');
            return link && [el.querySelector('[data-testid="mint-commit-txid"]')?.textContent, link.href, link.querySelector('code')?.title];
          };
          const panelOf = (commit: string, reveal: string) => [commit, `https://ordpool.space/tx/${reveal}`, reveal];
          await vi.waitFor(() => { expect(panel()).toEqual(panelOf(sentPair[0], sentPair[1])); }, { timeout: 10_000, interval: 50 });
          expect(recorded()).toEqual([[...sentPair, sides]]);
          expect(feeHints(el)).toEqual([[KEEP_FIRST_FEE], []]);

          const first = [...sentPair];
          const paid = raiseFee();
          await remade();
          const reveal = txidOf(sentAlone[0]);
          expect(first).not.toContain(reveal);
          expect(panel()).toEqual(panelOf(paid, reveal));
          expect([recorded(), inStorage()]).toEqual([[[paid, reveal, sides]], [[paid, reveal]]]);
          expect(lineText(el.querySelector('[data-testid="open-send-sentence"]')!)).toBe(OPEN_INSCRIBE_REMADE);
          expect(feeHints(el)).toEqual([[FEE_RAISED_KEEP_PAGE], [FEE_RAISED_KEEP_PAGE]]);
        }, 60_000);

        it('after a failure: the page says that it went out, also once the reader has closed the entry, and the six sides are taken', async () => {
          const { el } = await failedMint([down]);
          expect([wentOut(el), recorded()]).toEqual([null, []]);
          expect(feeHints(el)).toEqual([[], [KEEP_FIRST_FEE]]);
          const paid = raiseFee();
          await remade();
          expect(feeHints(el)).toEqual([[], [FEE_RAISED_KEEP_PAGE]]);
          expect([wentOut(el), shownError(el), startOver(el)]).toEqual([OPEN_INSCRIBE_REMADE, null, null]);

          el.querySelector<HTMLButtonElement>('[data-testid="open-send-close"]')!.click();
          await TestBed.inject(MintHistoryService).refresh();
          await vi.waitFor(() => { expect(wentOut(el)).toBe('Your inscription was sent. Waiting for it to be confirmed in a block.'); }, { timeout: 10_000, interval: 50 });
          expect(el.querySelector('[data-testid="open-send"]')).toBeNull();
          expect(recorded()).toEqual([[paid, txidOf(sentAlone[0]), sides]]);
        }, 60_000);

        it('the browser cannot keep the new second transaction: clearing the row of the replaced payment away leaves that only copy', async () => {
          vi.spyOn(console, 'error').mockImplementation(() => undefined);
          const { el } = await failedMint([down]);
          noRoomForMints();
          takesReveals = false;
          const [first] = sentPair;
          const paid = raiseFee();
          await remade('unclear');
          const onlyCopies = () => { TestBed.tick(); return [el.querySelectorAll('[data-testid="mint-second-transaction-copy"]').length, asksBeforeUnload()]; };
          expect(onlyCopies()).toEqual([1, true]);

          vi.mocked(Storage.prototype.setItem).mockRestore();
          await TestBed.inject(MintHistoryService).remove(first);
          expect(kept()).toEqual([]);
          expect(onlyCopies()).toEqual([1, true]);

          // The payment that counts now is given up: its entry goes.
          await TestBed.inject(MintHistoryService).remove(paid);
          expect(onlyCopies()).toEqual([0, false]);
        }, 60_000);
      });

      it('"Mint another cube" right after a sent mint: its coin is not offered again, even while the coin list still names it', async () => {
        const { el, unsigned, sign, answerSends } = await mintAsked();
        answerSends([accepted, () => json({ package_msg: 'success', 'tx-results': {} })]);
        const tx = Transaction.fromPSBT(base64.decode(unsigned()));
        tx.sign(dummy.dummyPrivateKey);
        expect(hex.encode(tx.getInput(0).txid!)).toBe(COIN.txid);
        sign(base64.encode(tx.toPSBT()));
        await vi.waitFor(() => { TestBed.tick(); expect(el.querySelector('[data-testid="mint-another"]')).not.toBeNull(); }, { timeout: 10_000, interval: 50 });

        // The success panel shows it, so the list of open sends does not.
        expect([lineText(el.querySelector('[data-testid="mint-fee-warning"]')!), el.querySelector('[data-testid="open-send"]')]).toEqual([KEEP_FIRST_FEE, null]);
        el.querySelector<HTMLButtonElement>('[data-testid="mint-another"]')!.click();
        const component = rendered!.component;
        component.mintFormData.update((v) => ({ ...v, ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`inscriptionId${n}`, VALID_SIDE])), feeRate: 20 }));
        TestBed.tick();
        component.startCheckout();
        await vi.waitFor(() => { TestBed.tick(); expect([component.fundingScanning(), component.priceChecking()]).toEqual([false, false]); }, { timeout: 10_000, interval: 50 });
        expect(component.effectiveFundingUtxo()).toBeNull();
        expect(el.querySelector(`[data-outpoint="${outpoint(COIN)}"]`)).toBeNull();
        expect(mintButton(el)!.disabled).toBe(true);
        // The sentence asks to wait, so nothing beside it helps to send more bitcoin.
        expect(lineText(el.querySelector('[data-testid="mint-insufficient-funds"]') ?? el)).toBe('A transaction you sent from this page is not confirmed yet, and your other coins do not cover this one. Wait for the next block, then try again.');
      });

      it('the browser has no room for the second transaction: nothing is handed out to sign, and Mint takes another click', async () => {
        stubCoin(SEPARATE.payment, builtCoin({}));
        const el = await renderedCheckout(SEPARATE);
        const open = TestBed.inject(NgbModal).open as unknown as ReturnType<typeof vi.fn>;
        const full = noRoomForMints();
        mintButton(el)!.click();
        await vi.waitFor(() => { expect(shownError(el)).toBe('❌ Your browser has no room left to keep the second transaction, '
          + 'so there is nothing to sign yet. If you inscribed a lot in the last hour, wait until that has six confirmations, then try again. '
          + 'Do not clear the data of this site: it may hold transactions you still need.'); }, { timeout: 10_000, interval: 50 });
        expect(open).not.toHaveBeenCalled();
        expect([mintLocked(el), asksBeforeUnload()]).toEqual([false, false]);
        expect([startOver(el), repeatWarning(el)]).toEqual([null, null]);

        // Once there is room, that click hands the payment out.
        full.mockRestore();
        mintButton(el)!.click();
        await vi.waitFor(() => { expect(open).toHaveBeenCalledTimes(1); }, { timeout: 10_000, interval: 50 });
      });

      describe('the success panel promises that the cube arrives only once it is in a block', () => {
        const SENT = "It's signed and sent to Bitcoin. As soon as a miner includes it, your cube shows up in Your past mints below and in the Minted cubes grid. "
          + "That's usually quick; if you chose a low fee it can take a while, but there is no need to mint again.";
        const ARRIVES = "It's signed and sent to Bitcoin, so there's nothing more to do. As soon as a miner includes it, your cube shows up in Your past mints below and in the Minted cubes grid. "
          + "That's usually quick; if you chose a low fee it can take a while, but it will arrive, so no need to mint again.";
        /** A mint that went out: what the panel says, and its hint about the fee. */
        const mintSent = async () => {
          const { el, unsigned, sign, answerSends } = await mintAsked();
          answerSends([accepted, () => json({ package_msg: 'success', 'tx-results': {} })]);
          const tx = Transaction.fromPSBT(base64.decode(unsigned()));
          tx.sign(dummy.dummyPrivateKey);
          sign(base64.encode(tx.toPSBT()));
          const says = () => { TestBed.tick(); return ['mint-success-text', 'mint-fee-warning'].map((id) => { const p = el.querySelector(`[data-testid="${id}"]`); return p && lineText(p); }); };
          await vi.waitFor(() => { expect(says()).toEqual([SENT, KEEP_FIRST_FEE]); }, { timeout: 10_000, interval: 50 });
          return says;
        };
        const settled = () => new Promise((resolve) => { setTimeout(resolve, 50); });
        /** The clock of the page jumps ahead, and the SDK asks the node at once, as it does when a tab comes back into view. */
        const askedLater = async (ms: number, seen: () => void) => {
          vi.setSystemTime(Date.now() + ms);
          document.dispatchEvent(new Event('visibilitychange'));
          await vi.waitFor(seen, { timeout: 10_000, interval: 50 });
        };
        beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }); });
        afterEach(() => { vi.useRealTimers(); });

        it('both transactions are in a block: it does, and the hint about the fee is gone', async () => {
          const says = await mintSent();
          knownPayments = [...sentPair];
          TestBed.inject(HttpTestingController).match(`${environment.mempoolApiUrl}/api/tx/${sentPair[1]}`)
            .forEach((request) => { request.flush({ txid: sentPair[1], status: { confirmed: true, block_height: 1 } }); });
          // The SDK has not asked yet, so its hint stands, and nothing beside it says the opposite.
          expect(says()).toEqual([SENT, KEEP_FIRST_FEE]);
          await askedLater(20_000, () => { expect(says()[1]).toBeNull(); });
          expect(says()).toEqual([ARRIVES, null]);
        });

        it('another payment takes the coin: the hint about the fee is gone, and still nothing is promised', async () => {
          const says = await mintSent();
          const other = new Transaction();
          other.addInput({ txid: COIN.txid, index: COIN.vout, witnessUtxo: { script: p2wpkh(dummy.dummyPublicKey).script, amount: BigInt(COIN.value) } });
          other.addOutput({ script: p2wpkh(dummy.dummyPublicKey).script, amount: BigInt(COIN.value) - 5_000n });
          other.sign(dummy.dummyPrivateKey);
          other.finalize();
          replacements.set(other.id, other.hex);
          coinAnswer = () => json({ ...OUTSPEND_ANSWERS.mempool, txid: other.id });
          const asked = vi.mocked(fetch).mock.calls.length;
          await askedLater(20_000, () => { expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(asked); });
          // A transaction that went out counts as sent until the node has not known it for a minute.
          await settled();
          await askedLater(70_000, () => { expect(says()[1]).toBeNull(); });
          expect(says()).toEqual([SENT, null]);
        });
      });

      it('the success panel finds the cube at the node: the list of past mints asks at once, not half a minute later', async () => {
        const { el } = await failedMint([refused('min relay fee not met')], true);
        await mintFreeAgain(el, false);
        againAnswers([() => json([{ allowed: true }, { allowed: true }]), () => json({ package_msg: 'success', 'tx-results': {} })]);
        await signAgain(el);
        TestBed.tick();
        expect(el.querySelector('[data-testid="mint-success"]')).not.toBeNull();
        const finding = () => { TestBed.tick(); return TestBed.inject(MintHistoryService).checked()[sentPair[0]]?.finding; };
        expect(finding()).toBeUndefined();
        knownPayments = [...sentPair];
        // The panel's own question, answered as the node answers for a transaction in its mempool.
        TestBed.inject(HttpTestingController).match((r) => r.url.endsWith(`/api/tx/${sentPair[1]}`))
          .forEach((r) => r.flush({ txid: sentPair[1], status: { confirmed: false } }));
        await vi.waitFor(() => { expect(finding()).toBe('confirmed'); }, { timeout: 10_000, interval: 50 });
      });

      it('the check does not answer and the node does not know the payment: Mint is back after "Start over" and the tick, and the export stays kept', async () => {
        const { code, sends, el } = await failedMint([down]);
        expect([code, sends]).toEqual(['package-check-unavailable', ['/txs/test']]);
        expect(shownError(el)).toContain(IF_SENT_YOURSELF);
        await mintFreeAgain(el);
        expect(kept().map((e) => [e.status, e.reveal.txid])).toEqual([['exported', sentPair[1]]]);
      });

      it('neither the check nor the lookup answers: Mint stays off, also once the node does not know the payment, until the reader starts over', async () => {
        payment = 'no answer';
        const { el } = await failedMint([down]);
        const history = TestBed.inject(MintHistoryService);
        await vi.waitFor(() => { expect(history.checked()[sentPair[0]]?.finding).toBe('unavailable'); }, { timeout: 10_000, interval: 50 });
        expect(mintLocked(el)).toBe(true);
        payment = 'absent';
        await history.refresh();
        await vi.waitFor(() => { expect(history.checked()[sentPair[0]]?.finding).toBe('exported'); }, { timeout: 10_000, interval: 50 });
        await mintFreeAgain(el);
      });

      it('the network finds the payment after it did not know it: its reveal goes out, the page says so, and offers the next cube in place of "Start over"', async () => {
        const { el } = await failedMint([down]);
        expect(startOver(el)).not.toBeNull();
        payment = 'known';
        await TestBed.inject(MintHistoryService).refresh();
        await vi.waitFor(() => { expect(wentOut(el)).toBe('Your inscription was sent. Waiting for it to be confirmed in a block.'); }, { timeout: 10_000, interval: 50 });
        expect([shownError(el), mintLocked(el), startOver(el)]).toEqual([null, true, null]);
        expect(el.querySelector('[data-testid="mint-another"]')).not.toBeNull();
        expect(kept().map((e) => e.status)).toEqual(['pending']);
        // Its six sides are taken, like those of a mint that went through at once.
        expect(TestBed.inject(PastMintsService).pastMints().map((m) => [m.commitTxId, m.revealTxId, m.inscriptionIds]))
          .toEqual([[...sentPair, Array(6).fill(VALID_SIDE)]]);
      });

      /** The local list as each of two wallets sees it, by the cube's transaction. */
      const listedFor = (addresses: string[]) => addresses.map((ordinalsAddress) => {
        const wallets = TestBed.inject(WalletService);
        wallets.connectedWallet$.next({ ...wallets.connectedWallet$.value!, ordinalsAddress, paymentAddress: ordinalsAddress });
        TestBed.tick();
        return TestBed.inject(PastMintsService).myCubes().map((c) => c.revealTxId);
      });
      const OTHER_WALLET = ONE_ADDRESS.ordinals.replace(/.$/, 'x');

      it('another wallet is connected when the payment shows: the cube is listed for the wallet that began the mint', async () => {
        await failedMint([down]);
        listedFor([OTHER_WALLET]);
        payment = 'known';
        await TestBed.inject(MintHistoryService).refresh();
        await vi.waitFor(() => { TestBed.tick(); expect(TestBed.inject(PastMintsService).pastMints()).toHaveLength(1); }, { timeout: 10_000, interval: 50 });
        expect(listedFor([OTHER_WALLET, SEPARATE.ordinals])).toEqual([[], [sentPair[1]]]);
      });

      it('another wallet is connected while the signed mint is being sent: the cube is listed for the wallet that signed', async () => {
        const { unsigned, sign, sends, answerSends } = await mintAsked();
        let sent: (r: Response) => void = () => undefined;
        answerSends([accepted, () => new Promise((res) => { sent = res; })]);
        const tx = Transaction.fromPSBT(base64.decode(unsigned()));
        tx.sign(dummy.dummyPrivateKey);
        sign(base64.encode(tx.toPSBT()));
        await vi.waitFor(() => { expect(sends).toHaveLength(2); }, { timeout: 10_000, interval: 50 });
        listedFor([OTHER_WALLET]);
        sent(json({ package_msg: 'success', 'tx-results': {} }));
        await vi.waitFor(() => { expect(TestBed.inject(PastMintsService).pastMints()).toHaveLength(1); }, { timeout: 10_000, interval: 50 });
        expect(listedFor([OTHER_WALLET, SEPARATE.ordinals])).toEqual([[], [sentPair[1]]]);
      });

      it('a wallet in the browser signed, the node calls the coin spent and does not know the payment: Mint stays off', async () => {
        const { code, el } = await failedMint(Array(3).fill(refused('missing-inputs')), true);
        expect(code).toBe('commit-outcome-unknown');
        const history = TestBed.inject(MintHistoryService);
        await vi.waitFor(() => { expect(history.checked()[sentPair[0]]?.finding).toBe('unavailable'); }, { timeout: 10_000, interval: 50 });
        await history.refresh();
        expect(mintLocked(el)).toBe(true);
        expect(kept().map((e) => [e.status, e.commit.txid])).toEqual([['pending', sentPair[0]]]);
      });

      it('a payment the node calls spent, and no answer whether it has it: Mint stays off, and the page does not claim that nothing was sent', async () => {
        payment = 'no answer';
        const { code, el } = await failedMint([refused('missing-inputs')]);
        expect(code).toBe('commit-outcome-unknown');
        expect(shownError(el)).toContain('The coin that pays for this is already spent.');
        expect(el.querySelector('[data-testid="mint-second-transaction"]')).toBeNull();
        expect([mintLocked(el), asksBeforeUnload()]).toEqual([true, false]);
        expect(kept()).toHaveLength(1);
      });

      it('the pair cannot be kept (details.kept === false): the page hands the second transaction out to copy, by hand if the clipboard refuses', async () => {
        payment = 'no answer';
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { code, el } = await failedMint([() => { noRoomForMints(); return refused('missing-inputs')(); }]);
        expect(code).toBe('commit-outcome-unknown');
        expect(shownError(el)).toContain('do not close this page before you have copied the second one');
        const own = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
        const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
        const button = () => el.querySelector<HTMLButtonElement>('[data-testid="mint-second-transaction-copy"]')!;
        const byHand = () => { TestBed.tick(); return el.querySelector<HTMLTextAreaElement>('[data-testid="mint-second-transaction-text"]')?.value; };
        try {
          const writeText = vi.fn(async (_text: string) => undefined);
          clipboard({ writeText });
          expect(lineText(button())).toBe('Copy the second transaction');
          button().click();
          await vi.waitFor(() => { TestBed.tick(); expect(lineText(button())).toBe('Copied'); }, { timeout: 10_000, interval: 50 });
          expect(writeText).toHaveBeenCalledExactlyOnceWith(sentHexes[1]);
          expect(byHand()).toBeUndefined();
          clipboard(undefined);
          button().click();
          await vi.waitFor(() => { expect(byHand()).toBe(sentHexes[1]); }, { timeout: 10_000, interval: 50 });
        } finally {
          if (own) Object.defineProperty(navigator, 'clipboard', own);
          else delete (navigator as { clipboard?: unknown }).clipboard;
        }
      });

      it('the same cube is always the same content, whatever the wallet, the account and the time', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
          const given = vi.spyOn(InscribeMintOrchestrator.prototype, 'setContent');
          vi.stubGlobal('unisat', { signPsbt: vi.fn() });
          const cubeOf = async (identity: { ordinals: string; payment: string; type?: KnownOrdinalWalletType }, at: string) => {
            vi.setSystemTime(new Date(at));
            stubCoin(identity.payment, builtCoin({}));
            await renderedCheckout(identity);
            return given.mock.calls.at(-1)![0]!;
          };
          const first = await cubeOf(SEPARATE, '2026-01-02T03:04:05Z');
          const calls = given.mock.calls.length;
          TestBed.resetTestingModule();
          const second = await cubeOf({ ordinals: ONE_ADDRESS.payment, payment: ONE_ADDRESS.payment, type: KnownOrdinalWalletType.unisat }, '2027-08-09T10:11:12Z');
          expect(given.mock.calls.length).toBeGreaterThan(calls);
          const source = first.source as { body: Uint8Array };
          expect(new TextDecoder().decode(source.body)).toContain(Array(6).fill(VALID_SIDE).join('|'));
          expect(second).toEqual(first);
        } finally {
          vi.useRealTimers();
        }
      });

      describe('the wallet leaves after a mint whose payment may be out', () => {
        const copies = (el: HTMLElement) => { TestBed.tick(); return [...el.querySelectorAll<HTMLButtonElement>('[data-testid="mint-second-transaction-copy"]')]; };
        const byHand = (el: HTMLElement) => { TestBed.tick(); return [...el.querySelectorAll<HTMLTextAreaElement>('[data-testid="mint-second-transaction-text"]')].map((t) => t.value); };
        const settled = () => new Promise((resolve) => { setTimeout(resolve, 50); });
        const switchTo = async (wallet: WalletService['connectedWallet$']['value']) => {
          TestBed.inject(WalletService).connectedWallet$.next(wallet);
          TestBed.tick();
          await settled();
          TestBed.tick();
        };
        const own = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
        const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
        afterEach(() => {
          if (own) Object.defineProperty(navigator, 'clipboard', own);
          else delete (navigator as { clipboard?: unknown }).clipboard;
        });
        /** A mint with an unknown outcome whose pair the browser could not keep: only this page has it. */
        const onlyHere = async () => {
          payment = 'no answer';
          vi.spyOn(console, 'error').mockImplementation(() => undefined);
          const { code, el } = await failedMint([() => { localStorage.clear(); noRoomForMints(); return refused('missing-inputs')(); }]);
          expect(code).toBe('commit-outcome-unknown');
          await vi.waitFor(() => { expect(asksBeforeUnload()).toBe(true); }, { timeout: 10_000, interval: 50 });
          return { el, before: TestBed.inject(WalletService).connectedWallet$.value!, reveal: sentHexes[1] };
        };

        it('without a wallet the second transaction can still be copied, once, and by hand if the clipboard refuses', async () => {
          const { el, reveal } = await onlyHere();
          const sentence = shownError(el);
          expect(sentence).toContain('do not close this page before you have copied the second one');
          await switchTo(null);
          expect(mintButton(el)).toBeNull();
          expect([shownError(el), copies(el).length, asksBeforeUnload()]).toEqual([sentence, 1, true]);
          const writeText = vi.fn(async (_text: string) => undefined);
          clipboard({ writeText });
          copies(el)[0].click();
          await vi.waitFor(() => { expect(copies(el).map((b) => lineText(b))).toEqual(['Copied']); }, { timeout: 10_000, interval: 50 });
          expect(writeText).toHaveBeenCalledExactlyOnceWith(reveal);
          expect(byHand(el)).toEqual([]);
          clipboard(undefined);
          copies(el)[0].click();
          await vi.waitFor(() => { expect(byHand(el)).toEqual([reveal]); }, { timeout: 10_000, interval: 50 });
        });

        /** The wallet that comes back finds the cube priced and Mint off until the tick. */
        const tickRepeat = async (el: HTMLElement) => {
          await pricedAgain();
          expect([repeatWarning(el), mintLocked(el)]).toEqual([REPEAT_INSCRIBE.cube.warning, true]);
          el.querySelector<HTMLInputElement>('[data-testid="mint-repeat-input"]')!.click();
          expect(mintLocked(el)).toBe(false);
        };

        const checkout = (el: HTMLElement) => { TestBed.tick(); return el.querySelector('[data-testid="mint-checkout"]'); };
        const signed = (unsigned: string) => {
          const tx = Transaction.fromPSBT(base64.decode(unsigned));
          tx.sign(dummy.dummyPrivateKey);
          return base64.encode(tx.toPSBT());
        };

        it('nothing was sent: without a wallet the open checkout is hidden, and it is back with the next wallet', async () => {
          stubCoin(SEPARATE.payment, builtCoin({}));
          const el = await renderedCheckout(SEPARATE);
          const first = TestBed.inject(WalletService).connectedWallet$.value!;
          expect([checkout(el) !== null, el.querySelector('[data-testid="mint-cost-estimate"]')]).toEqual([true, null]);
          await switchTo(null);
          expect(checkout(el)).toBeNull();
          expect(lineText(el.querySelector('[data-testid="mint-cta"]')!)).toBe('Connect a wallet');
          expect(el.querySelector('[data-testid="mint-cost-estimate"]')).not.toBeNull();
          await switchTo(first);
          expect(checkout(el)).not.toBeNull();
          await vi.waitFor(() => { expect(mintLocked(el)).toBe(false); }, { timeout: 10_000, interval: 50 });
        });

        it('the signed pair is on its way: the page still says so without a wallet, and then what became of it', async () => {
          payment = 'no answer';
          vi.spyOn(console, 'error').mockImplementation(() => undefined);
          const { el, unsigned, sign, sends, answerSends } = await mintAsked();
          let answer: (response: Response) => void = () => undefined;
          answerSends([accepted, () => new Promise<Response>((resolve) => { answer = resolve; }), down, down, down, down]);
          sign(signed(unsigned()));
          await vi.waitFor(() => { expect(sends.map((u) => u.replace(/^.*\/api/, ''))).toEqual(['/txs/test', '/txs/package']); }, { timeout: 10_000, interval: 50 });
          await switchTo(null);
          expect(mintButton(el)).toBeNull();
          expect([checkout(el) !== null, told(el), el.querySelectorAll('[data-testid="mint-running"]').length]).toEqual([true, 'Signed. Sending now, please wait.', 1]);
          // Nothing offers to give up what is already out.
          expect(el.querySelector('[data-testid="mint-stop-waiting"]')).toBeNull();
          answer(down());
          await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
          expect(checkout(el)).not.toBeNull();
          expect(shownError(el)).toBe('❌ Your payment may already be on its way, but the inscription transaction was not accepted. '
            + 'Nothing is lost while the signed transaction is kept: keep this page open and send it again.');
          expect(kept().map((e) => [e.commit.txid, e.reveal.txid])).toEqual([sentPair]);
        });

        it('a second transaction of an earlier click stays without a wallet, named by its payment', async () => {
          const { el, before: first } = await onlyHere();
          const [paid] = sentPair;
          await switchTo(null);
          await switchTo(first);
          await tickRepeat(el);
          mintButton(el)!.click();
          await vi.waitFor(() => { expect(shownError(el)).toContain('Your browser has no room left to keep the second transaction'); }, { timeout: 10_000, interval: 50 });
          await switchTo(null);
          expect([checkout(el) !== null, copies(el).length, [...el.querySelectorAll('[data-testid="open-send-payment"] a')].map((b) => b.getAttribute('title'))]).toEqual([false, 1, [paid]]);
        });

        it('the sentence that the inscription was sent stands without a wallet too', async () => {
          const { el } = await failedMint([down]);
          payment = 'known';
          await TestBed.inject(MintHistoryService).refresh();
          const SENT = 'Your inscription was sent. Waiting for it to be confirmed in a block.';
          await vi.waitFor(() => { expect(wentOut(el)).toBe(SENT); }, { timeout: 10_000, interval: 50 });
          await switchTo(null);
          expect(mintButton(el)).toBeNull();
          expect([wentOut(el), el.querySelectorAll('[data-testid="mint-went-out"]').length, shownError(el)]).toEqual([SENT, 1, null]);
        });

        /** Per entry with a copy button what asks the reader to use it: the SDK's sentence, or this page's hint where that says nothing of it. */
        const asked = (el: HTMLElement) => {
          TestBed.tick();
          return [...el.querySelectorAll('[data-testid="open-send"]')].filter((e) => e.querySelector('[data-testid="mint-second-transaction-copy"]')).map((e) => {
            const p = e.querySelector('[data-testid="mint-second-transaction-hint"]');
            const told = lineText(e.querySelector('[data-testid="open-send-sentence"]')!).includes('do not close this page before you have copied the second one');
            return [...(told ? ['sentence'] : []), ...(p ? [lineText(p)] : [])].join();
          });
        };
        const ONE_LEFT = 'Do not close this page before you have copied the second transaction: your browser could not keep it.';
        const payments = (el: HTMLElement) => { TestBed.tick(); return [...el.querySelectorAll('[data-testid="open-send-payment"] a')].map((b) => b.getAttribute('title')); };
        const copied = async (el: HTMLElement, which = 0) => {
          clipboard(undefined);
          copies(el)[which].click();
          await vi.waitFor(() => { expect(byHand(el)).toHaveLength(which + 1); }, { timeout: 10_000, interval: 50 });
          return byHand(el)[which];
        };

        it.each([['another account', true], ['the same account again', false]])('%s connects: the second transaction can still be copied, and the page says why', async (_, other) => {
          const { el, before: first, reveal } = await onlyHere();
          // The failure says it itself, so it stands there once.
          expect(asked(el)).toEqual(['sentence']);
          await switchTo(null);
          await switchTo(other ? { ...first, ordinalsAddress: ONE_ADDRESS.payment, paymentAddress: ONE_ADDRESS.payment } : first);
          expect([asked(el), copies(el).length, asksBeforeUnload()]).toEqual([['sentence'], 1, true]);
          expect(await copied(el)).toBe(reveal);
        });

        it('another click on Mint and a closed checkout leave it there, named by its payment; it goes out once the payment shows', async () => {
          const { el, before: first, reveal } = await onlyHere();
          const [paid] = sentPair;
          await switchTo(null);
          await switchTo(first);
          await tickRepeat(el);
          mintButton(el)!.click();
          await vi.waitFor(() => { expect(shownError(el)).toContain('Your browser has no room left to keep the second transaction'); }, { timeout: 10_000, interval: 50 });
          expect([asked(el), copies(el).length, payments(el), asksBeforeUnload()]).toEqual([['sentence'], 1, [paid], true]);
          expect(await copied(el)).toBe(reveal);

          el.querySelector<HTMLButtonElement>('[data-testid="mint-cancel"]')!.click();
          TestBed.tick();
          expect(el.querySelector('[data-testid="mint-checkout"]')).toBeNull();
          expect([asked(el), copies(el).length, payments(el)]).toEqual([['sentence'], 1, [paid]]);
          expect(await copied(el)).toBe(reveal);

          expect(sentAlone).toEqual([]);
          [payment, knownPayments] = ['absent', [paid]];
          await listAsksUntil(() => { expect(copies(el)).toHaveLength(0); });
          expect(sentAlone).toEqual([reveal]);
          expect(TestBed.inject(PastMintsService).pastMints().map((m) => [m.commitTxId, m.revealTxId])).toEqual([[paid, txidOf(reveal)]]);
        });

        it('the payment is known and the second transaction is not taken: it can still be copied', async () => {
          const { el, reveal } = await onlyHere();
          [payment, takesReveals] = ['known', false];
          await listAsksUntil(() => { expect(sentAlone).toEqual([reveal]); });
          expect([asked(el), copies(el).length, wentOut(el), asksBeforeUnload()]).toEqual([['sentence'], 1, null, true]);
          expect(await copied(el)).toBe(reveal);
          takesReveals = true;
          await listAsksUntil(() => { expect(copies(el)).toHaveLength(0); });
          expect(sentAlone.at(-1)).toBe(reveal);
        });

        it('the payment of a stored pair is known and the second transaction is not taken: the page says that it goes on sending it', async () => {
          payment = 'no answer';
          const { el } = await failedMint([refused('missing-inputs')]);
          [payment, takesReveals] = ['known', false];
          await TestBed.inject(MintHistoryService).refresh();
          await vi.waitFor(() => { expect(wentOut(el)).toBe('The first transaction is out, the second is not yet. Sending it again.'); }, { timeout: 10_000, interval: 50 });
          expect([copies(el).length, asksBeforeUnload()]).toEqual([0, false]);
        });

        it('the browser has room again: the pair is stored, and nothing is left to copy', async () => {
          const { el, reveal } = await onlyHere();
          await switchTo(null);
          expect(copies(el)).toHaveLength(1);
          vi.mocked(Storage.prototype.setItem).mockRestore();
          await listAsksUntil(() => { expect(kept().map((e) => e.reveal.hex)).toEqual([reveal]); });
          expect([copies(el).length, asksBeforeUnload()]).toEqual([0, false]);
        });

        it('the payment is out, the second transaction was not taken and could not be kept: it can be copied, and the page says why', async () => {
          payment = 'no answer';
          vi.spyOn(console, 'error').mockImplementation(() => undefined);
          const { code, el } = await failedMint([() => { localStorage.clear(); noRoomForMints(); return refused('txn-already-in-mempool')(); }, down, down, down, down]);
          expect(code).toBe('reveal-pending');
          await vi.waitFor(() => { expect(copies(el)).toHaveLength(1); }, { timeout: 10_000, interval: 50 });
          expect([asked(el), asksBeforeUnload()]).toEqual([[ONE_LEFT], true]);
          expect(await copied(el)).toBe(sentHexes[1]);
        });

        it('"Remove from this list" is there only once the coin of the payment went into another confirmed transaction', async () => {
          payment = 'no answer';
          const { el } = await failedMint([refused('missing-inputs')]);
          const [, reveal] = sentHexes;
          const history = TestBed.inject(MintHistoryService);
          takesPayment = true;
          const offered = async (says: typeof payment, coin: () => Response, takes = true) => {
            [payment, coinAnswer, takesReveals] = [says, coin, takes];
            await history.refresh();
            TestBed.tick();
            const button = el.querySelector(`[data-testid="my-cube"][data-reveal="${txidOf(reveal)}"] [data-role="action"]`);
            return [history.checked()[sentPair[0]]?.finding, button && lineText(button)];
          };
          const unspent = () => json({ spent: false });
          // The coin went to somebody else, so nothing waits for the inscription at its address.
          const paid = Transaction.fromRaw(hex.decode(sentHexes[0])).getInput(0);
          const spender = new Transaction();
          spender.addOutput({ script: hex.decode(`0014${'33'.repeat(20)}`), amount: 1_000n });
          spender.addInput({ ...paid, finalScriptWitness: [new Uint8Array(64).fill(1)] });
          replacements.set(spender.id, spender.hex);
          const elsewhere = () => json({ ...OUTSPEND_ANSWERS.block, txid: spender.id });
          expect(await offered('no answer', unspent)).toEqual(['unavailable', null]);
          expect(await offered('no answer', elsewhere)).toEqual(['unavailable', null]);
          expect(await offered('absent', unspent)).toEqual(['missing', 'Send again']);
          expect(await offered('absent', down)).toEqual(['unavailable', null]);
          expect(await offered('absent', () => json(OUTSPEND_ANSWERS.mempool))).toEqual(['replaced-unconfirmed', null]);
          expect(await offered('known', unspent, false)).toEqual(['commit-only', null]);
          expect(await offered('absent', elsewhere)).toEqual(['replaced-confirmed', 'Remove from this list']);
          expect(await offered('known', unspent)).toEqual(['waiting', null]);
        });

        const entries = (el: HTMLElement) => { TestBed.tick(); return [...el.querySelectorAll<HTMLElement>('[data-testid="open-send"]')]; };
        const click = (el: HTMLElement, testId: string) => { el.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click(); TestBed.tick(); };

        it('the only copy is shown to the reader at once, and closing asks first: "Keep it" has the focus and keeps it, "Close anyway" gives the mint up', async () => {
          const { el } = await onlyHere();
          document.body.append(el);
          await vi.waitFor(() => { expect(scrolledTo.at(-1)?.closest('[data-testid="open-send"]')).toBe(entries(el)[0]); }, { timeout: 10_000, interval: 50 });
          const question = () => { TestBed.tick(); const p = el.querySelector('[data-testid="open-send-question"]'); return p && lineText(p); };

          click(el, 'open-send-close');
          expect([question(), entries(el).length]).toEqual([ONLY_COPY_QUESTION.question, 1]);
          const keep = el.querySelector('[data-testid="open-send-keep"]')!;
          expect([lineText(keep), lineText(el.querySelector('[data-testid="open-send-close-anyway"]')!)]).toEqual([ONLY_COPY_QUESTION.keep, ONLY_COPY_QUESTION.close]);
          await vi.waitFor(() => { expect(document.activeElement).toBe(keep); }, { timeout: 10_000, interval: 50 });
          click(el, 'open-send-keep');
          expect([question(), copies(el).length, asksBeforeUnload()]).toEqual([null, 1, true]);

          click(el, 'open-send-close');
          click(el, 'open-send-close-anyway');
          expect(entries(el)).toEqual([]);
          await vi.waitFor(() => { expect(asksBeforeUnload()).toBe(false); }, { timeout: 10_000, interval: 50 });
          // The reader was told that it cannot be sent any more, so it is not.
          [payment, knownPayments] = ['absent', [sentPair[0]]];
          await TestBed.inject(MintHistoryService).refresh();
          expect(sentAlone).toEqual([]);
        });

        it('the same cube asks for the tick, another one does not, and the tick does not come back with the first', async () => {
          const { el } = await failedMint([down]);
          const side = (id: string) => (rendered!.component).mintFormData.update((v) => ({ ...v, inscriptionId1: id }));
          await mintFreeAgain(el);
          side(`${'b'.repeat(64)}i0`);
          await vi.waitFor(() => { expect(repeatWarning(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
          await pricedAgain();
          await vi.waitFor(() => { expect(mintLocked(el)).toBe(false); }, { timeout: 10_000, interval: 50 });
          side(VALID_SIDE);
          await vi.waitFor(() => { expect(repeatWarning(el)).toBe(REPEAT_INSCRIBE.cube.warning); }, { timeout: 10_000, interval: 50 });
          await pricedAgain();
          expect([mintLocked(el), el.querySelector<HTMLInputElement>('[data-testid="mint-repeat-input"]')!.checked]).toEqual([true, false]);
        });

        it('the node knows the first payment by now: the same cube still asks for the tick, until the reader closes the entry that stands as sent', async () => {
          const { el } = await failedMint([down]);
          payment = 'known';
          // The SDK's own list has to know it, not only the history: it asks for the first time after 15 seconds.
          const { sends } = TestBed.inject(OpenSendsService);
          await vi.waitFor(() => { expect(sends.list.map((e) => e.state)).toEqual(['sent']); }, { timeout: 30_000, interval: 100 });
          await vi.waitFor(() => { TestBed.tick(); expect(el.querySelector('[data-testid="mint-another"]')).not.toBeNull(); }, { timeout: 10_000, interval: 50 });
          click(el, 'mint-another');
          const component = rendered!.component;
          component.mintFormData.update((v) => ({ ...v, ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`inscriptionId${n}`, VALID_SIDE])), feeRate: 20 }));
          TestBed.tick();
          component.startCheckout();
          await vi.waitFor(() => { expect(repeatWarning(el)).toBe(REPEAT_INSCRIBE.cube.warning); }, { timeout: 10_000, interval: 50 });
          expect(mintLocked(el)).toBe(true);

          click(el, 'open-send-close');
          await vi.waitFor(() => { expect([entries(el), repeatWarning(el)]).toEqual([[], null]); }, { timeout: 10_000, interval: 50 });
        }, 60_000);

        it('a kept pair closes without a question, and the same cube still asks for the tick', async () => {
          const { el } = await failedMint([down]);
          expect([copies(el).length, entries(el).length]).toEqual([0, 1]);
          click(el, 'open-send-close');
          expect(entries(el)).toEqual([]);
          await mintFreeAgain(el);
        });

        it('an entry names who paid and the payment, whole in the tooltip, and warns about the fee; it stands without a wallet', async () => {
          const { el } = await failedMint([down]);
          await switchTo(null);
          const [entry] = entries(el);
          const link = entry.querySelector<HTMLAnchorElement>('[data-testid="open-send-payment"] a')!;
          expect([link.title, link.href, link.rel]).toEqual([sentPair[0], `https://ordpool.space/tx/${sentPair[0]}`, 'noopener']);
          const from = entry.querySelector('[data-testid="open-send-from"]')!;
          expect([lineText(from).startsWith('Paid from '), from.querySelector('button')!.title]).toEqual([true, SEPARATE.payment]);
          expect(lineText(entry.querySelector('[data-testid="open-send-fee-warning"]')!)).toBe(KEEP_FIRST_FEE);
          expect(lineText(entry.querySelector('[data-testid="open-send-sentence"]')!)).toContain(IF_SENT_YOURSELF);
        });

        it('the reader takes the mint off the list: its button goes too', async () => {
          const { el } = await onlyHere();
          expect(copies(el)).toHaveLength(1);
          await TestBed.inject(MintHistoryService).remove(sentPair[0]);
          expect(copies(el)).toHaveLength(0);
        });

        it('two mints end like this: each has a button of its own named by its payment, and each goes out once its payment shows', async () => {
          const { el, before: first, reveal } = await onlyHere();
          const [paid] = sentPair;
          await switchTo(null);
          await switchTo(first);
          await tickRepeat(el);
          // Room for everything but the first pair, so the next mint can begin.
          vi.mocked(Storage.prototype.setItem).mockRestore();
          const setItem = Storage.prototype.setItem;
          let full = false;
          vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
            if (k.startsWith('cube_wallet_history') && (full || v.includes(reveal))) throw new DOMException('full', 'QuotaExceededError');
            setItem.call(this, k, v);
          });
          againAnswers([() => { full = true; localStorage.clear(); return refused('missing-inputs')(); }]);
          await signAgain(el);
          await vi.waitFor(() => { expect(copies(el)).toHaveLength(2); }, { timeout: 10_000, interval: 50 });
          const [paidNext] = sentPair;
          const next = sentHexes[1];
          expect(paidNext).not.toBe(paid);
          expect(payments(el)).toEqual([paidNext, paid]);
          expect(asked(el)).toEqual(['sentence', 'sentence']);
          expect([await copied(el, 0), await copied(el, 1)]).toEqual([next, reveal]);

          [payment, knownPayments] = ['absent', [paid]];
          await listAsksUntil(() => { expect(copies(el)).toHaveLength(1); });
          expect([sentAlone, wentOut(el)]).toEqual([[reveal], null]);
          expect(await copied(el)).toBe(next);
          knownPayments = [paid, paidNext];
          await listAsksUntil(() => { expect(copies(el)).toHaveLength(0); });
          expect(sentAlone).toEqual([reveal, next]);
        });
      });

      it('nothing of the pair is stored any more: this page keeps it, asks before it goes, and sends it once the payment shows', async () => {
        payment = 'no answer';
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { el } = await failedMint([() => { localStorage.clear(); noRoomForMints(); return refused('missing-inputs')(); }]);
        await vi.waitFor(() => { expect(asksBeforeUnload()).toBe(true); }, { timeout: 10_000, interval: 50 });
        payment = 'known';
        await listAsksUntil(() => { expect(wentOut(el)).toBe(OPEN_SEND_SENT); });
        expect(sentAlone).toEqual([sentHexes[1]]);
        expect(el.querySelector('[data-testid="mint-second-transaction-copy"]')).toBeNull();
      });

      it('the node refuses the pair for its own sake: Mint is back after "Start over" and the tick', async () => {
        const { code, sends, el } = await failedMint([refused('min relay fee not met')]);
        expect([code, sends]).toEqual(['package-rejected', ['/txs/test']]);
        await mintFreeAgain(el);
      });

      it('package-not-accepted: every node refused the payment, Mint takes another click after "Start over" and the tick', async () => {
        const answer = () => {
          const [c, r] = sentPair;
          return json({ package_msg: 'transaction failed', 'tx-results': {
            [c]: { txid: c, error: 'min relay fee not met' }, [r]: { txid: r, error: 'missing-inputs' },
          } });
        };
        const { code, sends, el } = await failedMint([accepted, answer]);
        expect([code, sends]).toEqual(['package-not-accepted', ['/txs/test', '/txs/package']]);
        await mintFreeAgain(el);
      });

      // A signed PSBT that was handed out may be sent by its owner, so there the network has to say that it does not
      // know the payment. In a browser wallet the refusal alone is enough, whatever the network says.
      describe.each([['a watch-only wallet', false, 'absent'], ['a browser wallet', true, 'no answer']] as const)('%s', (_wallet, inBrowser, known) => {
        it.each([
          ['package-rejected', () => [refused('min relay fee not met')]],
          ['package-not-accepted', () => [accepted, () => {
            const [c, r] = sentPair;
            return json({ package_msg: 'transaction failed', 'tx-results': {
              [c]: { txid: c, error: 'min relay fee not met' }, [r]: { txid: r, error: 'missing-inputs' },
            } });
          }]],
        ] as const)('%s, then a higher fee rate: Mint is free again, and the second click sends the pair at that rate', async (expected, answers) => {
          /** What the payment last checked leaves to the miner; the coin is its only input. */
          const paid = () => {
            const tx = Transaction.fromRaw(hex.decode(sentHexes[0]), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });
            expect(tx.inputsLength).toBe(1);
            return COIN.value - Array.from({ length: tx.outputsLength }, (_, i) => Number(tx.getOutput(i)!.amount)).reduce((a, b) => a + b, 0);
          };
          payment = known;
          const { code, sends, el } = await failedMint([...answers()], inBrowser);
          expect(code).toBe(expected);
          const [first, before, sentBefore] = [sentPair, paid(), sends.length];

          const component = rendered!.component as unknown as { orch: InscribeMintOrchestrator };
          const rate = el.querySelector<HTMLInputElement>('[data-testid="cube-fee-rate"]')!;
          const higher = Number(rate.value) * 2;
          rate.value = String(higher);
          rate.dispatchEvent(new Event('input'));
          // A payment that was handed out may be on its way, so the rate alone does not free Mint there.
          if (!inBrowser) await mintFreeAgain(el);
          await vi.waitFor(() => {
            expect([mintLocked(el), component.orch.getSnapshot().feeRate]).toEqual([false, higher]);
          }, { timeout: 10_000, interval: 50 });

          againAnswers([accepted, () => json({ package_msg: 'success', 'tx-results': {} })]);
          await signAgain(el);
          TestBed.tick();
          expect(el.querySelector('[data-testid="mint-success"]')).not.toBeNull();
          expect(shownError(el)).toBeNull();
          expect(sentPair).not.toEqual(first);
          expect(paid()).toBeGreaterThan(before);
          expect(sentBefore).toBe(expected === 'package-rejected' ? 1 : 2);
        });
      });

      it.each([
        ['the node refuses the pair', [refused('min relay fee not met')], 'package-rejected', true],
        ['the node refuses the pair of a watch-only wallet', [refused('min relay fee not met')], 'package-rejected', false],
        ['the wallet declines', null, 'wallet-declined', true],
      ] as const)('%s, then the live fee rate moves by itself: the message stays, and in a browser wallet the rate, until the reader changes something', async (_, answers, expected, inBrowser) => {
        const fees = (fastestFee: number): RecommendedFees => ({ fastestFee, halfHourFee: 3, hourFee: 2, economyFee: 1, minimumFee: 1 });
        const live = liveFees = new Subject<RecommendedFees>();
        onTestFinished(() => { liveFees = null; });
        let el: HTMLElement;
        if (answers) {
          ({ el } = await failedMint([...answers], inBrowser));
        } else {
          const asked = await mintAsked(true);
          el = asked.el;
          asked.reject();
          await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
        }
        const component = rendered!.component as unknown as { orch: InscribeMintOrchestrator };
        const now = () => { TestBed.tick(); const s = component.orch.getSnapshot(); return [s.state, s.failureCode, s.feeRate]; };
        const rate = () => el.querySelector<HTMLInputElement>('[data-testid="cube-fee-rate"]')!;
        expect(now()).toEqual(['error', expected, 10]);
        const message = shownError(el);
        expect(message).not.toBeNull();

        live.next(fees(20));
        TestBed.tick();
        await component.orch.refreshUtxos();
        // Where the payment was handed out no rate ends the message, so the field follows the mempool.
        // Declined in the wallet, the button takes the next click; after a refusal it waits for the reader.
        expect([now(), rate().value, shownError(el), mintLocked(el)]).toEqual([['error', expected, inBrowser ? 10 : 20], inBrowser ? '10' : '20', message, expected === 'package-rejected']);
        // Only a failure that keeps Mint off needs the way out of it.
        expect(startOver(el) !== null).toBe(expected === 'package-rejected');

        rate().value = '12';
        rate().dispatchEvent(new Event('input'));
        // A payment that was handed out may be on its way: a new rate alone does not take that message away.
        if (!inBrowser) await mintFreeAgain(el);
        await vi.waitFor(() => { expect([now(), shownError(el), mintLocked(el)]).toEqual([['ready', null, 12], null, false]); }, { timeout: 10_000, interval: 50 });
      });

      it('the wallet declines, the live fee rate moves, and Mint is clicked again: the second mint runs at the rate on the button', async () => {
        const live = liveFees = new Subject<RecommendedFees>();
        onTestFinished(() => { liveFees = null; });
        const { el, reject, requests } = await mintAsked(true);
        reject();
        await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
        live.next({ fastestFee: 20, halfHourFee: 3, hourFee: 2, economyFee: 1, minimumFee: 1 });
        TestBed.tick();
        const component = rendered!.component as unknown as { orch: InscribeMintOrchestrator };
        const rates = () => { TestBed.tick(); return [component.orch.getSnapshot().feeRate, el.querySelector<HTMLInputElement>('[data-testid="cube-fee-rate"]')!.value]; };
        const seen: unknown[] = [];
        onTestFinished(component.orch.subscribe(() => { seen.push(component.orch.getSnapshot().feeRate); }));
        mintButton(el)!.click();
        await vi.waitFor(() => { TestBed.tick(); expect(requests()).toBe(2); }, { timeout: 10_000, interval: 50 });
        expect(rates()).toEqual([10, '10']);
        reject();
        await vi.waitFor(() => { expect(told(el)).toBeNull(); }, { timeout: 10_000, interval: 50 });
        expect([rates(), new Set(seen)]).toEqual([[10, '10'], new Set([10])]);
      });

      it('reveal-pending: the payment may be out, so Mint stays off while the node has not answered', async () => {
        payment = 'no answer';
        const { code, sends, el } = await failedMint([accepted, down, down, down, down]);
        expect([code, sends]).toEqual(['reveal-pending', ['/txs/test', '/txs/package', '/tx', '/tx', '/tx']]);
        expect(mintLocked(el)).toBe(true);
      });
    });

    it('a wallet that leaves the signature request unanswered: the sentence appears after the SDK\'s wait and goes with the answer', async () => {
      stubCoin(SEPARATE.payment, builtCoin({}));
      const el = await renderedCheckout(SEPARATE);
      const sentence = () => {
        TestBed.tick();
        return el.querySelector('[data-testid="mint-wallet-waiting"]');
      };
      // A real request through the SDK's Unisat signer; only the extension is a stand-in that stays silent.
      let refuse: (reason: Error) => void = () => undefined;
      vi.stubGlobal('unisat', { signMessage: () => new Promise((_, reject) => { refuse = reject; }) });
      const map = new Map([[LAST_CONNECTED_WALLET, JSON.stringify({
        type: KnownOrdinalWalletType.unisat,
        ordinalsAddress: SEPARATE.ordinals, ordinalsPublicKey: hex.encode(dummy.dummyPublicKey),
        paymentAddress: SEPARATE.ordinals, paymentPublicKey: hex.encode(dummy.dummyPublicKey),
        signingSupported: true,
      })]]);
      const wallets = new WalletService({
        storage: { getValue: (k) => map.get(k) ?? null, setValue: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); } },
        network: Network.Regtest,
      });
      await vi.waitFor(() => { if (!wallets.connectedWallet$.value) throw new Error('wallet not restored yet'); }, { timeout: 10_000, interval: 50 });

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const answer = firstValueFrom(wallets.signMessage({ address: SEPARATE.ordinals, message: 'cube', network: Network.Regtest })).catch((err: unknown) => err);
        vi.advanceTimersByTime(WALLET_WAITING_AFTER_MS - 1);
        expect(sentence()).toBeNull();
        vi.advanceTimersByTime(1);
        expect(lineText(sentence()!)).toMatch(/^Still waiting for Unisat\. If no Unisat window is open, reload this page and start again\.$/i);
        expect(before(mintButton(el)!, sentence()!)).toBe(true);
        refuse(new Error('User rejected the request.'));
        expect(await answer).toBeInstanceOf(Error);
        expect(sentence()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    for (const [layout, wallet] of [['a separate payment address', SEPARATE], ['one address for everything', ONE_ADDRESS]] as const) {
      for (const [many, count] of [['one inscription', 1], ['twelve inscriptions', 12]] as const) {
        it(`${layout}, a picked coin with ${many} for the miner, its box not ticked yet: nothing asks for a pick any more`, async () => {
          const lost = Array.from({ length: count }, (_, i) => ({ id: `${(i + 1).toString(16).padStart(64, '0')}i0`, offset: COIN.value - 100 + i }));
          stubCoin(wallet.payment, builtCoin({ inscriptions: lost }));
          const el = await renderedCheckout(wallet);
          const asksForAPick = () => ['mint-expert-required', 'mint-expert-list-line'].filter((id) => el.querySelector(`[data-testid="${id}"]`));
          // One named asset on a separate payment address is used without a pick; everything else asks for one first.
          expect(asksForAPick()).toEqual(wallet === SEPARATE && count === 1 ? [] : ['mint-expert-required', 'mint-expert-list-line']);
          el.querySelector<HTMLButtonElement>('[data-testid="mint-consent-choose"], [data-testid="mint-change-coin"]')?.click();
          TestBed.tick();
          await pickOnlyCoin(el, 'mint-consents');

          expect(checkboxes(el).map((b) => b.checked)).toEqual([false]);
          expect(asksForAPick()).toEqual([]);
          expect(el.querySelector<HTMLInputElement>('[data-testid="mint-expert-pick-0"]')?.checked).toBe(true);
          expect(mintButton(el)?.disabled).toBe(true);
        });
      }
    }

    it('a separate payment address, an inscription on the first sat: the same info line, without a pick', async () => {
      stubCapturedCoin(SEPARATE.payment, inscribedAt0CoinAnswers());
      const el = await renderedCheckout(SEPARATE, 'off', 1);

      const lines = [...el.querySelectorAll('[data-testid="mint-landing-info-line"]')].map(lineText);
      expect(lines).toEqual([infoCases[0].line]);
      expect(checkboxes(el)).toEqual([]);
      expect(mintButton(el)?.disabled).toBe(false);
    });

    it('ord lists an inscription on the coin that its index cannot find by id: the SDK\'s sentence as the reason, no box, Mint disabled', async () => {
      const coin = builtCoin({ inscriptions: [{ id: INSCRIPTION, offset: 0 }] });
      const routes: Record<string, unknown> = routesForCoinAnswers(coin, urls);
      routes[`${environment.ordApiUrl}/inscription/${INSCRIPTION}`] = NOT_FOUND;
      stubNetwork(SEPARATE.payment, coin as unknown as OutputFixture, [COIN], routes);
      const el = await renderedCheckout(SEPARATE);
      const refusal = await vi.waitFor(() => {
        TestBed.tick();
        const found = el.querySelector('[data-testid="mint-refusal"]');
        if (!found) throw new Error('no refusal yet');
        return found;
      }, { timeout: 10_000, interval: 50 });

      expect(lineText(refusal)).toBe(`The coin paying for this inscription carries Inscription ${INSCRIPTION.slice(0, 8)}…${INSCRIPTION.slice(-8)}, `
        + 'but the index cannot find it right now, so the coin is not used. Try again in a moment.');
      expect(el.querySelector('[data-testid="mint-consents"]')).toBeNull();
      expect(checkboxes(el)).toEqual([]);
      expect(mintButton(el)?.disabled).toBe(true);
    });

    for (const [where, outspend] of [['the mempool', OUTSPEND_ANSWERS.mempool], ['a block', OUTSPEND_ANSWERS.block]] as const) {
      it(`a picked coin that is already spent in ${where}: the SDK's sentence as the reason, no box, Mint disabled`, async () => {
        const coin = builtCoin({ inscriptions: [{ id: INSCRIPTION, offset: OFF_LANDING }] });
        stubNetwork(ONE_ADDRESS.payment, coin as unknown as OutputFixture, [COIN], routesForCoinAnswers({ ...coin, outspend }, urls));
        const el = await renderedCheckout(ONE_ADDRESS);
        const badge = () => el.querySelector('[data-testid="mint-row-badge-0"]')?.textContent?.trim() ?? null;
        await pickOnlyCoin(el, 'mint-refusal');

        expect(lineText(el.querySelector('[data-testid="mint-refusal"]') ?? el)).toBe('This coin has already been spent, so it is not used.');
        // The refused coin is still the reader's pick: checked, and no longer badged as not picked.
        expect(el.querySelector<HTMLInputElement>('[data-testid="mint-expert-pick-0"]')?.checked).toBe(true);
        expect(badge()).toBeNull();
        expect(el.querySelector('[data-testid="mint-consents"]')).toBeNull();
        expect(checkboxes(el)).toEqual([]);
        expect(mintButton(el)?.disabled).toBe(true);
      });
    }

    it('a separate payment address, a spent coin picked beside a larger one: the pick keeps its refusal and no badge, the coin that can pay stays "Best fit"', async () => {
      const spent = builtCoin({ inscriptions: [{ id: INSCRIPTION, offset: OFF_LANDING }] });
      // The larger coin's inscription comes home as change, so it can pay; by size alone the spent one fits better.
      const larger = electrsConfirmedUtxoFixture({ txid: 'e'.repeat(64), vout: 0, value: 50_000 });
      const other = builtCoinAnswers({ outpoint: outpoint(larger), value: larger.value, inscriptions: [{ id: `${'2'.repeat(64)}i0`, offset: OFF_LANDING }] });
      stubNetwork(SEPARATE.payment, {}, [COIN, larger], {
        ...routesForCoinAnswers({ ...spent, outspend: OUTSPEND_ANSWERS.block }, urls),
        ...routesForCoinAnswers(other, urls),
      });
      const el = await renderedCheckout(SEPARATE);
      el.querySelector<HTMLButtonElement>('[data-testid="mint-change-coin"]')?.click();
      TestBed.tick();
      const card = (coin: TxnOutput) => el.querySelector(`[data-outpoint="${outpoint(coin)}"]`);
      const badge = (coin: TxnOutput) => card(coin)?.querySelector('[data-testid^="mint-row-badge-"]')?.textContent?.trim() ?? null;
      const radio = card(COIN)?.querySelector<HTMLInputElement>('[data-testid^="mint-expert-pick-"]');
      expect(radio).toBeInstanceOf(HTMLInputElement);
      radio?.click();
      await vi.waitFor(() => {
        TestBed.tick();
        if (!el.querySelector('[data-testid="mint-refusal"]')) throw new Error('no refusal after the pick');
      }, { timeout: 10_000, interval: 50 });

      expect(lineText(el.querySelector('[data-testid="mint-refusal"]') ?? el)).toBe('This coin has already been spent, so it is not used.');
      expect(card(COIN)?.querySelector<HTMLInputElement>('[data-testid^="mint-expert-pick-"]')?.checked).toBe(true);
      expect([badge(COIN), badge(larger)]).toEqual([null, 'Best fit']);
      expect(mintButton(el)?.disabled).toBe(true);
    });

    it('one address, the picked coin left the wallet and the one left keeps its inscription on the landing sat: the drop is told, the info line stands, Mint is on', async () => {
      const picked = electrsConfirmedUtxoFixture({ txid: 'e'.repeat(64), vout: 0, value: 50_000 });
      const staying = builtCoin({ inscriptions: [{ id: INSCRIPTION, offset: 0 }] });
      // Without a pick the mint uses the smaller coin, so picking the larger one is a choice of the reader's own.
      const larger = builtCoinAnswers({ outpoint: outpoint(picked), value: picked.value, inscriptions: [{ id: `${'2'.repeat(64)}i0`, offset: 0 }] });
      const coins: TxnOutput[] = [COIN, picked];
      stubNetwork(ONE_ADDRESS.payment, {}, coins, { ...routesForCoinAnswers(staying, urls), ...routesForCoinAnswers(larger, urls) });
      const el = await renderedCheckout(ONE_ADDRESS);
      el.querySelector<HTMLButtonElement>('[data-testid="mint-change-coin"]')?.click();
      TestBed.tick();
      const radio = (coin: TxnOutput) => el.querySelector<HTMLInputElement>(`[data-outpoint="${outpoint(coin)}"] [data-testid^="mint-expert-pick-"]`);
      expect([radio(COIN)?.checked, radio(picked)?.checked]).toEqual([true, false]);
      radio(picked)?.click();
      await vi.waitFor(() => {
        TestBed.tick();
        if (!radio(picked)?.checked || mintButton(el)?.disabled !== false) throw new Error('the pick is not used yet');
      }, { timeout: 10_000, interval: 50 });
      expect(el.querySelector('app-funding-dropped-selection')).toBeNull();

      // Spent elsewhere: the wallet's next read no longer lists the picked coin.
      coins.splice(coins.indexOf(picked), 1);
      await rendered?.component.orch.refreshUtxos();
      await vi.waitFor(() => {
        TestBed.tick();
        if (!el.querySelector('app-funding-dropped-selection') || mintButton(el)?.disabled !== false) throw new Error('not settled after the drop');
      }, { timeout: 10_000, interval: 50 });

      expect(lineText(el.querySelector('app-funding-dropped-selection') ?? el)).toBe('The coin you picked is no longer in the wallet, so it was replaced.');
      const lines = [...el.querySelectorAll('[data-testid="mint-landing-info-line"]')].map(lineText);
      expect(lines.join(' ')).toContain(`Inscription ${INSCRIPTION.slice(0, 8)}…${INSCRIPTION.slice(-8)}`);
      expect(lines).toEqual(
        rendered?.component.landingInfo().map((l) => l.text.replace(/\s+/g, ' ')));
      expect(radio(COIN)?.checked).toBe(true);
      expect(checkboxes(el)).toEqual([]);
      expect(mintButton(el)?.disabled).toBe(false);
    });

    it('the scan names an inscription, ord cannot say on which sat: the SDK\'s intro and statement, one unticked box, Mint disabled', async () => {
      // The scan reads the coin's `/output` and names the inscription; by the
      // read of the sat the new inscription goes onto, ord no longer answers.
      const coin = builtCoin({ inscriptions: [{ id: INSCRIPTION, offset: OFF_LANDING }] });
      const urls = { ordApiUrl: environment.ordApiUrl, cat21OrdApiUrl: environment.cat21OrdApiUrl, esploraApiUrl: `${environment.mempoolApiUrl}/api` };
      stubNetwork(SEPARATE.payment, coin as unknown as OutputFixture, [COIN], routesForCoinAnswers(coin, urls), [`${environment.ordApiUrl}/output/${outpoint(COIN)}`]);
      const el = await renderedCheckout(SEPARATE);
      await vi.waitFor(() => {
        TestBed.tick();
        if (!el.querySelector('[data-testid="mint-consents"]')) throw new Error('no confirmation yet');
      }, { timeout: 10_000, interval: 50 });

      const introLine = el.querySelector('[data-testid="mint-consent-intro"]');
      const box = el.querySelector<HTMLInputElement>('[data-testid="mint-consent-input-0"]');
      expect(introLine).not.toBeNull();
      expect(box).not.toBeNull();
      if (!introLine || !box) return;
      expect(lineText(introLine)).toBe(`The coin paying for this inscription carries Inscription ${INSCRIPTION.slice(0, 8)}…${INSCRIPTION.slice(-8)}, `
        + 'but on which of its sats could not be checked. Confirm it below to use this coin.');
      const statements = [...el.querySelectorAll('[data-testid="mint-consent-statement"]')].map(lineText);
      expect(statements).toEqual(rendered?.component.consentRequests()[0]?.statements.map((t) => t.replace(/\s+/g, ' ')));
      expect(statements).toHaveLength(1);
      expect(statements[0]).toMatch(new RegExp(`^I know that this coin carries Inscription ${INSCRIPTION.slice(0, 8)}…${INSCRIPTION.slice(-8)}, but not on which of its sats, `
        + 'so the new inscription may go onto it, and it goes to '));
      expect(linksUnderStatement(el, 0)).toEqual([inscriptionLink(INSCRIPTION)]);
      expect(checkboxes(el)).toEqual([box]);
      expect(box.checked).toBe(false);
      expect(el.querySelector('[data-testid="mint-refusal"]')).toBeNull();
      expect(mintButton(el)?.disabled).toBe(true);
    });

    /**
     * A sentence that counts instead of naming carries one list per count,
     * directly under it: nobody ticks a box, or reads where assets go, without
     * being able to look every one of them up.
     */
    describe('every count in a sentence has its own list directly under it', () => {
      const idsFrom = (start: number) => Array.from({ length: 12 }, (_, i) => `${(start + i).toString(16).padStart(64, '0')}i0`);
      const [toTip, toMiner] = [idsFrom(0x100), idsFrom(0x200)];
      /** On `COIN` the fee takes the last 461 sats (`OFF_LANDING`). */
      const TO_MINER = COIN.value - 100;

      /** The lists between `sentence` and the next sentence: each count's button text, and the ids behind it once opened. */
      function listsUnder(sentence: Element): { count: string; ids: (string | null)[]; hrefs: (string | null)[] }[] {
        const holder = sentence.nextElementSibling;
        expect(holder?.tagName.toLowerCase()).toBe('app-sentence-counts');
        return [...(holder?.querySelectorAll('[data-role="sentence-count"]') ?? [])].map((list) => {
          const button = list.querySelector<HTMLButtonElement>('[data-role="asset-count"]');
          expect(button).not.toBeNull();
          if (button?.getAttribute('aria-expanded') === 'false') button.click();
          TestBed.tick();
          const links = [...list.querySelectorAll('[data-role="asset-items"] a')];
          return { count: lineText(button ?? list), ids: links.map((a) => a.getAttribute('title')), hrefs: links.map((a) => a.getAttribute('href')) };
        });
      }

      const twoDestinations = (tip: string[], miner: string[]) => builtCoin({ inscriptions: [
        ...tip.map((id, i) => ({ id, offset: TO_TIP + i })),
        ...miner.map((id, i) => ({ id, offset: TO_MINER + i })),
      ] });

      it('twelve to an address that is not yours, twelve to the miner: two statements, two separate lists, before the box is ticked', async () => {
        stubCapturedCoin(SEPARATE.payment, twoDestinations(toTip, toMiner));
        const el = await renderedCheckout(SEPARATE);
        await pickOnlyCoin(el, 'mint-consents');

        const statements = [...el.querySelectorAll('[data-testid="mint-consent-statement"]')];
        expect(statements.map(lineText)).toEqual([
          `I know that 12 inscriptions on this coin go to an address that is not yours (${environment.haushoppeTipAddress}).`,
          'I know that 12 inscriptions on this coin go to the miner as fee and are lost.',
        ]);
        expect(statements.map((s) => listsUnder(s).map(({ count, ids }) => ({ count, ids })))).toEqual([
          [{ count: '12 inscriptions', ids: toTip }],
          [{ count: '12 inscriptions', ids: toMiner }],
        ]);
        const intro = el.querySelector('[data-testid="mint-consent-intro"]');
        expect(intro).not.toBeNull();
        if (!intro) return;
        expect(lineText(intro)).toBe('The coin paying for this inscription carries 24 inscriptions, which leave your wallet '
          + 'with this transaction. Confirm them below to use this coin.');
        const [all, ...others] = listsUnder(intro);
        expect(others).toEqual([]);
        expect({ count: all.count, ids: all.ids }).toEqual({ count: '24 inscriptions', ids: [...toTip, ...toMiner] });
        expect(all.hrefs.map((href, i) => href?.endsWith(`?artifact=${all.ids[i]}`))).toEqual(Array(24).fill(true));

        // Opening lists is reading: the box stays as it was, and no list sits in its label.
        expect(checkboxes(el).map((b) => b.checked)).toEqual([false]);
        expect(el.querySelector('label app-sentence-counts')).toBeNull();
        // A keyboard or a screen reader passes every statement and list before the box.
        const consent = el.querySelector('[data-testid="mint-consent-0"]');
        const inOrder = [...(consent?.querySelectorAll('[data-testid="mint-consent-statement"], [data-role="asset-items"], input') ?? [])];
        expect(inOrder.map((n) => n.tagName === 'INPUT' ? 'box' : n.getAttribute('data-role') ? 'list' : 'statement'))
          .toEqual(['statement', 'list', 'statement', 'list', 'box']);
        expect(mintButton(el)?.disabled).toBe(true);
      });

      it('twelve on the sat the cube lands on: the info line has its list', async () => {
        stubCapturedCoin(ONE_ADDRESS.payment, builtCoin({ inscriptions: toTip.map((id) => ({ id, offset: 0 })) }));
        const el = await renderedCheckout(ONE_ADDRESS);
        // More assets than anyone reads by name are spent only by an explicit
        // pick, also when all of them stay: the page says so and offers the coin.
        expect(mintButton(el)?.disabled).toBe(true);
        expect(lineText(el.querySelector('[data-testid="mint-expert-list-line"]') ?? el))
          .toBe('Pick one of the coins below to pay with it, or send plain bitcoin to your payment address.');
        await pickOnlyCoin(el, 'mint-landing-info');
        await vi.waitFor(() => {
          TestBed.tick();
          if (!el.querySelector('[data-testid="mint-landing-info-line"]')) throw new Error('no info line yet');
        }, { timeout: 10_000, interval: 50 });

        const line = el.querySelector('[data-testid="mint-landing-info-line"]');
        expect(line).not.toBeNull();
        if (!line) return;
        expect(lineText(line)).toContain('12 inscriptions');
        expect(listsUnder(line).map(({ count, ids }) => ({ count, ids }))).toEqual([{ count: '12 inscriptions', ids: toTip }]);
      });

      it('twelve that the index cannot find: the refusal no box can lift has its list too', async () => {
        const coin = builtCoin({ inscriptions: toTip.map((id, i) => ({ id, offset: TO_TIP + i })) });
        const routes: Record<string, unknown> = routesForCoinAnswers(coin, urls);
        for (const id of toTip) routes[`${environment.ordApiUrl}/inscription/${id}`] = NOT_FOUND;
        stubNetwork(SEPARATE.payment, coin as unknown as OutputFixture, [COIN], routes);
        const el = await renderedCheckout(SEPARATE);
        await pickOnlyCoin(el, 'mint-refusal');

        const refusal = el.querySelector('[data-testid="mint-refusal"]');
        expect(refusal).not.toBeNull();
        if (!refusal) return;
        expect(lineText(refusal)).toBe('The coin paying for this inscription carries 12 inscriptions, but the index cannot find them right now, '
          + 'so the coin is not used. Try again in a moment.');
        expect(listsUnder(refusal).map(({ count, ids }) => ({ count, ids }))).toEqual([{ count: '12 inscriptions', ids: toTip }]);
        expect(checkboxes(el)).toEqual([]);
        expect(mintButton(el)?.disabled).toBe(true);
      });

      it('a confirmation gone stale at the click: the box is empty again, the new list stands there, and no old token is kept', async () => {
        stubCapturedCoin(SEPARATE.payment, twoDestinations(toTip, toMiner));
        const el = await renderedCheckout(SEPARATE);
        await pickOnlyCoin(el, 'mint-consents');
        const oldToken = rendered?.component.consentRequests()[0]?.token;
        await tickOnlyConsent(el);
        await vi.waitFor(() => {
          TestBed.tick();
          if (mintButton(el)?.disabled !== false) throw new Error('Mint still disabled after the tick');
        }, { timeout: 10_000, interval: 50 });

        // Two inscriptions have changed places: the sentences, with their counts, read the same.
        const exchanged = [...toMiner.slice(0, 11), toTip[11]];
        stubCapturedCoin(SEPARATE.payment, twoDestinations([...toTip.slice(0, 11), toMiner[11]], exchanged));
        const given = vi.spyOn(InscribeMintOrchestrator.prototype, 'setAssetConsents');
        mintButton(el)?.click();
        await vi.waitFor(() => {
          TestBed.tick();
          const now = rendered?.component.consentRequests()[0]?.token;
          if (!now || now === oldToken) throw new Error('no new request yet');
          if (rendered?.component.priceChecking()) throw new Error('price still being computed');
        }, { timeout: 10_000, interval: 50 });

        expect(checkboxes(el).map((b) => b.checked)).toEqual([false]);
        expect([...rendered?.component.consentTicks() ?? ['no component']]).toEqual([]);
        expect(given.mock.lastCall).toEqual([[]]);
        const statements = [...el.querySelectorAll('[data-testid="mint-consent-statement"]')];
        expect(listsUnder(statements[1]).map(({ ids }) => ids)).toEqual([exchanged]);
        expect(mintButton(el)?.disabled).toBe(true);
      });

      it('after a confirmation refused at the click the page says that the contents changed, and confirming the new list turns Mint on', async () => {
        stubCapturedCoin(SEPARATE.payment, twoDestinations(toTip, toMiner));
        const el = await renderedCheckout(SEPARATE);
        await pickOnlyCoin(el, 'mint-consents');
        const intro = () => { const line = el.querySelector('[data-testid="mint-consent-intro"]'); return line && lineText(line); };
        const mintIsOn = () => vi.waitFor(() => {
          TestBed.tick();
          if (mintButton(el)?.disabled !== false) throw new Error('Mint still disabled after the tick');
        }, { timeout: 10_000, interval: 50 });
        const changed = 'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.';
        expect(intro()).not.toBe(changed);
        await tickOnlyConsent(el);
        await mintIsOn();

        stubCapturedCoin(SEPARATE.payment, twoDestinations([...toTip.slice(0, 11), toMiner[11]], [...toMiner.slice(0, 11), toTip[11]]));
        mintButton(el)?.click();
        await vi.waitFor(() => {
          TestBed.tick();
          if (intro() !== changed) throw new Error(`the line over the list reads: ${intro()}`);
        }, { timeout: 10_000, interval: 50 });
        expect(checkboxes(el).map((b) => b.checked)).toEqual([false]);
        expect(mintButton(el)?.disabled).toBe(true);

        await tickOnlyConsent(el);
        await mintIsOn();
        expect(intro()).not.toBe(changed);
      });
    });

    /**
     * One index answers, the other is down: the page shows both SDK statements,
     * what was read and that the rest was not, under one box.
     */
    it.each([
      {
        name: 'the inscription was read, the cat index is silent',
        coin: () => builtCoin({ inscriptions: [{ id: INSCRIPTION, offset: OFF_LANDING }] }),
        silent: () => environment.cat21OrdApiUrl,
        read: `Inscription ${INSCRIPTION.slice(0, 8)}…${INSCRIPTION.slice(-8)}`,
        links: [inscriptionLink(INSCRIPTION)],
      },
      {
        name: 'the cat was read, ord is silent',
        coin: () => builtCoin({ cats: [{ key: cat21OrdKeyOfCat(CAT), number: CAT_NUMBER, offset: OFF_LANDING }] }),
        silent: () => environment.ordApiUrl,
        read: `Cat #${CAT_NUMBER}`,
        links: [],
      },
    ])('only a part of the coin was read ($name): the box says what was read and that the rest was not', async ({ coin, silent, read, links }) => {
      const answers = coin();
      const routes: Record<string, unknown> = routesForCoinAnswers(answers, urls);
      for (const url of Object.keys(routes)) if (url.startsWith(`${silent()}/`)) routes[url] = SILENT;
      routes[`${silent()}/output/${outpoint(COIN)}`] = SILENT;
      stubNetwork(SEPARATE.payment, answers as unknown as OutputFixture, [COIN], routes);
      const el = await renderedCheckout(SEPARATE);
      await pickOnlyCoin(el, 'mint-consents');

      const statements = [...el.querySelectorAll('[data-testid="mint-consent-statement"]')].map(lineText);
      const to = `an address that is not yours (${environment.haushoppeTipAddress}) and the miner as fee, where it is lost.`;
      expect(statements).toEqual([
        `I know that this coin carries ${read}, but not on which of its sats, so the new inscription may go onto it, and it goes to ${to}`,
        `I know that the contents of this coin could not be checked, and whatever is on it goes to ${to}`,
      ]);
      expect([linksUnderStatement(el, 0), linksUnderStatement(el, 1)]).toEqual([links, []]);
      expect(checkboxes(el).map((b) => b.checked)).toEqual([false]);
      const [box] = checkboxes(el);
      expect([...el.querySelectorAll('[data-testid="mint-consent-statement"]')].map((l) => l.getAttribute('for'))).toEqual([box.id, box.id]);
      expect(mintButton(el)?.disabled).toBe(true);
      await tickOnlyConsent(el);
      await vi.waitFor(() => { TestBed.tick(); expect(mintButton(el)?.disabled).toBe(false); }, { timeout: 10_000, interval: 50 });
    });

    describe('a coin whose contents could not be checked, picked explicitly', () => {
      /** The unchecked coin picked, with its request open. */
      async function pickedUnchecked(): Promise<HTMLElement> {
        stubNetwork(SEPARATE.payment, notIndexedOutputFixture());
        const el = await renderedCheckout(SEPARATE);
        await pickOnlyCoin(el, 'mint-consents');
        return el;
      }

      const intro = 'The coin paying for this inscription could not be checked for what sits on the sat '
        + 'the new inscription goes onto. Confirm it below to use this coin.';

      it('one unticked checkbox, labelled with the SDK\'s statements, under the SDK\'s intro line, above Mint', async () => {
        const el = await pickedUnchecked();

        const consents = el.querySelector('[data-testid="mint-consents"]');
        const introLine = el.querySelector('[data-testid="mint-consent-intro"]');
        const box = el.querySelector<HTMLInputElement>('[data-testid="mint-consent-input-0"]');
        const button = mintButton(el);
        expect(consents).not.toBeNull();
        expect(introLine).not.toBeNull();
        expect(box).not.toBeNull();
        expect(button).not.toBeNull();
        if (!consents || !introLine || !box || !button) return;

        expect(lineText(introLine)).toBe(intro);
        expect(checkboxes(el)).toEqual([box]);
        expect(box.checked).toBe(false);
        const statements = [...consents.querySelectorAll('[data-testid="mint-consent-statement"]')].map(lineText);
        expect(statements).toEqual([
          'I know that the contents of this coin could not be checked, and whatever is on it goes to an address '
          + `that is not yours (${environment.haushoppeTipAddress}) and the miner as fee, where it is lost.`,
        ]);
        expect(statements).toEqual(rendered?.component.consentRequests()[0]?.statements.map((t) => t.replace(/\s+/g, ' ')));
        // The label belongs to the box: a click on the words ticks it.
        expect(box.closest('.form-check')?.querySelector(`label[for="${box.id}"]`)).not.toBeNull();
        // The intro is the one refusal sentence shown; no second one competes with it.
        expect(el.querySelector('[data-testid="mint-refusal"]')).toBeNull();
        expect(before(introLine, box)).toBe(true);
        expect(before(consents, button)).toBe(true);
        expect(button.disabled).toBe(true);
      });

      it('Mint follows the box: enabled once ticked, disabled again once unticked', async () => {
        const el = await pickedUnchecked();
        const box = el.querySelector<HTMLInputElement>('[data-testid="mint-consent-input-0"]');
        expect(box).not.toBeNull();
        if (!box) return;

        box.click();
        await vi.waitFor(() => {
          TestBed.tick();
          if (mintButton(el)?.disabled !== false) throw new Error('Mint still disabled after the tick');
        }, { timeout: 10_000, interval: 50 });
        expect(box.checked).toBe(true);

        box.click();
        await vi.waitFor(() => {
          TestBed.tick();
          if (mintButton(el)?.disabled !== true) throw new Error('Mint still enabled after the untick');
        }, { timeout: 10_000, interval: 50 });
        expect(box.checked).toBe(false);
      });

      it('a box ticked for one coin is dropped once another coin is picked, so coming back asks again', async () => {
        const other = electrsConfirmedUtxoFixture({ txid: 'e'.repeat(64), vout: 0, value: 40_000 });
        stubNetwork(SEPARATE.payment, {
          [outpoint(COIN)]: notIndexedOutputFixture(),
          [outpoint(other)]: notIndexedOutputFixture(),
        }, [COIN, other]);
        const el = await renderedCheckout(SEPARATE);
        const component = rendered?.component;
        expect(component).toBeDefined();
        if (!component) return;

        const pick = async (op: string) => {
          const radio = el.querySelector(`[data-outpoint="${op}"]`)
            ?.querySelector<HTMLInputElement>('[data-testid^="mint-expert-pick-"]');
          expect(radio).toBeDefined();
          radio?.click();
          await vi.waitFor(() => {
            TestBed.tick();
            if (component.effectiveFundingUtxo() !== null) throw new Error('a refused pick resolves no coin');
            const req = component.consentRequests()[0];
            if (req?.outpoint !== op || !el.querySelector('[data-testid="mint-consent-input-0"]')) {
              throw new Error(`no request for ${op} yet`);
            }
          }, { timeout: 10_000, interval: 50 });
          return component.consentRequests()[0]?.token;
        };
        const tick = async () => {
          el.querySelector<HTMLInputElement>('[data-testid="mint-consent-input-0"]')?.click();
          await vi.waitFor(() => {
            TestBed.tick();
            if (mintButton(el)?.disabled !== false) throw new Error('Mint still disabled after the tick');
          }, { timeout: 10_000, interval: 50 });
        };

        const first = await pick(outpoint(COIN));
        await tick();
        const second = await pick(outpoint(other));
        expect(second).not.toBe(first);
        expect(el.querySelector<HTMLInputElement>('[data-testid="mint-consent-input-0"]')?.checked).toBe(false);
        expect(mintButton(el)?.disabled).toBe(true);

        const again = await pick(outpoint(COIN));
        expect(again).toBe(first);
        expect(el.querySelector<HTMLInputElement>('[data-testid="mint-consent-input-0"]')?.checked).toBe(false);
        expect(mintButton(el)?.disabled).toBe(true);
      });

      it.each([
        ['disconnected and connected again', [null, 'same'], true],
        ['disconnected and connected again before the price is there', [null, 'same'], false],
        ['another account and back', ['other', 'same'], true],
        ['another account and back before the price is there', ['other', 'same'], false],
      ] as const)('a box ticked before the wallet is %s is empty afterwards, and Mint asks for it again', async (_, steps, settles) => {
        const el = await pickedUnchecked();
        const component = rendered!.component;
        const wallets = TestBed.inject(WalletService);
        const before = wallets.connectedWallet$.value!;
        const token = component.consentRequests()[0].token;
        await tickOnlyConsent(el);
        await vi.waitFor(() => { TestBed.tick(); expect(mintButton(el)?.disabled).toBe(false); }, { timeout: 10_000, interval: 50 });

        const given = vi.spyOn(InscribeMintOrchestrator.prototype, 'setAssetConsents');
        for (const step of steps) {
          wallets.connectedWallet$.next(step === null ? null : step === 'same' ? before
            : { ...before, ordinalsAddress: ONE_ADDRESS.payment, paymentAddress: ONE_ADDRESS.payment });
          TestBed.tick();
          if (!settles) continue;
          await new Promise((done) => { setTimeout(done, 50); });
          TestBed.tick();
        }
        await vi.waitFor(() => { TestBed.tick(); expect([component.walletReady(), component.fundingScanning(), component.priceChecking()]).toEqual([true, false, false]); }, { timeout: 10_000, interval: 50 });
        if (component.consentRequests().length === 0) await pickOnlyCoin(el, 'mint-consents');
        expect(component.consentRequests().map((r) => r.token)).toEqual([token]);
        expect([...component.consentTicks()]).toEqual([]);
        expect(checkboxes(el).map((b) => b.checked)).toEqual([false]);
        expect(given.mock.lastCall).toEqual([[]]);
        expect(mintButton(el)?.disabled).toBe(true);
      });

      it('while the preview for another coin is computing, Mint is off although the box is still ticked, and a click asks no wallet', async () => {
        const other = electrsConfirmedUtxoFixture({ txid: 'e'.repeat(64), vout: 0, value: 40_000 });
        stubNetwork(SEPARATE.payment, {
          [outpoint(COIN)]: notIndexedOutputFixture(),
          [outpoint(other)]: notIndexedOutputFixture(),
        }, [COIN, other]);
        const el = await renderedCheckout(SEPARATE);
        const component = rendered!.component;
        const pick = (coin: TxnOutput) => el.querySelector<HTMLInputElement>(`[data-outpoint="${outpoint(coin)}"] [data-testid^="mint-expert-pick-"]`)!.click();
        pick(COIN);
        await tickOnlyConsent(el);
        await vi.waitFor(() => { TestBed.tick(); expect(mintButton(el)?.disabled).toBe(false); }, { timeout: 10_000, interval: 50 });
        const ticked = [...component.consentTicks()];
        expect(ticked).toHaveLength(1);

        // The next look at a coin takes until the test lets it go on.
        const answers = globalThis.fetch;
        let goOn: () => void = () => undefined;
        const held = new Promise<void>((done) => { goOn = done; });
        const waiting: string[] = [];
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          waiting.push(String(input));
          await held;
          return answers(input, init);
        });
        const open = TestBed.inject(NgbModal).open;
        const sdkMint = vi.spyOn(InscribeMintOrchestrator.prototype, 'mint');
        pick(other);
        await vi.waitFor(() => { TestBed.tick(); expect(waiting.length).toBeGreaterThan(0); }, { timeout: 10_000, interval: 10 });
        expect([component.priceChecking(), [...component.consentTicks()]]).toEqual([true, ticked]);
        expect(mintButton(el)?.disabled).toBe(true);
        mintButton(el)!.click();
        await component.mint();
        expect(sdkMint).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();

        goOn();
        await vi.waitFor(() => { TestBed.tick(); expect(component.consentRequests().map((q) => q.outpoint)).toEqual([outpoint(other)]); }, { timeout: 10_000, interval: 50 });
        expect(checkboxes(el).map((b) => b.checked)).toEqual([false]);
        expect(mintButton(el)?.disabled).toBe(true);
        expect(open).not.toHaveBeenCalled();
      });

      it('"Choose another coin" drops the pick and opens the coin list', async () => {
        const el = await pickedUnchecked();
        el.querySelector<HTMLButtonElement>('[data-testid="mint-consent-choose"]')?.click();
        await vi.waitFor(() => {
          TestBed.tick();
          if (el.querySelector('[data-testid="mint-consents"]')) throw new Error('request still open');
          if (!el.querySelector('[data-testid="mint-coin-list"]')) throw new Error('coin list not open');
        }, { timeout: 10_000, interval: 50 });

        expect(rendered?.component.effectiveFundingUtxo()).toBeNull();
        expect(mintButton(el)?.disabled).toBe(true);
      });
    });
  });
});
