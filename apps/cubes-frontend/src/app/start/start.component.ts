import { DatePipe, NgTemplateOutlet, SlicePipe } from '@angular/common';
import { Component, computed, DestroyRef, effect, inject, input, signal, TemplateRef, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { form, max, min, pattern, required, schema, FormField } from '@angular/forms/signals';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NgbModal, NgbModalRef, NgbPagination } from '@ng-bootstrap/ng-bootstrap';
import {
  AUTO_SCAN_MAX_VALUE_SAT,
  BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE,
  Cat21Service,
  coinCardView,
  CoinCardView,
  COIN_LIST_ARIA_LABEL,
  CONNECT_PANEL_HEADING,
  fundingNoticeView,
  isConsentRefusalCode,
  FundingNoticeView,
  InscribeMintOrchestrator,
  InscribePreview,
  InscribeInputError,
  InscribeRevealPendingError,
  type SignedInscribePair,
  isFundingSelectionChangedError,
  isRelayableFeeRate,
  outpointKey,
  shortenIdentifier,
  toAssetDetail,
  InscribeSnapshot,
  InscribeUtxoSimulation,
  InscribeWalletContext,
  COST_LINE_LABELS,
  FEE_TIER_LABELS,
  FeeTierLabel,
  feeTierMarkerPosition,
  matchFeeTiers,
  LEDGER_LABELS,
  Network,
  SimulateInscribeFeesResult,
  TxnOutput,
  UtxoContentScanner,
  UtxoScanBucket,
  UtxoScanState,
  WalletService,
  bucketOf,
  ExpertRequiredCause,
  expertRequiredCause,
  expertRequiredListDetails,
  type ToldSentence,
  formatFiatAmount,
  formatSatAmount,
  formatSats,
  formatSatsWithUsd,
  feeRateInputError,
  FEE_RATE_INPUT_MAX_SAT_PER_VBYTE,
  formatFeeRateInput,
  parseFeeRateInput,
  getAddressNetwork,
  singleAddressCaveat,
  usesSingleAddress,
  validateInscribeOperation,
  walletWaiting$,
} from 'ordpool-sdk';
import { catchError, debounceTime, finalize, firstValueFrom, Observable, of } from 'rxjs';

import { environment } from '../../environments/environment';
import { yearsOnChainLabel } from './years-on-chain';
import { CubePreviewComponent } from '../layout/cube-preview/cube-preview.component';
import { CubePreviewTitleComponent } from '../layout/cube-preview/cube-preview-title.component';
import { InscriptionListItemComponent } from '../layout/inscription-list-item/inscription-list-item.component';
import { ToggleIframeDirective } from '../layout/toggle-iframe.directive';
import { ShortIdPipe } from '../layout/short-id.pipe';
import { getCubeHtml, isCubeWarningHtml } from '../services/cube-html';
import { CubesDataService } from '../services/cubes-data/cubes-data.service';
import { cubeListQueryParams, CubeSort, toCubePage, toCubeSort } from '../services/cubes-data/cube-order';
import { CubeSuggestionService } from '../services/cubes-data/cube-suggestion.service';
import { allSidesFilled, pickSides, SIDE_KEYS, SideValues, suggestionMayReplace } from './suggestion-replaces';
import { AssetLine } from './asset-line';
import { nothingWasSent } from './nothing-was-sent';
import { MAX_PSBT_FILE_BYTES, psbtFileText, signedPsbtProblem, withoutWhitespace } from './signed-psbt';
import { RevealResend } from './reveal-resend';
import { RevealToSend, SignedRevealsService } from '../services/signed-reveals.service';
import { SentenceCounts } from './sentence-counts';
import { CoinCard } from './coin-card';
import { FundingDroppedSelection } from './funding-dropped-selection';
import { FundingExpertRequired } from './funding-expert-required';
import { ledgerRemainder } from './ledger-remainder';
import { MintError } from './mint-error';
import { RuneEtchingService } from './rune-etching.service';
import { allSidesRender, blackFaces } from './side-image-check';
import { SideImageProbeService } from './side-image-probe.service';
import { blackFacesLabel } from '../services/cubes-data/rarity-labels';
import { InscriptionLookupService } from '../services/inscription-lookup.service';
import { MintStatusService } from '../services/mint-status.service';
import { inscriptionNumberFromInput } from './inscription-number-input';
import { PastMintsService } from '../services/past-mints.service';
import { PriceService } from '../services/price.service';
import { rxResourceFixed } from '../shared/utils/rx-resource-fixed';
import { shouldIgnoreListKey } from '../shared/utils/list-key';
import { bridgeSignedPsbt } from './watch-only-sign-bridge';

/**
 * HAUS HOPPE donation address + amount: the reveal tx's optional
 * vout[1] silently tips this on every mint. No user-facing UI. Comes
 * from environment.ts so regtest e2e specs can override to a
 * bcrt1p… address that doesn't dust-reject on the local chain.
 */
const HAUSHOPPE_TIP_ADDRESS = environment.haushoppeTipAddress;
const HAUSHOPPE_TIP_SATS = environment.haushoppeTipSats;

// ord canonical inscription-id: 64 hex + `i` + non-negative integer
// without leading zeros. `i08262` etc. would 404 on lookup.
const INSCRIPTION_ID_PATTERN = /^[a-f0-9]{64}i(0|[1-9]\d*)$/;

interface MintFormData {
  inscriptionId1: string;
  inscriptionId2: string;
  inscriptionId3: string;
  inscriptionId4: string;
  inscriptionId5: string;
  inscriptionId6: string;
  title: string;
  rotationSpeedX: string;
  rotationSpeedY: string;
  colorPane: string;
  bgColor1: string;
  bgColor2: string;
  feeRate: number;
}

const INITIAL_MINT_FORM: MintFormData = {
  inscriptionId1: '',
  inscriptionId2: '',
  inscriptionId3: '',
  inscriptionId4: '',
  inscriptionId5: '',
  inscriptionId6: '',
  title: '',
  rotationSpeedX: '',
  rotationSpeedY: '',
  colorPane: '',
  bgColor1: '',
  bgColor2: '',
  feeRate: 10,
};

const mintFormSchema = schema<MintFormData>((path) => {
  required(path.inscriptionId1);
  pattern(path.inscriptionId1, INSCRIPTION_ID_PATTERN);
  required(path.inscriptionId2);
  pattern(path.inscriptionId2, INSCRIPTION_ID_PATTERN);
  required(path.inscriptionId3);
  pattern(path.inscriptionId3, INSCRIPTION_ID_PATTERN);
  required(path.inscriptionId4);
  pattern(path.inscriptionId4, INSCRIPTION_ID_PATTERN);
  required(path.inscriptionId5);
  pattern(path.inscriptionId5, INSCRIPTION_ID_PATTERN);
  required(path.inscriptionId6);
  pattern(path.inscriptionId6, INSCRIPTION_ID_PATTERN);
  required(path.feeRate);
  // Floor at Bitcoin Core's relay minimum. The SDK constant carries the sourced
  // value + version (Core `DEFAULT_MIN_RELAY_TX_FEE`, 0.1 sat/vB since v29.1);
  // below it a tx won't relay on a default-config node.
  min(path.feeRate, BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE);
  // Cap at the SDK gate's 1000 sat/vB ceiling and reject Infinity (from a
  // `1e999` input): max() flags value > 1000, and Infinity > 1000 is true.
  // NaN can't reach here (a number input yields null, caught by required
  // above); max()/min() treat NaN as valid, so this guards the fat-fingered
  // huge rate, not NaN.
  max(path.feeRate, FEE_RATE_INPUT_MAX_SAT_PER_VBYTE);
});

const INSCRIPTION_ID_FIELDS = SIDE_KEYS;

const DEFAULT_ITEMS_PER_PAGE = 12;

/** One row of the expert-panel UTXO picker. */
export interface ViableInscribeSimulation {
  utxo: TxnOutput;
  simulation: SimulateInscribeFeesResult;
  /** The SDK's per-coin cost preview (postage among it); null when it has none for this coin. */
  preview: InscribePreview | null;
  scan: UtxoScanState;
  bucket: UtxoScanBucket;
}

/**
 * A picker row, INCLUDING a coin that cannot fund at the current rate.
 *
 * Such a coin used to be filtered out of the list entirely, which reads as the
 * coin not existing. Naming the rate as the variable is the point: a reader who
 * lowers the fee rate can predict the row coming back, and a reader who cannot
 * see the row at all can predict nothing.
 */
export interface PickerRow {
  utxo: TxnOutput;
  /** Null exactly when this coin cannot fund the mint at the current rate. */
  simulation: SimulateInscribeFeesResult | null;
  scan: UtxoScanState;
  bucket: UtxoScanBucket;
}

/** The test id of each fee-strip tier, keyed by the recommendation it reads. */
const FEE_TIER_TEST_IDS: Readonly<Record<FeeTierLabel['key'], string>> = {
  economyFee: 'fee-tier-eco',
  hourFee: 'fee-tier-hour',
  halfHourFee: 'fee-tier-half',
  fastestFee: 'fee-tier-fast',
};

/** The preset buttons next to the fee-rate input: the SDK's tiers and words, slowest first. */
const FEE_TIERS = FEE_TIER_LABELS.map((tier) => ({ ...tier, testId: FEE_TIER_TEST_IDS[tier.key] }));

/** Resolve the scan state for a UTXO's outpoint, defaulting to 'not-scanned'. */
function scanForUtxo(
  scanMap: ReadonlyMap<string, UtxoScanState>,
  utxo: { txid: string; vout: number },
): UtxoScanState {
  return scanMap.get(`${utxo.txid}:${utxo.vout}`) ?? { kind: 'not-scanned' as const };
}

@Component({
  selector: 'app-start',
  templateUrl: './start.component.html',
  styleUrl: './start.component.scss',
  imports: [
    AssetLine,
    SentenceCounts,
    InscriptionListItemComponent,
    CubePreviewComponent,
    CubePreviewTitleComponent,
    ToggleIframeDirective,
    NgbPagination,
    RouterLink,
    FormField,
    DatePipe,
    NgTemplateOutlet,
    SlicePipe,
    ShortIdPipe,
    CoinCard,
    FundingDroppedSelection,
    FundingExpertRequired,
    MintError,
    RevealResend,
  ],
  host: {
    '(window:keydown)': 'onKeydown($event)',
    '(window:beforeunload)': 'askBeforeUnload($event)',
  },
})
export class StartComponent {
  /** Route param on `/mint/:collectionSymbol`: bound via
   *  `withComponentInputBinding()`. Absent on the plain `/` route,
   *  so default to '' (any collection). */
  readonly collectionSymbol = input<string>('');

