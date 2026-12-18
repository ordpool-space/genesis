/**
 * @test-kind unit
 * Real:   StartComponent RENDERED through TestBed (its template, the coin cards, the notice block,
 *         FundingExpertRequired, AssetLineText), its own InscribeMintOrchestrator, Cat21Service,
 *         UtxoContentScanner and WalletService (ordpool-sdk, constructed as in app.config.ts)
 * Faked:  fetch -> the esplora UTXO list (electrsConfirmedUtxoFixture, ordpool-sdk/testing), the
 *         fee estimate (preciseFeesFixture, ordpool-sdk/testing), both ord `/output` answers per
 *         coin (inscribedOutputFixture, catOutputFixture, runeOutputFixture, rareSatOutputFixture,
 *         cleanOutputFixture, ordpool-sdk) and cat21-ord's cat number; WalletService storage ->
 *         an in-memory map holding a persisted watch-only identity; environment -> the real one
 *         with loopback hosts, a regtest network and tip, and no cubes index or archive
 *         (vi.mock spreading vi.importActual); SideImageProbeService -> every side renders;
 *         HttpClient -> HttpTestingController, nothing answered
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
 *         coin that covers is spent silently.
 *         LOAD-BEARING: the sibling specs read the component's view model (noticeView,
 *         expertNoticeView), so deleting the notice block or the <app-funding-expert-required>
 *         element from start.component.html leaves them green. This spec is the one that turns
 *         red then; do not drop it as a duplicate.
 */
// NgbPagination translates its labels through $localize, which the app's polyfills load.
import '@angular/localize/init';
import { Input, Output, provideZonelessChangeDetection, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
  catOutputFixture,
  cat21OrdKeyOfCat,
  cleanOutputFixture,
  getDummyKeypair,
  inscribedOutputFixture,
  KnownOrdinalWalletType,
  LAST_CONNECTED_WALLET,
  Network,
  notIndexedOutputFixture,
  OutputFixture,
  parseCatId,
  rareSatOutputFixture,
  runeOutputFixture,
  toScureNetwork,
  TxnOutput,
  UtxoContentScanner,
  WalletService,
} from 'ordpool-sdk';
import { electrsConfirmedUtxoFixture, preciseFeesFixture } from 'ordpool-sdk/testing';
import { hex } from '@scure/base';

import { environment } from '../../environments/environment';
import { bitcoinNetwork, cat21Config } from '../shared/sdk-tokens';
import { CubePreviewComponent } from '../layout/cube-preview/cube-preview.component';
import { CubePreviewTitleComponent } from '../layout/cube-preview/cube-preview-title.component';
import { InscriptionListItemComponent } from '../layout/inscription-list-item/inscription-list-item.component';
import { ToggleIframeDirective } from '../layout/toggle-iframe.directive';
import { AssetLineText } from './asset-line-text';
import { CoinCard } from './coin-card';
import { FundingDroppedSelection } from './funding-dropped-selection';
import { FundingExpertRequired } from './funding-expert-required';
import { MintError } from './mint-error';
import { SideImageProbeService } from './side-image-probe.service';
import { StartComponent } from './start.component';

const dummy = getDummyKeypair(toScureNetwork(Network.Regtest));
/** Watch-only identity with a SEPARATE payment address. */
const SEPARATE = { ordinals: dummy.addressP2TR, payment: dummy.addressP2WPKH };
/** Watch-only identity that keeps ordinals and spending money on ONE address. */
const ONE_ADDRESS = { ordinals: dummy.addressP2TR, payment: dummy.addressP2TR };

/** The wallet's only coin; it covers the mint at the spec's fee rate. */
const COIN: TxnOutput = electrsConfirmedUtxoFixture({ txid: 'c'.repeat(64), vout: 0, value: 40_000 });
const outpoint = (u: TxnOutput) => `${u.txid}:${u.vout}`;