  protected readonly walletService = inject(WalletService);
  protected readonly pastMints = inject(PastMintsService);
  private readonly cat21 = inject(Cat21Service);
  private readonly scanner = inject(UtxoContentScanner);
  private readonly runeEtchings = inject(RuneEtchingService);
  private readonly cubesData = inject(CubesDataService);
  private readonly cubeSuggestionService = inject(CubeSuggestionService);
  private readonly inscriptionLookup = inject(InscriptionLookupService);
  protected readonly mintStatus = inject(MintStatusService);
  private readonly priceService = inject(PriceService);

  /** Witness-capable preview base (ordpool-backend) for the success panel +
   *  "My cubes": renders a cube from the mempool before it confirms. */
  protected readonly ownPreviewIframe = environment.ownPreviewIframe;
  private readonly destroyRef = inject(DestroyRef);
  private readonly modalService = inject(NgbModal);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly signedReveals = inject(SignedRevealsService);

  /**
   * Where commit and reveal go out: stored in this browser first, then sent. A
   * reveal resend sends the same signed reveal over the same transport.
   */
  private readonly transport = this.signedReveals.transport;

  /** Instead of the SDK's sentence when the browser would not store the signed pair. */
  protected readonly notStored = 'Your browser could not save the second transaction, so nothing was sent. '
    + 'Free up storage for this site or leave private browsing, then try again.';

  /**
   * The last mint's payment, where it may be out although this page did not
   * send it: the node refused it, perhaps because the network has it already
   * (`refused`), or did not answer the check (`unchecked`). `absent` once the
   * network answers that it does not know an unchecked one, `settled` once its
   * reveal has followed or the node has refused that; the box for the reveal
   * says the rest.
   */
  protected readonly openPayment = signal<{ commitTxId: string; state: 'refused' | 'unchecked' | 'absent' | 'settled' } | null>(null);

  /** Instead of the SDK's sentence, which says that nothing was sent. */
  protected readonly openPaymentText = computed(() => {
    const stored = this.signedReveals.unstored().length === 0;
    switch (this.openPayment()?.state) {
      case 'refused': return stored
        ? 'The network may already have this payment. We kept the second transaction and send it as soon as we find the payment. '
          + 'Keep this page open or come back in this browser.'
        : 'The network may already have this payment. Your browser could not save the second transaction, so keep this page open. '
          + 'We send it as soon as we find the payment.';
      case 'unchecked': return stored
        ? 'We could not reach the network to check this payment. We kept the second transaction and look again every 30 seconds. '
          + 'Keep this page open or come back in this browser.'
        : 'We could not reach the network to check this payment. Your browser could not save the second transaction, so keep this page open. '
          + 'We look again every 30 seconds.';
      case 'absent': return 'Nothing was sent. You can mint again.';
      default: return null;
    }
  });

  /**
   * Where a running mint stands: the wallet is asked, or the signed pair is
   * being sent. The page cannot take back an open wallet request, so until the
   * mint has settled nothing here closes the checkout or leaves the page.
   */
  protected readonly mintStep = signal<'idle' | 'wallet' | 'sending'>('idle');
  protected readonly mintRunning = computed(() => this.mintStep() !== 'idle');
  /**
   * The last mint failed before anything was sent, a request rejected in the
   * wallet above all, or a signed pair no node took (`nothingWasSent`), so the
   * next click cannot pay twice and Mint stays available. After any other
   * failure once sending has begun, the payment may be out and Mint stays off.
   */
  private readonly stoppedBeforeSending = signal(false);

  /**
   * The SDK's framework-agnostic inscribe orchestrator (plain class, no
   * Angular). We construct it with our I/O ports and mirror its snapshot into
   * a signal; the SDK owns the select -> fee -> build -> sign -> broadcast flow.
   * `UtxoContentScanner` implements `ContentScanPort`, so it IS the scan port:
   * its `classify` names what a scan found and rejects when the content is
   * unknown (scan failed), which the SDK buckets as `failed` and never
   * auto-spends. It reuses the scanner's dedup+cache, so the force-scan shares
   * the picker's per-row buckets (one scan per outpoint).
   */
  private readonly orch = new InscribeMintOrchestrator({
    getUtxos: (address) => firstValueFrom(this.cat21.getUtxos(address)),
    scan: this.scanner,
    // Where each inscription and cat sits on a coin the inscribe spends, the
    // funding coin included: the cube lands on that coin's first sat. The
    // scanner implements that read too. What lands there and stays the
    // wallet's own comes back as `landingInfo`; what would leave it, or what
    // could not be read, as `assetConsentRequests` to confirm.
    catUtxoContent: this.scanner,
    // Commit and reveal go out as one package, dry-run first (SDK rule).
    // The SDK collects every signature before the first of these calls, so the
    // dry run is the moment the wallet has answered and sending begins.
    transport: {
      ...this.transport,
      testPackage: (hexes) => {
        if (this.mintStep() === 'wallet') this.mintStep.set('sending');
        return this.transport.testPackage(hexes);
      },
    },
    network: this.deriveNetwork(),
    // How hard to stand in the way when only an asset-bearing coin can fund the
    // mint. 'derive' reads it off the connected wallet's own addresses: a wallet
    // that keeps payments separate from ordinals gets a NOTICE and proceeds,
    // a wallet using one address for everything gets a WARNING and is blocked
    // until the reader picks a coin explicitly, because there the assets and the
    // spending money share a lane. Opting in rather than defaulting, because
    // omitting it blocks everyone, and deriving it here is the only form that
    // cannot go stale: no wallet-name list to rot when a wallet changes model.
    fundingTopology: 'derive',
  });
  private readonly snap = signal<InscribeSnapshot>(this.orch.getSnapshot());

  protected readonly autoScanThreshold = AUTO_SCAN_MAX_VALUE_SAT;
  protected readonly feeTiers = FEE_TIERS;
  /** Keys of the six inscription-id form fields, in cube-side order. */
  protected readonly sideKeys = INSCRIPTION_ID_FIELDS;

  // ---------- Async resources ----------

  /** Cursor over the ordinal-cubes-index: one static JSON blob. */
  protected readonly cursorResource = rxResourceFixed({
    stream: () => this.cubesData.getCursor(),
  });

  /**
   * BTC/USD price for the cost readouts. Null on error / regtest.
   * The `priceRefreshTick` params dep drives a 5-minute refetch, so
   * an all-day-tab keeps a fresh rate and a transient first-fetch
   * null clears on the next tick instead of hiding the USD suffix
   * for the whole session.
   */
  private readonly priceRefreshTick = signal(0);
  protected readonly btcUsdResource = rxResourceFixed({
    params: () => ({ tick: this.priceRefreshTick() }),
    stream: () => this.priceService.getBtcUsd(),
  });

  /**
   * The list's order and page live in the query string (`?sort=newest&page=3`),
   * bound to these inputs by `withComponentInputBinding()`, so a view is a
   * link, Back returns to it, and a reload keeps it. Both parsers tolerate a
   * missing or nonsensical value; the default view carries no parameters at
   * all. `SmartScrollService` keeps these navigations from scrolling the page.
   */
  // The alias IS the contract: withComponentInputBinding maps these to the
  // query parameters ?sort= and ?page=, so the name is the URL's, not ours.
  /* eslint-disable-next-line @angular-eslint/no-input-rename */
  readonly sortParam = input<string | undefined>(undefined, { alias: 'sort' });
  /* eslint-disable-next-line @angular-eslint/no-input-rename */
  readonly pageParam = input<string | undefined>(undefined, { alias: 'page' });

  protected readonly cubeSort = computed(() => toCubeSort(this.sortParam()));
  protected readonly currentPage = computed(() => toCubePage(this.pageParam()));
  protected readonly itemsPerPage = signal(DEFAULT_ITEMS_PER_PAGE);

  protected readonly inscriptionsResource = rxResourceFixed({
    params: () => ({ itemsPerPage: this.itemsPerPage(), page: this.currentPage(), sort: this.cubeSort() }),
    stream: ({ params }) => this.cubesData.getInscriptions(params.itemsPerPage, params.page, params.sort),
  });

  /** Switches the list order and returns to its first page. */
  setSort(sort: CubeSort): void {
    if (sort === this.cubeSort()) return;
    this.goToList(sort, 1);
  }