const INSCRIPTION = `${'1'.repeat(64)}i0`;
const CAT = parseCatId('3'.repeat(64));
const CAT_NUMBER = 4242;
const VALID_SIDE = `${'a'.repeat(64)}i0`;

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/**
 * The network as the SDK sees it: the wallet's coins at the payment address
 * (by default the one `COIN`), the fee estimate, both ord `/output` answers for
 * each coin and cat21-ord's cat number. `content` is one answer for `COIN`, or
 * one per outpoint. Anything else fails loudly rather than hanging.
 */
function stubNetwork(payment: string, content: OutputFixture | Record<string, OutputFixture>, coins: TxnOutput[] = [COIN]): void {
  const byOutpoint: Record<string, OutputFixture> = 'ord' in content && 'cat21Ord' in content
    ? { [outpoint(COIN)]: content as OutputFixture }
    : content as Record<string, OutputFixture>;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${environment.mempoolApiUrl}/api/address/${payment}/utxo`) return json(coins);
    if (url === `${environment.mempoolApiUrl}/api/v1/fees/precise`) return json(preciseFeesFixture());
    if (url === `${environment.cat21OrdApiUrl}/inscription/${cat21OrdKeyOfCat(CAT)}`) {
      return json({ id: cat21OrdKeyOfCat(CAT), number: CAT_NUMBER });
    }
    for (const [op, answer] of Object.entries(byOutpoint)) {
      if (url === `${environment.ordApiUrl}/output/${op}`) return json(answer.ord);
      if (url === `${environment.cat21OrdApiUrl}/output/${op}`) return json(answer.cat21Ord);
    }
    throw new Error(`unexpected request in spec: ${url}`);
  }));
}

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

/** The component's protected members this spec drives. */
interface StartDriver {
  fundingScanning(): boolean;
  walletReady(): boolean;
  priceChecking(): boolean;
  effectiveFundingUtxo(): TxnOutput | null;
  fundingExpertRequired(): boolean;
  startCheckout(): void;
  mintFormData: { update(fn: (v: Record<string, unknown>) => Record<string, unknown>): void };
}

/**
 * The real StartComponent rendered the way the app renders it, with a restored
 * watch-only wallet, the six sides filled, the checkout opened and the content
 * scan settled.
 */
async function renderedCheckout(
  identity: { ordinals: string; payment: string },
  rarePalindromes: 'on' | 'off' = 'off',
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
      { provide: Cat21Service, useFactory: () => new Cat21Service(config, Network.Regtest) },
      { provide: UtxoContentScanner, useFactory: () => new UtxoContentScanner(config) },
      { provide: WalletService, useFactory: () => new WalletService({ storage: storageWith(identity), network: Network.Regtest }) },
      {
        provide: SideImageProbeService,
        useValue: { probe: (ids: readonly string[]) => of(Object.fromEntries(ids.map((id) => [id, 'ok']))) },
      },
    ],
  });
  const fixture: ComponentFixture<StartComponent> = TestBed.createComponent(StartComponent);
  const component = fixture.componentInstance as unknown as StartDriver;
  component.mintFormData.update((v) => ({
    ...v,
    inscriptionId1: VALID_SIDE, inscriptionId2: VALID_SIDE, inscriptionId3: VALID_SIDE,
    inscriptionId4: VALID_SIDE, inscriptionId5: VALID_SIDE, inscriptionId6: VALID_SIDE,
    feeRate: 10,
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
    // Settled: either a coin resolved for the spend, or the SDK blocked on purpose.
    if (component.effectiveFundingUtxo() === null && !component.fundingExpertRequired()) {
      throw new Error('funding not resolved yet');
    }
    if (!el.querySelector('[data-testid="mint-btn"]')) throw new Error('no Mint button yet');
  }, { timeout: 20_000, interval: 50 });
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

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
    [AssetLineText.prototype, 'line', true],
    [CoinCard.prototype, 'view', true],
    [CoinCard.prototype, 'index', true],
    [CoinCard.prototype, 'bucket', true],
    [FundingDroppedSelection.prototype, 'dropped', true],
    [FundingExpertRequired.prototype, 'view', true],
    [FundingExpertRequired.prototype, 'cause', true],
    [MintError.prototype, 'userMessage', true],
    [MintError.prototype, 'errorMessage', true],
    [MintError.prototype, 'failureCode', false],
  ];
  for (const [proto, name, required, alias] of signalInputs) {
    Input({ isSignal: true, alias: alias ?? name, required } as never)(proto, name);
  }
  // `output()` likewise: without this the parent's `(pick)` listens for a DOM event nobody fires.
  const outputs: [object, string][] = [
    [CoinCard.prototype, 'pick'],
    [CoinCard.prototype, 'scan'],
    [FundingExpertRequired.prototype, 'chooseCoin'],
  ];
  for (const [proto, name] of outputs) {
    Output(name)(proto, name);
  }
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
    vi.unstubAllGlobals();
  });

  describe('a wallet with a separate payment address: a notice, and Mint stays enabled', () => {
    const cases: { name: string; content: () => OutputFixture; names: (lines: Element[]) => void }[] = [
      {
        name: 'an inscription, by its id',
        content: () => inscribedOutputFixture(INSCRIPTION),
        names: (lines) => expect(lines.map((l) => l.getAttribute('title'))).toEqual([INSCRIPTION]),
      },
      {
        name: 'a cat, by its number',
        content: () => catOutputFixture(CAT),
        names: (lines) => expect(lines.map(lineText)).toEqual([`Cat #${CAT_NUMBER}`]),
      },
      {
        name: 'a rune, by its name and the amount on this coin',
        content: () => runeOutputFixture(),
        // The captured regtest rune: 1000.00 ORDPOOL•PSNYYLKJ, symbol '@', printed as ord prints a pile.
        names: (lines) => expect(lines.map(lineText)).toEqual(['Rune ORDPOOL•PSNYYLKJ 1000 @']),
      },
      {
        name: 'a rare sat, by the block it opens',
        content: () => rareSatOutputFixture(),
        // The captured coin opens on the first sat of block 2016, a difficulty adjustment.
        names: (lines) => expect(lines.map(lineText)).toEqual(['Rare sat from block 2016']),
      },
    ];

    for (const c of cases) {
      it(`names ${c.name}`, async () => {
        stubNetwork(SEPARATE.payment, c.content());
        const el = await renderedCheckout(SEPARATE);

        const notice = el.querySelector('[data-testid="mint-asset-notice"]');
        const button = mintButton(el);
        expect(notice).not.toBeNull();
        expect(button).not.toBeNull();
        if (!notice || !button) return;
        expect(lineText(notice.querySelector('[data-testid="mint-asset-notice-heading"]') ?? notice))
          .toBe('This payment uses a coin that carries assets');
        c.names([...notice.querySelectorAll('[data-testid="mint-asset-notice-item"]')]);
        expect(before(notice, button)).toBe(true);
        expect(button.disabled).toBe(false);
        expect(el.querySelector('[data-testid="mint-expert-required"]')).toBeNull();
      });
    }
  });

  it('a wallet with one address for everything: the warning names the inscription, and Mint is disabled', async () => {
    stubNetwork(ONE_ADDRESS.payment, inscribedOutputFixture(INSCRIPTION));
    const el = await renderedCheckout(ONE_ADDRESS);

    const warning = el.querySelector('[data-testid="mint-expert-required"]');
    const button = mintButton(el);
    expect(warning).not.toBeNull();
    expect(button).not.toBeNull();
    if (!warning || !button) return;
    expect(lineText(warning.querySelector('[data-testid="mint-expert-required-heading"]') ?? warning))
      .toBe('This payment uses a coin that carries assets');
    expect([...warning.querySelectorAll('[title]')].map((l) => l.getAttribute('title'))).toEqual([INSCRIPTION]);
    expect(before(warning, button)).toBe(true);
    expect(button.disabled).toBe(true);
  });

  it('a coin whose content could not be checked, picked explicitly: the notice says so above Mint', async () => {
    stubNetwork(SEPARATE.payment, notIndexedOutputFixture());
    const el = await renderedCheckout(SEPARATE);

    // Unknown content blocks on every wallet layout until the reader decides.
    expect(mintButton(el)?.disabled).toBe(true);
    const radio = el.querySelector<HTMLInputElement>('[data-testid="mint-expert-pick-0"]');
    expect(radio).not.toBeNull();
    radio?.click();
    const notice = await vi.waitFor(() => {
      TestBed.tick();
      const found = el.querySelector('[data-testid="mint-asset-notice"]');
      if (!found) throw new Error('no notice after the pick');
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
    const items = [...notice.querySelectorAll('[data-testid="mint-asset-notice-item"]')];
    expect(items.map(lineText)).toEqual(['Uncommon sat from block 1', 'Uncommon sat from block 2']);
    expect(items.map((i) => i.getAttribute('href')?.replace(/^.*(\/sat\/)/, '$1'))).toEqual(['/sat/5000000000', '/sat/10000000000']);
    expect(before(notice, button)).toBe(true);
    expect(button.disabled).toBe(false);
  });

  describe('a coin with a found inscription whose full ord could not say about runes (runes: null)', () => {
    /** The captured inscription answer with the rune index's answer missing: content only partly known. */
    function partlyChecked(): OutputFixture {
      const f = inscribedOutputFixture(INSCRIPTION);
      return { ord: { ...f.ord, runes: null } as unknown as OutputFixture['ord'], cat21Ord: f.cat21Ord };
    }
    const INCOMPLETE = 'Other content on this coin could not be checked';

    it('is not spent on its own: Mint is disabled and its card names the inscription and what stays unknown', async () => {
      stubNetwork(SEPARATE.payment, partlyChecked());
      const el = await renderedCheckout(SEPARATE);

      expect(mintButton(el)?.disabled).toBe(true);
      expect(el.querySelector('[data-testid="mint-asset-notice"]')).toBeNull();
      const card = el.querySelector('[data-testid="mint-expert-details"]');
      expect(card?.querySelector(`[title="${INSCRIPTION}"]`)).not.toBeNull();
      expect(lineText(card ?? el)).toContain(INCOMPLETE);
    });

    it('picked explicitly: the notice says it could not be checked, names the inscription and the unknown rest, above Mint', async () => {
      stubNetwork(SEPARATE.payment, partlyChecked());
      const el = await renderedCheckout(SEPARATE);
      el.querySelector<HTMLInputElement>('[data-testid="mint-expert-pick-0"]')?.click();
      const notice = await vi.waitFor(() => {
        TestBed.tick();
        const found = el.querySelector('[data-testid="mint-asset-notice"]');
        if (!found) throw new Error('no notice after the pick');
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
    stubNetwork(ONE_ADDRESS.payment, {
      [outpoint(small)]: inscribedOutputFixture(`${'4'.repeat(64)}i0`),
      [outpoint(big)]: inscribedOutputFixture(`${'5'.repeat(64)}i0`),
      [outpoint(mid)]: inscribedOutputFixture(`${'6'.repeat(64)}i0`),
    }, [small, big, mid]);
    const el = await renderedCheckout(ONE_ADDRESS);

    const values = [0, 1, 2].map((i) => lineText(el.querySelector(`[data-testid="mint-row-value-${i}"]`) ?? el));
    expect(values).toEqual(['300 000 sat', '100 000 sat', '40 000 sat']);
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
      stubNetwork(SEPARATE.payment, inscribedOutputFixture(INSCRIPTION));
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
});