  /**
   * Writes order + page into the URL, keeping every other query parameter.
   *
   * `replaceUrl` for key-repeat paging: holding an arrow key fires at the
   * operating system's repeat rate, and one history entry per page would mean
   * one Back press per page to get out of the list. A click is a deliberate
   * step and keeps its entry.
   */
  private goToList(sort: CubeSort, page: number, replaceUrl = false): void {
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: cubeListQueryParams(sort, page),
      queryParamsHandling: 'merge',
      replaceUrl,
    });
  }

  /** Fresh cube suggestion: reactive on the route param (`/mint/:sym`).
   *  Reloading via `.reload()` gets a new pick from the same
   *  collection. */
  protected readonly suggestionResource = rxResourceFixed({
    params: () => ({ collection: this.collectionSymbol() }),
    stream: ({ params }) => this.cubeSuggestionService.getCubeSuggestion(params.collection),
  });

  /** "Two" / "Three" / …: whole years the cubes have been on-chain,
   *  derived from the 23 June 2023 genesis so the landing copy ticks
   *  over on its own. */
  protected readonly yearsOnChain = yearsOnChainLabel();

  // ---------- Wallet + orchestrator signals ----------

  protected readonly connectedWallet = toSignal(this.walletService.connectedWallet$, { initialValue: null });

  /**
   * Connected is not the same as usable. `connectedWallet$` emits an identity
   * from two places: a fresh connect, where the extension has demonstrably
   * answered, and a restore from storage on page load, which emits
   * synchronously before the extension has necessarily injected its provider.
   * Rendering identity off the first is right; ACTING on it is not, which is
   * why the mint gate below waits for `ready` and the template offers a
   * reconnect on `unreachable` instead of leaving a user clicking at a wallet
   * that is disabled or removed.
   *
   * Watch-only is `ready` immediately and by construction: there is no provider
   * to wait for, because the signature is made outside the browser.
   */
  protected readonly walletReadiness = toSignal(this.walletService.walletReadiness$, {
    initialValue: { state: 'disconnected' as const },
  });

  /** The wallet is connected AND its provider has answered. */
  protected readonly walletReady = computed(() => this.walletReadiness().state === 'ready');

  /**
   * Drop the stored identity so the picker comes back. The provider never
   * answered, so there is nothing to disconnect FROM; this clears the restored
   * identity that is making the app look connected.
   */
  protected reconnectWallet(): void {
    this.walletService.disconnectWallet();
  }

  /** Set when the identity is known but the provider never appeared. */
  protected readonly walletUnreachable = computed(() => {
    const r = this.walletReadiness();
    return r.state === 'unreachable' ? r.reason : null;
  });

  /**
   * Single-address custody caveat. Non-null when the connected wallet hands out
   * ONE address for both payment and ordinals (UniSat, Wizz, OKX, Alby):
   * detected by comparing the two addresses actually returned (`usesSingleAddress`,
   * ground truth), never a hardcoded list. The cube then lands on an address a
   * later payment made elsewhere could spend as a fee. Cube-worded via
   * `singleAddressCaveat('cubes')`; the mechanism is the SDK's. Rendered as a
   * quiet info note beside the Mint button (a fact to know before the asset lands,
   * not a warning): no icon, no `role="alert"`, never blocking, no acknowledgement.
   */
  protected readonly custodyCaveat = computed<string | null>(() =>
    this.oneAddressWallet() ? singleAddressCaveat('cubes') : null,
  );
  /** The orchestrator's per-UTXO fee simulations, off the snapshot. */
  protected readonly simulations = computed(() => this.snap().simulations);
  protected readonly scanStates = toSignal(this.scanner.states$, {
    initialValue: new Map<string, UtxoScanState>() as ReadonlyMap<string, UtxoScanState>,
  });
  /** Live mempool fee tiers: a supporting `Cat21Service` concern, not the orchestrator's.
   *  The tiers are a convenience (the fee-rate input works without them), so a fees-endpoint
   *  failure degrades to null and the `@if (recommendedFees())` simply skips the preset
   *  buttons. Without the `catchError`, `toSignal` RE-THROWS the source error on read, and
   *  because the checkout template reads this signal, that throw takes down the whole
   *  checkout's change detection: the cost, breakdown and Mint button stop rendering. This
   *  is a money screen; a nice-to-have must degrade to absence, never to a dead screen. */
  protected readonly recommendedFees = toSignal(
    this.cat21.recommendedFees$.pipe(catchError(() => of(null))),
    { initialValue: null },
  );
  /** Orchestrator state-machine phase, off the snapshot (template branches on it). */
  protected readonly mintState = computed(() => this.snap().state);
  /** The SDK's sentence while the wallet leaves a signature request unanswered; null otherwise. */
  protected readonly walletWaiting = toSignal(walletWaiting$, { initialValue: null });
  /** The user's explicit funding pick (expert mode), off the snapshot. */
  protected readonly selectedUtxo = computed(() => this.snap().selectedUtxo);
  /**
   * The explicit pick the SDK replaced, with why (`gone`, `below-requirement`),
   * off the snapshot. `selectedUtxo` keeps recording what was asked for, so it
   * alone cannot say whether the mint still spends that coin.
   */
  protected readonly droppedSelection = computed(() => this.snap().droppedSelection);
  /** The reader picked a coin and the mint spends exactly that coin. */
  protected readonly pickHonoured = computed(() => this.selectedUtxo() !== null && this.droppedSelection() === null);
  /** What to say when nothing covers (the case, the amount, the address), the SDK's; null otherwise. */
  protected readonly insufficientFunds = computed(() => this.snap().insufficientFunds);
  /** The address "Copy address" last put on the clipboard. */
  protected readonly copiedAddress = signal<string | null>(null);
  /** Orchestrator error message + success result, off the snapshot. */
  protected readonly mintError = computed(() => this.snap().errorMessage);
  /** The same failure written for the person minting, when the SDK has one. */
  protected readonly mintUserMessage = computed(() => this.snap().userMessage);
  /** The assets behind every count in that sentence. */
  protected readonly mintUserMessageCounts = computed(() => this.snap().userMessageCounts);
  /** The SDK's code for the failure, for the console line and the error box's data attribute. */
  protected readonly mintFailureCode = computed(() => this.snap().failureCode);
  protected readonly mintSuccess = computed(() => this.snap().successResult);

  // ---------- Form ----------

  protected readonly mintFormData = signal<MintFormData>(INITIAL_MINT_FORM);
  protected readonly mintForm = form(this.mintFormData, mintFormSchema);

  protected readonly cubeDetails = computed(() => {
    const {
      inscriptionId1, inscriptionId2, inscriptionId3,
      inscriptionId4, inscriptionId5, inscriptionId6,
      feeRate: _feeRate, ...rest
    } = this.mintFormData();
    return {
      inscriptionIds: {
        inscriptionId1, inscriptionId2, inscriptionId3,
        inscriptionId4, inscriptionId5, inscriptionId6,
      },
      ...rest,
    };
  });

  /** Whether the Customize panel is open: the one place a side may be left
   *  empty on purpose, so the preview may show the numbered placeholder faces
   *  there (they say which side is which). Closed, an incomplete cube is never
   *  previewed: before the first suggestion lands, the stage is shown empty. */
  protected readonly customizeOpen = signal(false);

  /** What the preview renders: the cube once all six sides are set, or while
   *  the user is customizing; otherwise null (empty stage), so a page load or a
   *  reset never flashes the placeholder digits. */
  protected readonly previewDetails = computed(() => {
    const details = this.cubeDetails();
    return this.customizeOpen() || allSidesFilled(details.inscriptionIds) ? details : null;
  });

  /** The six sides as they were when "Craft another cube" was clicked: the
   *  suggestion answering that click may replace exactly these, nothing typed
   *  since. null when no craft is pending. */
  private craftedFrom: SideValues | null = null;

  // ---------- Side image check ----------

  private readonly sideImageProbe = inject(SideImageProbeService);

  /** The six side values in face order. */
  private readonly sideValues = computed(() => SIDE_KEYS.map((key) => this.mintFormData()[key]));

  /** The sides worth asking the browser about (set, canonical id shape), as
   *  one string so the probe re-runs only when a side actually changes. */
  private readonly probeKey = computed(() =>
    this.sideValues().filter((id) => INSCRIPTION_ID_PATTERN.test(id)).join('|'),
  );

  /**
   * Whether every side renders as an image, asked of the browser the way the
   * renderer asks it (`side-image-check.ts`). A black face makes the cube
   * cursed in the rarity score, so the mint gates wait for this. The cubes
   * index runs the same probe against the same host, so a cube that passes
   * here is not cursed for a black face there.
   */
  protected readonly sideImageResource = rxResourceFixed({
    params: () => ({ key: this.probeKey() }),
    stream: ({ params }) => this.sideImageProbe.probe(params.key ? params.key.split('|') : []),
  });

  /** 1-based faces whose side is known not to render. */
  protected readonly blackFaces = computed(() => blackFaces(this.sideValues(), this.sideImageResource.value()));

  /** The warning under the Mint button, null while every side renders. */
  protected readonly blackFacesLabel = computed(() => blackFacesLabel(this.blackFaces()));

  /** All six sides set and each decoded as an image; false while a probe is in flight. */
  protected readonly sidesRender = computed(() =>
    !this.sideImageResource.isLoading() && allSidesRender(this.sideValues(), this.sideImageResource.value()),
  );

  // ---------- Derived state ----------

  protected readonly viableRows = computed<ViableInscribeSimulation[]>(() => {
    const rows = this.simulations();
    const scanMap = this.scanStates();
    return rows
      // A viable row is one that can fund the inscription, which is exactly
      // the pair the SDK reports: not insufficient AND carrying a simulation.
      .filter((r): r is InscribeUtxoSimulation & { simulation: SimulateInscribeFeesResult } =>
        !r.insufficient && r.simulation !== null,
      )
      .sort((a, b) => b.utxo.value - a.utxo.value)
      .slice(0, 10)
      .map((r): ViableInscribeSimulation => {
        const scan = scanForUtxo(scanMap, r.utxo);
        return { utxo: r.utxo, simulation: r.simulation, preview: r.preview, scan, bucket: bucketOf(scan) };
      });
  });

  /**
   * The SDK's safe funding recommendation, as the orchestrator produced it.
   *
   * The force-scan happens in `selectFunding` underneath the orchestrator, NOT
   * in `FundingRecommendationService`: this component never constructs that
   * service, and naming it here points a reader at a class with a different
   * topology API than the one this path uses. Either way the behaviour is the
   * same and is the point: every COVERING candidate is scanned regardless of
   * size, so a large coin above the local scan threshold cannot slip through as
   * "probably clean".
   *
   * `auto` = a content-clean covering coin was auto-picked, the invisible
   * comfortable default; `asset-notice` = no clean coin covers, the
   * recommended coin's assets are NAMED and the wallet keeps a separate payment
   * address, so the mint proceeds behind a notice listing them;
   * `expert-required` = no clean coin covers and one of four causes holds
   * (`expertRequiredCause`): named assets on a one-address wallet, more assets
   * than anyone reads by name, assets the scan could not name, or content unknown because the scan failed. The SDK
   * then refuses to auto-spend and the UI surfaces the picker.
   */
  protected readonly fundingRecommendation = computed(() => this.snap().fundingRecommendation);

  /**
   * The coin that will actually fund the mint, as the SDK resolves it
   * (`resolvedFundingUtxo`, the same `resolveFundingPick` its `mint()` runs):
   * the reader's explicit pick while it still covers, else the recommendation
   * on `auto` and `asset-notice`. Null on `expert-required` without a pick: the
   * SDK still names a recommended coin there, but spending it has to be the
   * reader's explicit choice, so it is neither used nor marked as picked.
   * Read from the snapshot rather than derived here, so the coin the summary,
   * the breakdown and the Mint button describe is the coin `mint()` spends.
   */
  protected readonly effectiveFundingUtxo = computed<TxnOutput | null>(() => this.snap().resolvedFundingUtxo);

  /**
   * The coin whose card is checked: the reader's own pick, also while the SDK
   * refuses it or asks for a confirmation and so resolves no coin to spend;
   * without a pick (or once the SDK dropped it) the coin the mint spends.
   */
  private readonly pickedCoin = computed<TxnOutput | null>(() =>
    this.pickHonoured() ? this.selectedUtxo() : this.effectiveFundingUtxo());

  /** The SDK's verdict for that coin, off the snapshot. `null` before the first recompute. */
  private readonly resolvedFundingStatus = computed(() => this.snap().resolvedFundingStatus);

  /** This wallet keeps its ordinals on the same address as its spending money. */
  private readonly oneAddressWallet = computed(() => {
    const wallet = this.connectedWallet();
    return !!wallet && usesSingleAddress(wallet);
  });

  /**
   * The single value every funding reason derives from: the verdict for the
   * coin that will be spent (`resolvedFundingStatus`), which honours an
   * explicit pick, rather than `fundingRecommendation.status`, which answers
   * "what would we choose" and does not move when the reader picks another
   * coin. One source, so the Mint button and the reason beside it cannot
   * describe different coins.
   *
   * `notice` names the assets on that very coin and the mint proceeds;
   * `warning` carries the cause the SDK blocked on; `scanning` holds while the
   * content scan runs, including before the first verdict, because a reason
   * that claims to know something is worse than one that says it is looking.
   */
  private readonly fundingPanel = computed<
    | { kind: 'ready' }
    | { kind: 'notice' }
    | { kind: 'warning'; cause: ExpertRequiredCause }
    | { kind: 'insufficient' }
    | { kind: 'scanning' }
    | { kind: 'refused' }
  >(() => {
    const status = this.resolvedFundingStatus();
    switch (status) {
      case 'ready': return { kind: 'ready' };
      case 'asset-notice':
        return { kind: 'notice' };
      // The SDK always names a recommended coin here, so the cause is always
      // set; a null would mean the content is unknown, the reading that
      // promises the least.
      case 'expert-required':
        return { kind: 'warning', cause: expertRequiredCause(this.fundingRecommendation()) ?? 'unknown-content' };
      case 'insufficient': return { kind: 'insufficient' };
      case 'scanning': return { kind: 'scanning' };
      // No status beside a refusal of the coin (`actionInputRefusal`): the
      // refusal and its confirmations say why Mint is off, not a scan.
      case null: return this.snap().actionInputRefusal ? { kind: 'refused' } : { kind: 'scanning' };
      // A widened InscribeFundingStatus is a compile error here rather than a
      // missing reason on a money screen.
      default: {
        const unhandled: never = status;
        throw new Error(`unhandled funding status: ${unhandled}`);
      }
    }
  });

  /**
   * The coin being spent is not known to be clean and the mint proceeds
   * behind a notice: named assets on a separate-payment-address wallet, or a
   * coin the reader picked explicitly whose assets could not be named or whose
   * content could not be checked. The notice then says which of those it is.
   */
  protected readonly fundingAssetNotice = computed(() => this.fundingPanel().kind === 'notice');

  /**
   * The notice box for that coin, every string the SDK's (`fundingNoticeView`)
   * for the coin's own scan bucket: the heading (named assets, assets that
   * could not be named, or content that could not be checked), one line per
   * asset as its card shows them (a rune with the amount this coin holds), the
   * sentence on where the assets go, and the line on the wallet's address
   * layout. Null when there is no notice.
   *
   * Read from the coin the SDK resolved, the one that WILL be spent. Never
   * from `recommended`, which is the coin the SDK WOULD choose and stays put
   * when the reader picks another one, and never a second lookup against the
   * scanner, which answers about an outpoint rather than about the spend.
   */
  protected readonly noticeView = computed<FundingNoticeView | null>(() => {
    const panel = this.fundingPanel();
    const coin = this.snap().resolvedFundingUtxo;
    const status = this.resolvedFundingStatus();
    if (panel.kind !== 'notice' || !coin || !status) return null;
    return fundingNoticeView(
      { bucket: coin.bucket, assets: coin.assets, landingCovered: coin.landingCovered },
      {
        status,
        runeEtchingTxid: this.runeEtchingTxid,
        topology: this.oneAddressWallet() ? 'one-address-for-everything' : 'separate-payment-address',
      },
    );
  });

  /**
   * The box over a blocked mint, every string the SDK's `fundingNoticeView`
   * for the coin it recommends: its bucket and assets as the scan reported
   * them, so a coin of unchecked content reads as unchecked and one whose
   * assets the scan could not name says so. Null unless the mint is blocked.
   */
  protected readonly expertNoticeView = computed<FundingNoticeView | null>(() => {
    const cause = this.fundingExpertCause();
    const status = this.resolvedFundingStatus();
    if ((cause !== 'named-assets' && cause !== 'many-assets') || !status) return null;
    const rec = this.fundingRecommendation().recommended;
    return fundingNoticeView(
      rec ? { bucket: rec.bucket, assets: rec.assets } : { bucket: 'failed' },
      {
        status,
        runeEtchingTxid: this.runeEtchingTxid,
        topology: this.oneAddressWallet() ? 'one-address-for-everything' : 'separate-payment-address',
      },
    );
  });

  /**
   * The line over the opened coin list while the mint waits for a pick: how to
   * go on, or why no pick helps, in the SDK's words, with the assets behind a
   * count. What the coin carries is the box's and the cards' to say. Null once
   * a coin is picked: the recommendation keeps its status then, and the line
   * would still ask for the pick.
   */
  protected readonly expertListLine = computed<ToldSentence | null>(() =>
    this.fundingExpertRequired() ? expertRequiredListDetails(this.fundingRecommendation()) : null);

  /** True when the SDK blocks the mint until the reader picks a coin. Surfaces the picker. */
  protected readonly fundingExpertRequired = computed(() => this.fundingPanel().kind === 'warning');

  /** Why the mint is blocked, which picks the warning's wording. */
  protected readonly fundingExpertCause = computed<ExpertRequiredCause | null>(() => {
    const panel = this.fundingPanel();
    return panel.kind === 'warning' ? panel.cause : null;
  });

  /**
   * The content scan has not answered yet. The coins are known, what they carry
   * is not, so the panel says that instead of "send some BTC", which names a
   * cause the wallet does not have.
   */
  protected readonly fundingScanning = computed(() => this.fundingPanel().kind === 'scanning');

  /** The viable-row for the effective funding coin (manual pick or auto pick),
   *  for the cost breakdown. */
  protected readonly selectedRow = computed<ViableInscribeSimulation | null>(() => {
    const eff = this.effectiveFundingUtxo();
    if (!eff) return null;
    return this.viableRows().find(
      (r) => r.utxo.txid === eff.txid && r.utxo.vout === eff.vout,
    ) ?? null;
  });

  /** The form value the debounced sync last handed to the orchestrator (rate and cube body). */
  private readonly formSentToOrch = signal<MintFormData | null>(null);

  /**
   * The form the reader sees is the one the orchestrator holds. The form
   * reaches the orchestrator after a short debounce, so for that moment the
   * rate and the cube in the SDK are the previous ones; a click then would
   * build something the shown cost was not computed for.
   */
  protected readonly formSettled = computed(() => this.formSentToOrch() === this.mintFormData());

  /**
   * The SDK's word that the price, the coin and its requirement belong to the
   * current inputs (`previewUpToDate`). It turns false the moment the rate,
   * the content, the pick or the wallet changes, and true when the recompute
   * for them has finished; mint() refuses a stale preview in any case.
   */
  protected readonly previewUpToDate = computed(() => this.snap().previewUpToDate);

  /** The cost on the button is being worked out again: the field's rate is not the SDK's yet, or its preview is stale. */
  protected readonly priceChecking = computed(() => !this.formSettled() || !this.previewUpToDate());

  // ---------- Confirmations and landing information (SDK words) ----------

  /**
   * What the cube lands on where that stays the reader's own (a sat that
   * already carries an inscription, a cat or a rare sat), one line each:
   * information, never a warning and never a gate. Each line comes with the
   * assets behind every count in it.
   */
  protected readonly landingInfo = computed(() => this.snap().landingInfoDetails);

  /** What would leave the wallet with this mint, one checkbox each. */
  protected readonly consentRequests = computed(() => this.snap().assetConsentRequests);

  /**
   * The tokens the reader ticked. A tick holds for the request it was given
   * for: `pruneConsentTicks` drops it once a settled preview no longer carries
   * that token, so a request with a new token starts unticked. Never read
   * from storage.
   */
  protected readonly consentTicks = signal<ReadonlySet<string>>(new Set());

  /**
   * The SDK's sentence for a refusal a confirmation lifts (a funding coin
   * carrying assets the build sends out of the wallet, or a confirmation given
   * for a request that has since changed), shown neutral directly above the
   * checkboxes.
   */
  protected readonly consentIntro = computed(() => {
    const refusal = this.snap().actionInputRefusal;
    return refusal && isConsentRefusalCode(refusal.code) && this.consentRequests().length > 0
      ? { text: refusal.userMessage, counts: refusal.userMessageCounts }
      : null;
  });

  /** A refusal no checkbox can lift: its sentence is the reason the button is off. */
  protected readonly refusalReason = computed(() => {
    const refusal = this.snap().actionInputRefusal;
    return refusal !== null && this.consentRequests().length === 0
      ? { text: refusal.userMessage, counts: refusal.userMessageCounts }
      : null;
  });

  /** A request about the coin paying for the cube, which a different coin avoids. */
  protected readonly consentOnFunding = computed(() => this.consentRequests().some((r) => r.role === 'funding'));

  protected readonly canMint = computed(() =>
    this.snap().assetConsentGiven &&
    this.walletReady() &&
    (this.mintState() === 'ready' || (this.mintState() === 'error' && this.stoppedBeforeSending())) &&
    this.mintForm().valid() &&
    this.feeRateError() === null &&
    this.sidesRender() &&
    !this.priceChecking() &&
    this.effectiveFundingUtxo() !== null,
  );


  // ---------- Checkout state ----------

  protected readonly checkoutOpen = signal(false);
  protected readonly canOpenCheckout = computed(() => this.mintForm().valid() && this.sidesRender());

  /**
   * Populated when mint() bails on either the Warning-HTML sentinel
   * or the SDK inscribe gate. Rendered as a role=alert red banner in
   * the drawer; clears on the next successful mint attempt.
   */
  protected readonly mintGateError = signal<string | null>(null);

  // ---------- Reveal resend ----------

  /**
   * The recovery data of a mint whose commit may be in a mempool while the
   * reveal is not, plus the six sides it was built for.
   *
   * Only this signed reveal creates the inscription the commit already paid
   * for: a fresh mint attempt builds a new commit with a new ephemeral key and
   * leaves the first commit's postage and reveal fee behind. The signed bytes are
   * also in `SignedRevealsService`; the reveal's one-time key never is.
   * `sides` is null for a reveal an earlier visit left behind.
   */
  protected readonly revealPending = signal<{ error: RevealToSend; sides: string[] | null } | null>(null);

  /** The reveal the box offers to send: this page's own, else one an earlier visit left behind. */
  protected readonly revealToShow = computed(() => {
    const [stranded] = this.signedReveals.stranded();
    return this.revealPending() ?? (stranded ? { error: stranded, sides: null } : null);
  });

  /** Where the resend stands: `sent` once a node holds the reveal. */
  protected readonly revealResendState = signal<'idle' | 'sending' | 'sent' | 'failed'>('idle');

  /** The node's reason for refusing the resend, shown with the retry. */
  protected readonly revealResendError = signal<string | null>(null);

  // ---------- Dropped funding pin ----------

  /**
   * Set when the SDK refused the click because the coin the reader had picked
   * is gone or no longer covers. Nothing was signed, and the SDK does not
   * substitute its own choice, because that coin was never confirmed and can
   * carry assets.
   *
   * Its own signal rather than the snapshot's error, which the UTXO re-read
   * that follows clears: the reason has to stay readable while the panel
   * behind it changes to the coin that would be spent now. Cleared by the next
   * mint attempt, by a new pick, and by "craft another".
   */
  protected readonly fundingReconfirm = signal<string | null>(null);


  // ---------- Watch-only (xpub) export/paste signing bridge ----------

  /** The unsigned PSBT shown to the user while a watch-only mint waits.
   *  Null except while the export/paste modal is open. */
  protected readonly psbtUnsigned = signal<{ base64: string; hex: string } | null>(null);
  protected readonly psbtSignedInput = signal('');
  /** The chosen file holds no PSBT; the field keeps what it had. */
  protected readonly psbtFileUnusable = signal(false);
  protected readonly psbtProblem = computed(() => {
    const exported = this.psbtUnsigned();
    return exported && signedPsbtProblem(this.psbtSignedInput(), exported.base64);
  });
  /** The field holds the signed version of the exported PSBT, and no complaint about a chosen file stands. */
  protected readonly psbtReady = computed(() =>
    this.psbtSignedInput().trim() !== '' && !this.psbtFileUnusable() && this.psbtProblem() === null);
  /** The browser refused the clipboard, so the window shows the unsigned PSBT to copy by hand. */
  protected readonly psbtCopyFailed = signal(false);
  private psbtModalRef: NgbModalRef | undefined;
  private readonly psbtSignTemplate = viewChild.required<TemplateRef<unknown>>('psbtSignModal');

  /**
   * What leaves the wallet for the coin this mint spends: miner fees for
   * commit and reveal, the postage the cube lives on and the HAUS HOPPE tip,
   * as the SDK's preview reports it (`totalSpentSats`). A leftover below the
   * payment address's dust floor is part of the commit fee there, so this is
   * the whole coin when no change comes back: the amount the wallet prompt
   * shows.
   */
  protected readonly totalSpendSats = computed<number | null>(() => this.selectedRow()?.preview?.totalSpentSats ?? null);

  /**
   * The SDK's verdict on the reveal's weight against the relay limit, for the
   * bar in Details and the reason above the button. Null until there is
   * something to measure.
   */
  protected readonly revealVerdict = computed(() => this.snap().revealWeight);

  /** How far the bar fills: the reveal's share of the limit, capped at the whole bar. */
  protected weightShare(verdict: { revealWeight: number; limit: number }): number {
    return Math.min(100, (verdict.revealWeight / verdict.limit) * 100);
  }

  /**
   * Every candidate coin, fundable or not, largest value first, as every site
   * of the family lists coins. The recommendation is marked on its own row
   * wherever that row falls, never moved to the top (FAMILY_UX.md, the coin
   * list). `viableRows` stays the pickable set; this is what
   * the picker LISTS.
   */
  protected readonly pickerRows = computed<PickerRow[]>(() => {
    const scanMap = this.scanStates();
    return [...this.simulations()].sort((a, b) => b.utxo.value - a.utxo.value).map((r): PickerRow => {
      const scan = scanForUtxo(scanMap, r.utxo);
      return {
        utxo: r.utxo,
        simulation: r.insufficient ? null : r.simulation,
        scan,
        bucket: bucketOf(scan),
      };
    });
  });

  /** The txid that etched a rune, once the lookup has answered, for the rune line's link. */
  private readonly runeEtchingTxid = (name: string): string | null => this.runeEtchings.etchings().get(name) ?? null;

  /**
   * The coin list's cards, every string from the SDK's `coinCardView` (HQ
   * FORM-CONCEPT.md, "The coin list"): amount, badge, fee and outpoint, what
   * the coin carries, why it cannot be picked, its status notes. The page owns
   * the layout and the radio only. The fee row is the SDK's `candidateFees`
   * for this coin (commit and reveal together, the folded sub-dust change), from
   * the simulation that decides whether it covers; a coin that cannot fund the
   * mint has no fee.
   */
  protected readonly coinCards = computed<{ row: PickerRow; view: CoinCardView }[]>(() => {
    const rec = this.fundingRecommendation();
    const picked = this.pickedCoin();
    const rate = this.mintFormData().feeRate;
    const fees = this.snap().candidateFees;
    return this.pickerRows().map((row) => {
      const scan = row.scan;
      return {
        row,
        view: coinCardView(
          {
            txid: row.utxo.txid,
            vout: row.utxo.vout,
            value: row.utxo.value,
            bucket: row.bucket,
            assets: scan.kind === 'scanned-with-assets' ? toAssetDetail(scan.content) : undefined,
            status: row.utxo.status,
          },
          {
            feeRate: isRelayableFeeRate(rate) ? rate : null,
            // A recommendation the landing check refuses outright is never badged (`recommendedUsable`).
            recommendation: { status: rec.status, recommended: this.snap().recommendedUsable ? (rec.recommended ?? null) : null },
            pickedOutpoint: picked ? outpointKey(picked) : null,
            fee: fees.find((f) => f.txid === row.utxo.txid && f.vout === row.utxo.vout) ?? null,
            runeEtchingTxid: this.runeEtchingTxid,
          },
        ),
      };
    });
  });

  /** The coin list's accessible group label, the SDK's. */
  protected readonly coinListAriaLabel = COIN_LIST_ARIA_LABEL;

  /** The Details ledger's row labels, the SDK's, so every family form names a row the same way. */
  protected readonly ledgerLabels = LEDGER_LABELS;
  /**
   * The cost line's lead, the Details toggle and its accessible name, the Paid from row's
   * Change link and the coin list's heading, the SDK's, so every family form reads the same.
   */
  protected readonly costLineLabels = COST_LINE_LABELS;
  protected readonly newCubeLabel = LEDGER_LABELS.newAsset('cube');
  /** Which remainder row Details shows for a preview: change, leftover, or none. */
  protected readonly remainder = ledgerRemainder;

  /**
   * The size of commit plus reveal for the coin this mint spends, in vB, as
   * the SDK's simulation computed it (`combinedVsize`). Null until a coin is
   * resolved. Never estimated here: the simulation plans the same
   * transactions the build signs.
   */
  protected readonly totalVsize = computed<number | null>(() => this.selectedRow()?.simulation.combinedVsize ?? null);

  /**
   * A count in the checkout (sats without fiat, vbytes, weight units) grouped
   * the way the money shape groups sats (`formatSats`), so every number in the
   * checkout carries the same thousands separator.
   */
  protected count(n: number): string {
    return formatSats(n);
  }

  /** A sat amount as every family surface writes it (`formatSatAmount`): "21 000 sat". */
  protected sat(n: number): string {
    return formatSatAmount(n);
  }

  /** An identifier shortened the family's way (`shortenIdentifier`), the full value in `title`. */
  protected short(id: string): string {
    return shortenIdentifier(id);
  }

  /**
   * What the Reveal line in Details shows: the reveal's network fee plus the
   * tip to HAUS HOPPE the reveal pays out (the SDK's `tipSats`), one cost of
   * revealing the cube. With the commit fee and the postage it adds up to the
   * price.
   */
  protected revealCost(row: { simulation: { revealFeeSats: number }; preview: { tipSats: number | null } | null }): number {
    return row.simulation.revealFeeSats + (row.preview?.tipSats ?? 0);
  }

  /**
   * Whether Details has a fiat column: only with a live rate. Without one the
   * column is dropped, so its gap does not hold the numbers off the right edge.
   */
  protected readonly hasFiat = computed(() => this.btcUsdResource.value() != null);

  /** A Details amount's fiat cell: the SDK's figure at the live rate, empty without one. */
  protected fiat(sats: number): string {
    return formatFiatAmount(sats, this.btcUsdResource.value() ?? null, { currency: 'USD' }) ?? '';
  }

  /** The cost line's sat half, "3 000 sat"; empty until a coin is simulated. */
  protected readonly totalSpendSatText = computed<string>(() => {
    const sats = this.totalSpendSats();
    return sats == null ? '' : formatSatAmount(sats);
  });

  /** The cost line's fiat half, "($1.85)"; empty without a live rate, never guessed. */
  protected readonly totalSpendFiatText = computed<string>(() => {
    const sats = this.totalSpendSats();
    if (sats == null) return '';
    const fiat = formatFiatAmount(sats, this.btcUsdResource.value() ?? null, { currency: 'USD' });
    return fiat === null ? '' : `(${fiat})`;
  });

  /** Human-friendly cost line: `"3 000 sat (~$1.85)"` or just `"3 000 sat"`. */
  protected readonly totalSpendLabel = computed<string>(() => {
    const sats = this.totalSpendSats();
    if (sats == null) return '';
    return formatSatsWithUsd(sats, this.btcUsdResource.value() ?? null);
  });

  /** The cube HTML for the current form, memoised so the parseCube
   *  round-trip runs once per cubeDetails change (shared by the
   *  orchestrator body build and mint()). */
  private readonly cubeHtml = computed<string>(() => getCubeHtml(this.cubeDetails()));

  /** The exact bytes inscribed for the current cube. */
  private readonly cubeBody = computed<Uint8Array>(() => new TextEncoder().encode(this.cubeHtml()));

  /** The SDK's "Connect a wallet", the mint button's label before a wallet is
   *  connected, so it reads the same as the dialog it opens on every site. */
  protected readonly connectPanelHeading = CONNECT_PANEL_HEADING;

  /**
   * What minting this cube costs before the checkout is open. Without a
   * wallet it is the orchestrator's `preConnectEstimate`: the held cube body
   * at the form's rate, tip included, priced for the family's typical coin,
   * so it is an estimate. With a wallet it is the exact price of the coin the
   * SDK picked, the same number the checkout shows.
   */
  protected readonly priceBeforeCheckout = computed<{ sats: number; estimate: boolean } | null>(() => {
    if (this.connectedWallet()) {
      const exact = this.totalSpendSats();
      return exact === null ? null : { sats: exact, estimate: false };
    }
    const estimate = this.snap().preConnectEstimate;
    return estimate === null ? null : { sats: estimate.totalSats, estimate: true };
  });
  protected readonly priceBeforeCheckoutLabel = computed<string>(() => {
    const price = this.priceBeforeCheckout();
    return price === null ? '' : formatSatsWithUsd(price.sats, this.btcUsdResource.value() ?? null);
  });

  /** Short middle-ellipsis form of the connected payment address. */
  protected readonly connectedAddressShort = computed<string>(() => {
    const addr = this.connectedWallet()?.paymentAddress ?? '';
    return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
  });

  /** True while the user has clicked Mint but the connect flow hasn't
   *  completed yet. Set by `startCheckout()` when no wallet is connected;
   *  cleared by an effect below the moment a wallet arrives, which then
   *  opens the drawer automatically. */
  private readonly pendingCheckout = signal(false);

  // ---------- Constructor: reactive wiring ----------

  private lastWalletAddress: string | null = null;

  constructor() {
    // Nudge the BTC/USD price every 5 min. Bare `rxResourceFixed` fires
    // its stream once per params-change; without this heartbeat the
    // rate goes stale on a long-lived tab, and a first-fetch null
    // hides the USD suffix for the rest of the session.
    const priceIntervalId = setInterval(() => {
      this.priceRefreshTick.update((n) => n + 1);
    }, 5 * 60 * 1000);
    this.destroyRef.onDestroy(() => clearInterval(priceIntervalId));

    // Mirror the orchestrator's snapshot into `snap`. subscribe() fires
    // immediately + on every change; the returned unsubscribe fn ties to the
    // component lifetime.
    this.destroyRef.onDestroy(this.orch.subscribe((s) => this.snap.set(s)));

    // A tick binds to its request's token. Once a preview has settled, a tick
    // whose token it no longer carries is dropped, so the confirmation the
    // SDK holds and the boxes the reader sees stay the same set. A preview
    // still computing is skipped: its interim empty list would drop the tick
    // the reader just gave.
    effect(() => {
      const s = this.snap();
      if (!s.previewUpToDate) return;
      const live = new Set(s.assetConsentRequests.map((r) => r.token));
      const ticks = untracked(this.consentTicks);
      const kept = [...ticks].filter((t) => live.has(t));
      if (kept.length === ticks.size) return;
      this.applyConsentTicks(new Set(kept));
    });

    // Push the connected wallet into the orchestrator. The plain-class
    // orchestrator has no WalletService dep, so the consumer drives it:
    // setWallet fetches the payment address's UTXOs and (re)computes the
    // funding simulations. Null on disconnect returns it to idle.
    effect(() => {
      const w = this.connectedWallet();
      const context: InscribeWalletContext | null = w
        ? {
            type: w.type,
            ordinalsAddress: w.ordinalsAddress,
            paymentAddress: w.paymentAddress,
            paymentPublicKey: w.paymentPublicKey,
          }
        : null;
      void this.orch.setWallet(context);
    });

    // Reset the scanner's cache when the wallet changes.
    effect(() => {
      const addr = this.connectedWallet()?.ordinalsAddress ?? null;
      if (this.lastWalletAddress !== null && addr !== this.lastWalletAddress) {
        this.scanner.reset();
      }
      this.lastWalletAddress = addr;
    });

    // If the user clicked Mint while disconnected, we asked the top-right
    // widget for a connect flow. Once a wallet lands, honour that
    // pending intent by opening the drawer.
    effect(() => {
      if (this.pendingCheckout() && this.connectedWallet()) {
        this.pendingCheckout.set(false);
        this.checkoutOpen.set(true);
      }
    });

    // Eager-scan small viable UTXOs.
    effect(() => {
      const rows = this.viableRows();
      // The funding floor: below it a coin cannot pay for this mint, so
      // scanning it spends two round-trips against our own ord instances on a
      // row nobody can act on.
      const floor = this.selectedRow()?.simulation.fundingRequirementSats;
      this.scanner.autoScan(
        rows.map((r) => ({ txid: r.utxo.txid, vout: r.utxo.vout, value: r.utxo.value })),
        floor ?? undefined,
      );
    });

    // Resolve the etching transaction of every rune a scan turned up, so the
    // rune rows can link. Runs off the scan results rather than off the
    // template, so reading the panel never starts a network request.
    effect(() => {
      const names = this.viableRows().flatMap((r) =>
        r.scan.kind === 'scanned-with-assets' ? Object.keys(r.scan.content.runes ?? {}) : [],
      );
      this.runeEtchings.resolve(names);
    });

    // Funding auto-pick is the SDK orchestrator's job (its snapshot's
    // `fundingRecommendation`), NOT ours. It force-scans covering candidates
    // regardless of size and never auto-selects an unscanned/asset coin. We
    // leave the pick unset unless the user deliberately picks one (expert
    // override); the orchestrator then mints on its content-clean
    // recommendation. A consumer-side raw pre-pick here would auto-spend a
    // large unscanned coin the scan threshold skipped.

    // Form → orchestrator: fee rate + inscription-body HTML on the same
    // 150 ms tick. `takeUntilDestroyed` ties the subscription to the
    // component's lifetime so a route change doesn't leak callbacks.
    toObservable(this.mintFormData)
      .pipe(debounceTime(150), takeUntilDestroyed(this.destroyRef))
      .subscribe((v) => {
        // Only forward a rate a node relays (the SDK's own floor, 0.1 sat/vB):
        // an Infinity/NaN feeRate would make every UTXO's fundingRequirementSats
        // Infinity, tripping a false "insufficient funds" alert, and the
        // orchestrator ignores a rate under the floor anyway. The form's
        // min/max validators disable Mint for such a rate.
        if (isRelayableFeeRate(v.feeRate)) this.orch.setFeeRate(v.feeRate);
        if (this.mintForm().valid()) {
          this.orch.setContent({
            source: { kind: 'file', body: this.cubeBody(), contentType: 'text/html;charset=utf-8' },
            tip: { address: HAUSHOPPE_TIP_ADDRESS, value: HAUSHOPPE_TIP_SATS },
          });
        }
        this.formSentToOrch.set(v);
      });

    // Inscription-number lookup: one shared 1 s debounce that snapshots
    // all six id fields and only looks up the ones that changed to a
    // number (`#12345` or bare `12345`, both per the field hint) since the
    // last snapshot. A full `txid+i+index` id normalises to null and is
    // left as typed.
    const lastSeen: Record<string, string> = {};
    toObservable(this.mintFormData)
      .pipe(debounceTime(1000), takeUntilDestroyed(this.destroyRef))
      .subscribe((v) => {
        for (const key of INSCRIPTION_ID_FIELDS) {
          const value = v[key];
          if (value === lastSeen[key]) continue;
          lastSeen[key] = value;
          const num = inscriptionNumberFromInput(value);
          if (!num) continue;
          this.inscriptionLookup.lookupById(num)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe((id) => {
              if (!id) return;
              this.mintFormData.update((f) => f[key] === value ? { ...f, [key]: id } : f);
            });
        }
      });

    this.orch.setFeeRate(INITIAL_MINT_FORM.feeRate);

    // The fee field shows the active rate whenever the rate itself changes (a
    // tier, the live default, a reset). It reads the field's text untracked and
    // leaves text that already means this rate alone, so a keystroke is never
    // rewritten and an invalid entry keeps its message.
    let syncedRate = INITIAL_MINT_FORM.feeRate;
    effect(() => {
      const rate = this.mintFormData().feeRate;
      if (rate === syncedRate) return;
      syncedRate = rate;
      untracked(() => {
        if (parseFeeRateInput(this.feeRateText()) !== rate) this.feeRateText.set(formatFeeRateInput(rate));
      });
    });

    // The fee rate follows the mempool's live "High" rate (the SDK's
    // fastestFee, as cat21.space preselects it) until the person picks a
    // preset or types a rate; from then on their rate stands.
    effect(() => {
      const fees = this.recommendedFees();
      if (!fees || this.feeRateChosen) return;
      if (untracked(() => this.mintFormData().feeRate) !== this.autoFeeRate) return;
      this.autoFeeRate = fees.fastestFee;
      untracked(() => this.setFeePreset(fees.fastestFee));
    });

    // Fresh suggestion from the resource → patch its 6 ids into the
    // form. Angular's signal semantics only fire the effect when
    // `suggestionResource.value()` actually changes reference (each
    // resource resolve produces a new object), so no dedup closure.
    // Two guards, both via untracked() so the effect only re-runs when
    // the suggestion itself changes:
    //  - checkoutOpen: don't clobber the cube the user is about to mint
    //  - suggestionMayReplace: don't clobber user-entered inscription IDs
    //    (the race the alby E2E hit: a slow page load let the suggestion
    //    resolve DURING the test's fill sequence and overwrite typed sides).
    //    A suggestion applies to a blank form, or to the sides a "Craft
    //    another cube" click snapshotted and nothing touched since; those
    //    stay in place until it lands, so the preview never empties.
    effect(() => {
      const suggestion = this.suggestionResource.value();
      if (!suggestion) return;
      if (untracked(() => this.checkoutOpen())) return;
      const current = untracked(() => this.mintFormData());
      const mayReplace = suggestionMayReplace(current, this.craftedFrom);
      this.craftedFrom = null;
      if (!mayReplace) return;
      this.mintFormData.update((v) => ({
        ...v,
        inscriptionId1: suggestion.inscriptionId1,
        inscriptionId2: suggestion.inscriptionId2,
        inscriptionId3: suggestion.inscriptionId3,
        inscriptionId4: suggestion.inscriptionId4,
        inscriptionId5: suggestion.inscriptionId5,
        inscriptionId6: suggestion.inscriptionId6,
      }));
    });
  }

  // ---------- Commands ----------

  onKeydown(event: KeyboardEvent) {
    // The listener is on the window, so it hears every key in the page. Arrow
    // keys belong to the focused control whenever there is one: a <select>
    // changes its option with them, a dialog's buttons are walked with them,
    // and paging the list behind an open dialog is never what was meant.
    if (shouldIgnoreListKey(event)) return;
    const list = this.inscriptionsResource.value();
    if (!list || !list.itemsPerPage) return;
    const lastPage = Math.ceil(list.totalInscriptions / list.itemsPerPage);
    // Key-repeat replaces the entry rather than stacking one per page.
    if (event.key === 'ArrowLeft' && list.currentPage > 1) {
      this.goToList(this.cubeSort(), list.currentPage - 1, true);
    } else if (event.key === 'ArrowRight' && list.currentPage < lastPage) {
      this.goToList(this.cubeSort(), list.currentPage + 1, true);
    }
  }

  loadInscriptionsPage(page: number) {
    this.goToList(this.cubeSort(), page);
  }

  startCheckout() {
    if (!this.canOpenCheckout()) return;
    // Not connected → hand off to the top-right widget. The pending flag
    // + effect above will open the drawer once a wallet arrives.
    if (!this.connectedWallet()) {
      this.pendingCheckout.set(true);
      this.walletService.requestWalletConnect();
      return;
    }
    this.checkoutOpen.set(true);
  }

  craftAnotherCube() {
    if (this.mintRunning()) return;
    // Close the drawer and remember the current six sides: the suggestion
    // that answers this click may replace exactly these (see
    // suggestionMayReplace), while they stay in place until it lands, so the
    // preview goes straight from this cube to the next one with no empty or
    // placeholder-digit interlude. Also the click handler for the shuffle
    // anchors: their routerLink navigates + fragment holds viewport; this
    // reload re-emits for the new collection.
    this.checkoutOpen.set(false);
    this.craftedFrom = pickSides(this.mintFormData());
    this.suggestionResource.reload();
  }

  /** The browser's own question before the page goes while a signed pair is being sent. */
  protected askBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.signedReveals.sending() || this.signedReveals.unstored().length > 0 || this.revealResendState() === 'sending') event.preventDefault();
  }

  cancelCheckout() {
    if (this.mintRunning()) return;
    this.checkoutOpen.set(false);
  }

  /**
   * The router's question before it leaves this page. A running mint would go
   * on without the page that reports it, so the reader stays and is taken to
   * the sentence that says how to cancel.
   */
  mayLeave(): boolean {
    if (!this.mintRunning()) return true;
    document.querySelector('[data-testid="mint-running"]')?.scrollIntoView({ block: 'center' });
    return false;
  }

  /**
   * The watch-only signing bridge. `InscribeMintOrchestrator.mint()` invokes
   * this only for a watch-only (xpub) wallet: it hands us the commit's
   * unsigned PSBT, we open the export/paste modal, and resolve with the
   * user's signed PSBT (base64 or hex). Injected browser wallets never call
   * it, so passing it unconditionally is safe. The SDK finalizes +
   * broadcasts whatever comes back.
   */
  private readonly psbtPrompt = (unsigned: { base64: string; hex: string }): Observable<string> => {
    this.psbtUnsigned.set(unsigned);
    this.psbtCopyFailed.set(false);
    this.setSignedPsbtInput('');
    const ref = this.modalService.open(this.psbtSignTemplate(), {
      centered: true,
      backdrop: 'static',
      keyboard: false,
      ariaLabelledBy: 'watch-only-sign-title',
      windowClass: 'psbt-window',
    });
    this.psbtModalRef = ref;
    // bridgeSignedPsbt maps the modal result → trimmed signed PSBT, or a
    // clean cancel error on dismiss (unit-tested in watch-only-sign-bridge).
    return bridgeSignedPsbt(ref.result).pipe(
      // Dismiss the modal on any teardown, not just user submit/cancel: if the
      // SDK mint pipeline unsubscribes or errors while this modal is still open,
      // nulling the ref alone would strand a `backdrop:'static' keyboard:false`
      // modal with dead buttons. `dismiss()` is a no-op once already closed.
      finalize(() => { ref.dismiss(); this.psbtModalRef = undefined; this.psbtUnsigned.set(null); }),
    );
  };

  submitSignedPsbt() {
    if (!this.psbtReady()) return;
    this.psbtModalRef?.close(withoutWhitespace(this.psbtSignedInput()));
  }

  cancelSignedPsbt() {
    this.psbtModalRef?.dismiss();
  }

  setSignedPsbtInput(value: string) {
    this.psbtSignedInput.set(value);
    this.psbtFileUnusable.set(false);
  }

  /** Puts the chosen file's PSBT into the field as text; sending stays the reader's click. */
  async loadSignedPsbtFile(picker: HTMLInputElement) {
    const file = picker.files?.[0];
    if (!file) return;
    const asked = this.psbtUnsigned();
    const text = file.size > MAX_PSBT_FILE_BYTES ? null
      : await file.arrayBuffer().then((buffer) => psbtFileText(new Uint8Array(buffer)), () => null);
    // Emptied so that choosing the same file again counts as a change.
    picker.value = '';
    // The window was closed, or belongs to another mint by now.
    if (this.psbtUnsigned() !== asked) return;
    if (text === null) this.psbtFileUnusable.set(true);
    else this.setSignedPsbtInput(text);
  }

  async copyUnsignedPsbt() {
    const unsigned = this.psbtUnsigned();
    if (!unsigned) return;
    // Outside a secure context the browser offers no clipboard at all.
    const copied = await (navigator.clipboard?.writeText(unsigned.base64) ?? Promise.reject(new Error('no clipboard')))
      .then(() => true, () => false);
    // The window was closed, or belongs to another mint by now.
    if (this.psbtUnsigned() === unsigned) this.psbtCopyFailed.set(!copied);
  }

  downloadUnsignedPsbt() {
    const unsigned = this.psbtUnsigned();
    if (!unsigned || typeof document === 'undefined') return;
    // Decode the base64 PSBT to its raw bytes so the download is a real
    // binary .psbt file (what Sparrow / Electrum "Open PSBT file" expect).
    const bytes = Uint8Array.from(atob(unsigned.base64), (c) => c.charCodeAt(0));
    const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'cube-inscribe-unsigned.psbt';
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async mint() {
    if (!this.canMint() || this.mintRunning()) return;
    const wallet = this.connectedWallet();
    if (!wallet) return;

    // The orchestrator already holds this cube: Mint is enabled only once the
    // debounced sync has handed it the current form (formSettled). Handing it
    // over again here would mark the SDK's preview stale and make it refuse
    // the very click that follows.
    const html = this.cubeHtml();
    const body = this.cubeBody();

    // Guard 1: cubeHtml refuses to build past parseCube. Never let the
    // red Warning fallback land as an on-chain inscription: the user
    // pays for whatever bytes we sign, and a broken red page is
    // permanent. Belt-and-braces on top of the global entity escape.
    if (isCubeWarningHtml(html)) {
      this.mintGateError.set('The cube data would produce an invalid inscription. Try a simpler title.');
      return;
    }

    // Guard 2: SDK inscribe gate. Cubes is the pilot inscribe consumer
    // and sets the pattern for every future one: the same gate cat21's
    // orchestrators use, adapted for the inscribe surface. Pins tip
    // address to HAUSHOPPE, enforces mainnet on prod builds, caps the
    // tip so a bugged feeRate can't drain the wallet.
    const gate = validateInscribeOperation({
      config: {
        network: this.deriveNetwork(),
        allowedTipAddresses: [HAUSHOPPE_TIP_ADDRESS],
        maxTipValueSats: 100_000,
        maxFeeRatePerVbyte: FEE_RATE_INPUT_MAX_SAT_PER_VBYTE,
        // Skip the SDK's self-send check when the wallet uses ONE
        // address for both payment + ordinals (Unisat/Wizz/OKX). For
        // those wallets `wallet.paymentAddress === wallet.ordinalsAddress`
        // is by design, not an accidental self-send: the gate's
        // recipient-equals-ownPaymentAddress check would refuse every
        // legitimate mint. Dual-address wallets keep the guard.
        ownPaymentAddress: wallet.paymentAddress === wallet.ordinalsAddress
          ? undefined
          : wallet.paymentAddress,
      },
      operation: {
        kind: 'inscribe',
        intent: {
          recipient: wallet.ordinalsAddress,
          feeRate: this.mintFormData().feeRate,
          body,
          contentType: 'text/html;charset=utf-8',
          tip: { address: HAUSHOPPE_TIP_ADDRESS, value: HAUSHOPPE_TIP_SATS },
        },
      },
    });
    if (!gate.ok) {
      // The reason code and its detail are for a report, not for the reader:
      // the page says what happened and what to do, the console keeps the code.
      this.mintGateError.set(
        'A safety check stopped this mint, so nothing was signed. Please tell us if you were minting a normal cube.',
      );
      console.error(`[cubes] mint gate refused (${gate.reason}): ${gate.detail ?? ''}`);
      return;
    }
    this.mintGateError.set(null);

    const sides = INSCRIPTION_ID_FIELDS.map((k) => this.mintFormData()[k]);
    this.revealPending.set(null);
    this.revealResendState.set('idle');
    this.revealResendError.set(null);
    this.fundingReconfirm.set(null);

    this.signedReveals.storingFailed.set(false);
    this.openPayment.set(null);
    this.stoppedBeforeSending.set(false);
    this.mintStep.set('wallet');
    try {
      // The orchestrator's mint() is async and takes a Promise-returning prompt;
      // our `psbtPrompt` bridges the watch-only modal as an Observable, so adapt
      // it via firstValueFrom. Injected wallets never invoke the prompt.
      const result = await this.orch.mint((unsigned) => firstValueFrom(this.psbtPrompt(unsigned)));
      this.pastMints.record(result.commitTxId, result.revealTxId, sides);
    } catch (err) {
      const unchecked = err instanceof InscribeInputError && err.code === 'package-check-unavailable'
        && !this.signedReveals.storingFailed() && this.signedReveals.signedElsewhere();
      this.stoppedBeforeSending.set(this.mintStep() === 'wallet' || (!unchecked && nothingWasSent(err)));
      // The commit may be out and paid for while the reveal is not. Keep the
      // signed reveal and the sides it belongs to, so the reader can send that
      // exact reveal again instead of paying for a second commit.
      if (err instanceof InscribeRevealPendingError) {
        this.revealPending.set({ error: err, sides });
      } else if (err instanceof InscribeInputError && err.signedPair && !this.stoppedBeforeSending()) {
        void this.followOpenPayment(err.signedPair, unchecked ? 'unchecked' : 'refused');
      }
      // The picked coin is gone or stopped covering, so the SDK refused the
      // click instead of spending the coin it would have chosen instead.
      // Nothing was signed.
      //
      // The stale pin is then released, because the SDK re-resolves it on
      // every attempt and would refuse every one of them: keeping it leaves
      // the reader pressing a button that cannot work. Releasing it puts the
      // panel back on the coin that would be spent now, named with whatever it
      // carries, and the next click confirms THAT coin. The sticky message
      // below is what keeps the refusal readable while the panel changes.
      if (isFundingSelectionChangedError(err)) {
        this.fundingReconfirm.set(err.message);
        this.orch.setSelectedUtxo(null);
        void this.orch.refreshUtxos();
      }

      console.warn('[cubes] mint threw:', err);
    } finally {
      this.signedReveals.sending.set(false);
      this.mintStep.set('idle');
    }
  }

  /**
   * The payment may be out although this page did not send it: its reveal
   * follows as soon as the network shows it. An unchecked payment the network
   * does not know gives Mint back; a refused one does not, because the refusal
   * says that something about its coin has happened.
   */
  private async followOpenPayment({ commit, reveal }: SignedInscribePair, state: 'refused' | 'unchecked'): Promise<void> {
    this.openPayment.set({ commitTxId: commit.txid, state });
    const sent = await this.signedReveals.sendOncePaymentIsFound(commit.txid, () => {
      const open = this.openPayment();
      if (open?.commitTxId !== commit.txid || open.state !== 'unchecked') return;
      this.openPayment.set({ commitTxId: commit.txid, state: 'absent' });
      this.stoppedBeforeSending.set(true);
    });
    // The panel belongs to a later mint by now; the cube is listed either way.
    if (this.openPayment()?.commitTxId !== commit.txid) return;
    this.openPayment.set({ commitTxId: commit.txid, state: 'settled' });
    this.stoppedBeforeSending.set(false);
    if (!sent) return;
    // The lookup has listed the cube already, so nothing here lists it again.
    const pending = { error: { commitTxId: commit.txid, revealTxId: reveal.txid, revealHex: reveal.hex }, sides: null };
    this.revealPending.set(pending);
    this.revealSent(pending);
  }

  /**
   * Send the kept reveal again. The commit is already paid for, so this is the
   * cheap half of the recovery and the only one that produces the cube.
   *
   * A node that already holds the reveal answers `txn-already-in-mempool`,
   * which means the inscription is on its way: the one node answer that is a
   * success rather than a failure, matching how the SDK reads it on its own
   * resend path.
   */
  async resendReveal(): Promise<void> {
    const pending = this.revealToShow();
    if (!pending || this.revealResendState() === 'sending') return;
    this.revealPending.set(pending);
    this.revealResendState.set('sending');
    this.revealResendError.set(null);
    try {
      await this.transport.sendTransaction(pending.error.revealHex);
      this.revealSent(pending);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (reason.includes('txn-already-in-mempool')) {
        this.revealSent(pending);
        return;
      }
      this.revealResendState.set('failed');
      // The node's own words go to the console; the page says what to do.
      this.revealResendError.set(reason);
      console.error(`[cubes] reveal resend refused: ${reason}`);
    }
  }

  /** The reveal is in a mempool: record the mint so the cube shows up as one. */
  private revealSent({ error, sides }: { error: RevealToSend; sides: string[] | null }): void {
    this.signedReveals.stranded.update((list) => list.filter((r) => r.revealTxId !== error.revealTxId));
    this.revealResendState.set('sent');
    this.revealResendError.set(null);
    if (sides) this.pastMints.record(error.commitTxId, error.revealTxId, sides);
    else this.pastMints.recordFromStorage(error.commitTxId, error.revealTxId);
  }

  /**
   * Map the environment's own tip-address network onto the SDK's
   * `Network` enum. Regtest env → Network.Regtest; mainnet env →
   * Network.Mainnet. The tip address is the single source of truth
   * for network context: main.ts already asserts mainnet at boot
   * for prod builds, so this can never return a wrong value in prod.
   */
  private deriveNetwork(): Network {
    const group = getAddressNetwork(HAUSHOPPE_TIP_ADDRESS);
    switch (group) {
      case 'mainnet': return Network.Mainnet;
      case 'regtest': return Network.Regtest;
      case 'testnet': return Network.Testnet3;
      // Fail loudly if the SDK's AddressNetworkGroup union ever widens
      // (e.g. a distinct signet/testnet4) instead of leaking undefined
      // into toScureNetwork / the signing path. The `never` assignment makes
      // a widened union a COMPILE error, not just a runtime throw.
      default: {
        const unhandled: never = group;
        throw new Error(`Unhandled address network group: ${String(unhandled)}`);
      }
    }
  }

  /**
   * The picker's "Scan" / "Retry scan". A retried coin re-decides the funding
   * once its scan answers: the recommendation, and the content shown on a pin,
   * were taken while that coin's content was unknown, and the orchestrator
   * reads scans only inside a recompute, which a rescan through the scanner
   * does not start. `rescanFunding()` starts it, so a pinned coin whose retry
   * now finds an inscription drops as `contents-changed` in the panel before
   * the reader clicks. The SDK's execute-time check of the pin against a fresh
   * scan refuses the click in any case; this call is what makes the panel say
   * so first.
   */
  scanUtxo(utxo: TxnOutput) {
    const outpoint = `${utxo.txid}:${utxo.vout}`;
    const retried = this.scanStates().get(outpoint)?.kind === 'scan-failed';
    this.scanner.scan(outpoint)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        complete: () => { if (retried) void this.orch.rescanFunding(); },
      });
  }

  /**
   * Whether the reader opened the coin list ("Change", the box's action, or a
   * pick). It also shows by itself while the mint is blocked until a coin is
   * picked (template), which this flag does not track.
   */
  protected readonly coinListOpen = signal(false);

  /** "Change" in Details and the notice's action: open the list and show it. */
  openCoinList() {
    this.coinListOpen.set(true);
    queueMicrotask(() =>
      document.querySelector('[data-testid="mint-expert-details"]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  /** Puts the address to send bitcoin to on the clipboard. It stands in the sentence too, so a browser that refuses leaves it to select. */
  protected async copyPaymentAddress(address: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(address);
      this.copiedAddress.set(address);
    } catch (err) {
      console.error('[cubes] the payment address could not be copied', err);
    }
  }

  /** The reader ticks or unticks the checkbox of one request. */
  toggleConsent(token: string, checked: boolean): void {
    const next = new Set(this.consentTicks());
    if (checked) next.add(token);
    else next.delete(token);
    this.applyConsentTicks(next);
  }

  private applyConsentTicks(ticks: ReadonlySet<string>): void {
    this.consentTicks.set(ticks);
    this.orch.setAssetConsents([...ticks].map((token) => ({ token })));
  }

  /** Back from a coin whose landing sat needs a confirmation: drop the pick, the SDK recommends again. */
  chooseAnotherCoin(): void {
    this.coinListOpen.set(true);
    this.orch.setSelectedUtxo(null);
  }

  /** Expert-mode manual funding pick from the picker. */
  pickUtxo(utxo: TxnOutput) {
    // A new pick answers what the re-confirmation asked for.
    this.fundingReconfirm.set(null);
    // A row the picker shows as unavailable must not be pickable by any route.
    // The template disables the control; this is the same rule where the
    // decision is made, so a future caller cannot bypass it.
    const row = this.pickerRows().find((r) => r.utxo.txid === utxo.txid && r.utxo.vout === utxo.vout);
    if (row && row.simulation === null) return;

    // The list stays where the reader is choosing; on a blocked mint it was
    // open only because of the block, which the pick lifts.
    this.coinListOpen.set(true);
    this.orch.setSelectedUtxo(utxo);
  }

  /** The fee rate last set from the live recommendations; a form rate that differs is the person's. */
  private autoFeeRate = INITIAL_MINT_FORM.feeRate;
  /** Set once the person types a rate or picks a tier, even one equal to the live default. */
  protected feeRateChosen = false;

  /** A tier of the fee bar, picked by the person. */
  pickFeeRate(rate: number) {
    this.feeRateChosen = true;
    // The field is set here as well: a click on the tier already active after
    // an invalid entry does not change the rate, so the sync below stays quiet.
    this.feeRateText.set(formatFeeRateInput(rate));
    this.setFeePreset(rate);
  }

  /**
   * The fee field's text, as typed. A text field, not `type="number"`, so the
   * rate reads the same as the fee bar beside it in every browser locale; the
   * SDK's parseFeeRateInput reads a comma or a dot.
   */
  protected readonly feeRateText = signal(formatFeeRateInput(INITIAL_MINT_FORM.feeRate));
  /** The SDK's message for what the field holds, null for a rate Mint can use. */
  protected readonly feeRateError = computed(() => feeRateInputError(parseFeeRateInput(this.feeRateText())));
  /**
   * The tiles the field's value selects, as the SDK decides it (HQ
   * FORM-CONCEPT.md, "Fee rate"): a tile whose shown rate equals the field's
   * value, two equal tiles together, none for a rate that matches no tile or
   * while the recommendations are missing.
   */
  protected readonly selectedFeeTiers = computed(() => matchFeeTiers(parseFeeRateInput(this.feeRateText()), this.recommendedFees()));
  /**
   * Where the marker under the tiles shows the field's value, 0 (left) to 1
   * (right), between the tiles too; null hides it (SDK
   * `feeTierMarkerPosition`).
   */
  protected readonly feeMarkerPosition = computed(() => feeTierMarkerPosition(parseFeeRateInput(this.feeRateText()), this.recommendedFees()));

  /** A keystroke in the fee field: the text stands as typed, a usable rate reaches the form. */
  onFeeRateInput(raw: string) {
    this.feeRateChosen = true;
    this.feeRateText.set(raw);
    const rate = parseFeeRateInput(raw);
    if (rate !== null && feeRateInputError(rate) === null) {
      this.mintFormData.update((v) => ({ ...v, feeRate: rate }));
    }
  }

  setFeePreset(rate: number) {
    // Two writes on purpose: mintFormData for form-value consistency
    // (drives the preview + validity + rendered fee-rate input) and
    // an immediate orchestrator.setFeeRate call so the summary
    // recomputes right away rather than after the 150 ms form debounce.
    this.mintFormData.update((v) => ({ ...v, feeRate: rate }));
    this.orch.setFeeRate(rate);
  }

  mintAnother() {
    this.orch.reset();
    this.openPayment.set(null);
    this.fundingReconfirm.set(null);
    this.revealPending.set(null);
    this.revealResendState.set('idle');
    this.revealResendError.set(null);
    const rate = this.recommendedFees()?.fastestFee ?? INITIAL_MINT_FORM.feeRate;
    this.autoFeeRate = rate;
    this.feeRateChosen = false;
    this.mintFormData.set({ ...INITIAL_MINT_FORM, feeRate: rate });
    this.orch.setFeeRate(rate);
    this.checkoutOpen.set(false);
    // Actively pull a fresh cube. The just-minted IDs are already in
    // PastMintsService and the CubeSuggestionService unions them into
    // its claimed set, so the new suggestion never picks any of them.
    this.suggestionResource.reload();
  }
}


