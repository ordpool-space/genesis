/**
 * @test-kind unit
 * Real:   StartComponent class through Angular DI (no template), InscribeMintOrchestrator
 *         (constructed by the component; its setters and mint spied on per test)
 * Faked:  environment -> the real one with both ord URLs and a regtest tip address
 *         (vi.mock spreading vi.importActual); WalletService, Cat21Service and
 *         UtxoContentScanner (ordpool-sdk) -> hand-built objects; CubesDataService,
 *         CubeSuggestionService, InscriptionLookupService, PriceService, PastMintsService and
 *         SideImageProbeService -> hand-built objects; NgbModal -> { open: vi.fn() }; shapes:
 *         the members the component reads, no capture
 * Proves: the watch-only mint wiring (psbtPrompt reaches orchestrator.mint, the signed PSBT
 *         closes the export modal), the fee-rate guard, the funding gate on the effective
 *         coin the SDK resolves (a stale pick gives way to the recommendation, or to none on
 *         expert-required), a non-rendering side naming its face, the fees-error degradation, the
 *         craft-another-cube hand-over, the one-address custody caveat, and the fee tiles and
 *         marker following the field
 */
import { provideZonelessChangeDetection, type WritableSignal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { SideImageProbeService } from './side-image-probe.service';
import { TestBed } from '@angular/core/testing';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { BehaviorSubject, map, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock the environment BEFORE importing StartComponent: the default env's
// tip address is the '???' placeholder, which makes deriveNetwork() throw.
// A real regtest tip lets the mint gate resolve so mint() can reach the
// orchestrator call under test. The two ord URLs feed the orchestrator's
// scan port (classifyOutpoint); the tests never trigger a real scan.
//
// SPREAD the real environment and override only those three. A hand-listed
// copy silently omits every field added later: when the cube renderer id and
// the preview fallback sides moved into the environment, this mock still
// described the old shape, `PREVIEW_FALLBACK_SIDES[0]` read from undefined,
// and the production build workflow went red on a unit test.
vi.mock('../../environments/environment', async () => {
  const actual = await vi.importActual<typeof import('../../environments/environment')>(
    '../../environments/environment',
  );
  return {
    environment: {
      ...actual.environment,
      ordApiUrl: 'http://localhost:8082',
      cat21OrdApiUrl: 'http://localhost:8082',
      haushoppeTipAddress: 'bcrt1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqvg32hk',
    },
  };
});

import {
  Cat21Service, getDummyKeypair, InscribeBroadcastTransport, InscribeMintOrchestrator, InscribeSnapshot, OpenSends, KnownOrdinalWalletType, Network,
  resolveFundingPick, toScureNetwork, UtxoContentScanner, WalletService,
} from 'ordpool-sdk';
import { electrsConfirmedUtxoFixture } from 'ordpool-sdk/testing';
import { base64, hex } from '@scure/base';
import { p2wpkh, Transaction } from '@scure/btc-signer';
import { CubesDataService } from '../services/cubes-data/cubes-data.service';
import { CubeSuggestionService } from '../services/cubes-data/cube-suggestion.service';
import { InscriptionLookupService } from '../services/inscription-lookup.service';
import { PastMintsService } from '../services/past-mints.service';
import { PriceService } from '../services/price.service';
import { bitcoinNetwork } from '../shared/sdk-tokens';
import { escapeCubeTitle } from '../services/cube-html';
import { fetchCubeSrcdoc } from '../shared/utils/cube-srcdoc';
import { MAX_CUBE_BYTES } from '../../shared/ordinals/cube-size';
import { parseCube } from '../../shared/ordinals/parse-cube';
import { StartComponent } from './start.component';

/** These specs never reach a broadcast; any send is a test bug. */
const unusedTransport: InscribeBroadcastTransport = {
  testPackage: async () => { throw new Error('unexpected testPackage'); },
  submitPackage: async () => { throw new Error('unexpected submitPackage'); },
  sendTransaction: async () => { throw new Error('unexpected sendTransaction'); },
  txStatus: async () => { throw new Error('unexpected txStatus'); },
  history: { storage: { load: () => { throw new Error('unexpected history read'); }, save: () => { throw new Error('unexpected history write'); }, exclusive: (work) => work() }, earlier: null },
};

/**
 * Constructs the real StartComponent class through DI (no template render).
 * The orchestrator is now a plain SDK class the component CONSTRUCTS with our
 * ports (Cat21Service getUtxos/postTransaction, classifyOutpoint scan) and
 * mirrors into a `snap` signal: so we mock the ports, neutralize the real
 * orchestrator's setters (so they don't re-emit and clobber the snapshot we
 * drive), and either spy `orch.mint` or set `snap` directly.
 *
 * Pins the watch-only mint wiring: mint() threads the component's `psbtPrompt`
 * callback to the orchestrator's mint(). The PSBT resolution itself is
 * unit-tested in watch-only-sign-bridge.
 */
describe('StartComponent: watch-only mint wiring', () => {
  const VALID_ID = `${'a'.repeat(64)}i0`;
  const dummy = getDummyKeypair(toScureNetwork(Network.Regtest));
  const walletAddress = dummy.addressP2TR; // valid bcrt1p (regtest taproot)
  const FUNDING_REQUIREMENT_SATS = 3000;
  const fakeUtxo = electrsConfirmedUtxoFixture({ txid: 'b'.repeat(64), vout: 0, value: 500_000 });
  // The SDK's preview reports what leaves the wallet (`totalSpentSats`); the
  // page reads the checkout total from it.
  const viableSim = {
    utxo: fakeUtxo,
    simulation: { fundingRequirementSats: FUNDING_REQUIREMENT_SATS },
    preview: { totalSpentSats: FUNDING_REQUIREMENT_SATS },
    insufficient: false,
  };

  /**
   * A snapshot in the shape InscribeMintOrchestrator emits, for driving derived
   * signals.
   *
   * The base comes from a real orchestrator rather than a hand-written literal:
   * it emits its current snapshot on subscribe, so this is the actual initial
   * shape with the actual defaults. A literal would silently fall behind every
   * field the SDK adds, and vitest strips types, so nothing here would say so.
   */
  const emptySnapshot = ((): InscribeSnapshot => {
    let captured: InscribeSnapshot | null = null;
    new InscribeMintOrchestrator({
      openSends: new OpenSends(() => { throw new Error('nothing is sent in this spec'); }),
      getUtxos: async () => [],
      scan: { classify: async () => 'clean' },
      catUtxoContent: { inspectCatUtxo: async (op: string) => { throw new Error(`no coin of this spec is spent for its own sake, yet ${op} was read`); } },
      transport: unusedTransport,
      network: Network.Regtest,
    }).subscribe((s) => { captured ??= s; });
    if (captured === null) throw new Error('the orchestrator did not emit its snapshot on subscribe');
    return captured;
  })();

  /**
   * `resolvedFundingUtxo` is what the orchestrator writes next to the
   * recommendation: the SDK's own `resolveFundingPick` over it, the funding
   * requirement and the selection, so the coin the component reads is the one
   * the SDK would resolve for the snapshot a test describes.
   */
  function snapshot(over: Partial<InscribeSnapshot>): InscribeSnapshot {
    const base: InscribeSnapshot = {
      ...emptySnapshot,
      // A finished recompute for the current inputs, as the SDK reports it.
      state: 'ready', feeRate: 10, previewUpToDate: true,
      simulations: [viableSim] as unknown as InscribeSnapshot['simulations'],
      fundingRecommendation: { status: 'auto', recommended: fakeUtxo, candidates: [fakeUtxo] } as unknown as InscribeSnapshot['fundingRecommendation'],
      ...over,
    };
    return {
      ...base,
      resolvedFundingUtxo: resolveFundingPick(base.fundingRecommendation, FUNDING_REQUIREMENT_SATS, base.selectedUtxo),
      ...over,
    };
  }

  let cat21: {
    getUtxos: ReturnType<typeof vi.fn>;
    postTransaction: ReturnType<typeof vi.fn>;
    recommendedFees$: BehaviorSubject<unknown>;
  };
  let pastMintsRecord: ReturnType<typeof vi.fn>;
  let component: StartComponent;
  let walletSubject: BehaviorSubject<unknown>;

  /** The component's constructed orchestrator instance. */
  function orch(): {
    mint: (...a: unknown[]) => Promise<unknown>;
    setWallet: (...a: unknown[]) => Promise<void>;
    setFeeRate: (...a: unknown[]) => void;
    setContent: (...a: unknown[]) => void;
    setSelectedUtxo: (...a: unknown[]) => void;
  } {
    return (component as unknown as { orch: ReturnType<typeof orch> }).orch;
  }

  /**
   * Wait for the page's debounced form sync to have handed the current form
   * to the orchestrator, which Mint waits for (formSettled).
   */
  async function formSynced(): Promise<void> {
    await vi.waitFor(() => {
      if (!(component as unknown as { formSettled(): boolean }).formSettled()) throw new Error('form not synced yet');
    }, { timeout: 2_000, interval: 25 });
  }

  /** Drive the component's snapshot signal directly. */
  function setSnap(over: Partial<InscribeSnapshot>): void {
    (component as unknown as { snap: { set(s: InscribeSnapshot): void } }).snap.set(snapshot(over));
  }

  beforeEach(() => {
    TestBed.resetTestingModule();

    cat21 = {
      getUtxos: vi.fn(() => of([])),
      postTransaction: vi.fn(() => of('txid')),
      recommendedFees$: new BehaviorSubject<unknown>(null),
    };
    pastMintsRecord = vi.fn();

    const wallet = {
      type: KnownOrdinalWalletType.xpub,
      ordinalsAddress: walletAddress,
      paymentAddress: walletAddress,
      paymentPublicKey: hex.encode(dummy.dummyPublicKey),
    };
    walletSubject = new BehaviorSubject<unknown>(wallet);

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        // The list's order and page are query parameters, so the component
        // injects Router + ActivatedRoute.
        provideRouter([]),
        { provide: NgbModal, useValue: { open: vi.fn() } },
        {
          provide: WalletService,
          // walletReadiness$ derives from connectedWallet$ in the real service,
          // so the stand-in mirrors that: a connected identity is ready, and
          // nothing connected is disconnected. Shaped from the SDK's published
          // WalletReadiness union, not invented here.
          useValue: {
            connectedWallet$: walletSubject,
            requestWalletConnect: vi.fn(),
            disconnectWallet: vi.fn(),
            walletReadiness$: walletSubject.pipe(
              map((w) => (w === null ? { state: 'disconnected' as const } : { state: 'ready' as const, wallet: w })),
            ),
          },
        },
        { provide: bitcoinNetwork, useValue: Network.Regtest },
        { provide: Cat21Service, useValue: cat21 },
        { provide: UtxoContentScanner, useValue: { states$: new BehaviorSubject(new Map()), autoScan: vi.fn(), reset: vi.fn(), scan: vi.fn(() => of(undefined)), classify: vi.fn(() => Promise.resolve('clean')) } },
        { provide: CubesDataService, useValue: { getCursor: () => of({}), getInscriptions: () => of({ inscriptions: [], totalInscriptions: 0, currentPage: 1, itemsPerPage: 12 }) } },
        { provide: CubeSuggestionService, useValue: { getCubeSuggestion: () => of(null) } },
        { provide: InscriptionLookupService, useValue: { lookupById: () => of(null) } },
        { provide: PriceService, useValue: { getBtcUsd: () => of(null) } },
        { provide: PastMintsService, useValue: { record: pastMintsRecord, moveReplaced: () => undefined } },
        // Stand-in for the browser image probe: any id ending in `i1` is a
        // side that does not render, everything else does.
        {
          provide: SideImageProbeService,
          useValue: {
            probe: (ids: readonly string[]) =>
              of(Object.fromEntries(ids.map((id) => [id, id.endsWith('i1') ? 'black' : 'ok']))),
          },
        },
      ],
    });

    component = TestBed.runInInjectionContext(() => new StartComponent());

    // Neutralize the real orchestrator's mutating setters so the wallet /
    // form effects (and mint()'s setContent) don't re-emit through subscribe
    // and clobber the snapshot each test drives. mint is spied per-test.
    vi.spyOn(orch(), 'setWallet').mockResolvedValue(undefined);
    vi.spyOn(orch(), 'setFeeRate').mockReturnValue(undefined);
    vi.spyOn(orch(), 'setContent').mockReturnValue(undefined);
    vi.spyOn(orch(), 'setSelectedUtxo').mockReturnValue(undefined);

    // Drive the form to a valid state so canMint() is satisfied.
    (component as unknown as { mintFormData: { set(v: unknown): void } }).mintFormData.set({
      inscriptionId1: VALID_ID, inscriptionId2: VALID_ID, inscriptionId3: VALID_ID,
      inscriptionId4: VALID_ID, inscriptionId5: VALID_ID, inscriptionId6: VALID_ID,
      title: '', rotationSpeedX: '', rotationSpeedY: '', colorPane: '', bgColor1: '', bgColor2: '',
      feeRate: 10,
    });
    // Flush effects so the side image probe (a resource) has answered.
    TestBed.tick();
  });

  it('a side that does not render as an image blocks the mint and names the face', () => {
    const blackId = VALID_ID.slice(0, 64) + 'i1';
    (component as unknown as { mintFormData: { update(f: (v: Record<string, unknown>) => Record<string, unknown>): void } })
      .mintFormData.update((v) => ({ ...v, inscriptionId2: blackId }));
    TestBed.tick();
    setSnap({ state: 'ready', selectedUtxo: null });

    expect(component['blackFaces']()).toEqual([2]);
    expect(component['blackFacesLabel']()).toBe('Side 2 does not render as an image');
    expect(component['canOpenCheckout']()).toBe(false);
    expect(component['canMint']()).toBe(false);
  });

  describe('the largest cube', () => {
    type FormDriver = { mintFormData: { update(f: (v: Record<string, unknown>) => Record<string, unknown>): void }; cubeHtml(): string };
    const setTitle = (title: string) => {
      (component as unknown as FormDriver).mintFormData.update((v) => ({ ...v, title }));
      TestBed.tick();
      setSnap({ state: 'ready', selectedUtxo: null });
    };
    const bytesOf = (html: string) => new TextEncoder().encode(html).byteLength;
    /** `&` takes five bytes in the finished cube, the emoji four in UTF-8 and two in `length`. */
    const start = 'A & B 🧊 <"Würfel"> ';
    /** A title that makes the finished cube exactly `size` bytes. */
    const titleFor = (size: number) => {
      setTitle(start);
      return start + 'x'.repeat(size - bytesOf((component as unknown as FormDriver).cubeHtml()));
    };

    it('is offered for signing, and the gallery shows exactly these bytes', async () => {
      const title = titleFor(MAX_CUBE_BYTES);
      setTitle(title);
      const mintSpy = vi.spyOn(orch(), 'mint').mockResolvedValue({ commitTxId: 'c', revealTxId: 'r' });
      const contentSpy = vi.mocked(orch().setContent);
      await formSynced();
      expect(component['titleTooLong']()).toBe(false);
      expect(component['canOpenCheckout']()).toBe(true);

      await component.mint();

      expect(mintSpy).toHaveBeenCalledTimes(1);
      const { body } = (contentSpy.mock.lastCall![0] as { source: { body: Uint8Array<ArrayBuffer> } }).source;
      expect(body.byteLength).toBe(MAX_CUBE_BYTES);
      expect(parseCube(new TextDecoder().decode(body))).toContainEqual({ trait_type: 'Title', value: title });
      vi.stubGlobal('fetch', vi.fn(async () => new Response(body)));
      try {
        expect(await fetchCubeSrcdoc('id-largest', 'https://ordinals.com/preview/')).toContain(escapeCubeTitle(title));
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('one byte more is not offered for signing', async () => {
      setTitle(titleFor(MAX_CUBE_BYTES + 1));
      const mintSpy = vi.spyOn(orch(), 'mint').mockResolvedValue({ commitTxId: 'c', revealTxId: 'r' });
      await formSynced();
      expect(bytesOf((component as unknown as FormDriver).cubeHtml())).toBe(MAX_CUBE_BYTES + 1);
      expect(component['titleTooLong']()).toBe(true);
      expect(component['canOpenCheckout']()).toBe(false);
      expect(component['canMint']()).toBe(false);

      await component.mint();

      expect(mintSpy).toHaveBeenCalledTimes(0);
    });
  });

  it('threads the psbtPrompt callback into InscribeMintOrchestrator.mint()', async () => {
    const mintSpy = vi.spyOn(orch(), 'mint').mockResolvedValue({ commitTxId: 'c', revealTxId: 'r' });
    // Ready + auto recommendation → canMint() is true so mint() reaches the orchestrator.
    setSnap({ state: 'ready', selectedUtxo: null });
    await formSynced();

    await component.mint();

    expect(mintSpy).toHaveBeenCalledTimes(1);
    const promptArg = mintSpy.mock.calls[0][0];
    expect(typeof promptArg).toBe('function');
    expect(pastMintsRecord).toHaveBeenCalledTimes(1);
    expect(pastMintsRecord).toHaveBeenCalledWith({ commitTxId: 'c', revealTxId: 'r', ordinalsAddress: walletAddress, inscriptionIds: expect.arrayContaining([VALID_ID]) });
  });

  it('submitSignedPsbt closes the export modal with the trimmed pasted PSBT', () => {
    const close = vi.fn();
    (component as unknown as { psbtModalRef: { close(v: string): void } }).psbtModalRef = { close };
    const dummy = getDummyKeypair(toScureNetwork(Network.Regtest));
    const tx = new Transaction();
    tx.addInput({ txid: 'a'.repeat(64), index: 0, witnessUtxo: { script: p2wpkh(dummy.dummyPublicKey).script, amount: 10_000n } });
    tx.addOutput({ script: p2wpkh(dummy.dummyPublicKey).script, amount: 9_000n });
    const exported = tx.toPSBT();
    tx.sign(dummy.dummyPrivateKey);
    const signed = base64.encode(tx.toPSBT());
    (component as unknown as { psbtUnsigned: WritableSignal<unknown> }).psbtUnsigned.set({ base64: base64.encode(exported), hex: hex.encode(exported) });
    component.setSignedPsbtInput(`  ${signed}  `);
    component.submitSignedPsbt();
    expect(close).toHaveBeenCalledExactlyOnceWith(signed);
  });

  it('rejects a non-finite or over-ceiling feeRate (guards the SDK 1000 sat/vB gate)', () => {
    const c = component as unknown as { mintFormData: { update(fn: (v: Record<string, unknown>) => Record<string, unknown>): void }; mintForm: () => { valid(): boolean } };
    const setFee = (feeRate: unknown) => c.mintFormData.update((v) => ({ ...v, feeRate }));
    setFee(10);
    expect(c.mintForm().valid()).toBe(true);
    setFee(1001);
    expect(c.mintForm().valid()).toBe(false);
    setFee(Infinity);
    expect(c.mintForm().valid()).toBe(false);
  });

  it('drives the gate off the EFFECTIVE funding coin: manual pick, then the safe auto-pick fallback', () => {
    const c = component as unknown as { selectedRow(): unknown };
    // Manual pick → a row is selected.
    setSnap({ selectedUtxo: fakeUtxo });
    expect(c.selectedRow()).not.toBeNull();

    // No manual pick, but the recommendation still auto-picks a content-clean
    // coin → the effective coin (and its row) stays resolved. The footgun fix.
    setSnap({ selectedUtxo: null, fundingRecommendation: { status: 'auto', recommended: fakeUtxo, candidates: [fakeUtxo] } as unknown as InscribeSnapshot['fundingRecommendation'] });
    expect(c.selectedRow()).not.toBeNull();

    // No manual pick AND nothing safe to auto-pick (expert-required: the
    // reader has to pick) → the row clears.
    setSnap({ selectedUtxo: null, fundingRecommendation: { status: 'expert-required', recommended: null, candidates: [fakeUtxo] } as unknown as InscribeSnapshot['fundingRecommendation'] });
    expect(c.selectedRow()).toBeNull();
  });

  it('funds from the coin the SDK resolves: a pick that no longer covers gives way to the recommendation', async () => {
    const c = component as unknown as { effectiveFundingUtxo(): { txid: string; vout: number } | null; canMint(): boolean };
    await formSynced();
    // The reader picked a coin that covered at an earlier fee rate and no longer
    // does. The SDK's mint() drops such a pick for the recommendation, so the
    // coin the summary, the breakdown and the Mint button describe has to be
    // the recommendation too, not the stale pick.
    const tooSmall = electrsConfirmedUtxoFixture({ txid: 'd'.repeat(64), vout: 1, value: FUNDING_REQUIREMENT_SATS - 1 });
    setSnap({
      selectedUtxo: tooSmall,
      fundingRecommendation: { status: 'auto', recommended: fakeUtxo, candidates: [fakeUtxo, tooSmall] } as unknown as InscribeSnapshot['fundingRecommendation'],
    });
    expect(c.effectiveFundingUtxo()).toEqual({ ...fakeUtxo });
    expect(c.canMint()).toBe(true);

    // On expert-required the same stale pick leaves no coin at all: the SDK
    // spends nothing it was not explicitly given, so Mint stays disabled.
    setSnap({
      selectedUtxo: tooSmall,
      fundingRecommendation: { status: 'expert-required', recommended: fakeUtxo, candidates: [fakeUtxo, tooSmall] } as unknown as InscribeSnapshot['fundingRecommendation'],
    });
    expect(c.effectiveFundingUtxo()).toBeNull();
    expect(c.canMint()).toBe(false);
  });

  it('a fees-endpoint error degrades recommendedFees to null and never breaks the checkout total', () => {
    // Regression guard for the money-screen footgun surfaced on the round's last
    // capture: `recommendedFees` is a toSignal of the SDK fees stream, read in the
    // checkout template. On regtest rbitcoin has no /api/v1/fees/recommended (and a
    // prod hiccup does the same), the stream errors, and WITHOUT a catchError
    // toSignal RE-THROWS on read: taking down the whole checkout's change
    // detection so the cost/breakdown/Mint button stop rendering. The fee tiers are
    // a convenience (the fee-rate input works without them), so this must degrade
    // to null, never to a dead screen.
    const c = component as unknown as { recommendedFees(): unknown; totalSpendSats(): number | null };

    // A viable snapshot → the checkout total resolves (the preview's 3000).
    setSnap({ state: 'ready', selectedUtxo: null });
    expect(c.totalSpendSats()).toBe(3000);

    // The fees stream errors.
    cat21.recommendedFees$.error(new Error('endpoint does not exist "/v1/fees/recommended"'));

    // It must degrade to null, not re-throw (the throw is what killed the checkout).
    expect(() => c.recommendedFees()).not.toThrow();
    expect(c.recommendedFees()).toBeNull();
    // And the cost total still renders: it does not depend on the fee tiers.
    expect(c.totalSpendSats()).toBe(3000);
  });

  it('the fee tiles and the marker follow the field, as the SDK decides them', () => {
    // Seam test, load-bearing: matchFeeTiers and feeTierMarkerPosition are the
    // SDK's, this pins that the page feeds them the FIELD's value (typed text
    // included) and the live recommendations, not a value of its own.
    // api.ordpool.space/api/v1/fees/recommended, 2026-12-12T09:32:21Z (the SDK's
    // fee-tier-marker.spec.ts capture): two pairs of tiers on the same rate.
    cat21.recommendedFees$.next({ fastestFee: 3, halfHourFee: 3, hourFee: 1, economyFee: 1, minimumFee: 1 });
    const c = component as unknown as {
      onFeeRateInput(raw: string): void;
      pickFeeRate(rate: number): void;
      selectedFeeTiers(): string[];
      feeMarkerPosition(): number | null;
    };

    // A typed rate equal to a pair selects both tiles; the marker sits between them.
    c.onFeeRateInput('1');
    expect(c.selectedFeeTiers()).toEqual(['economyFee', 'hourFee']);
    expect(c.feeMarkerPosition()).toBe(0.25);

    // A click on a tile selects it and its twin.
    c.pickFeeRate(3);
    expect(c.selectedFeeTiers()).toEqual(['halfHourFee', 'fastestFee']);
    expect(c.feeMarkerPosition()).toBe(0.75);

    // A rate between the tiles selects none; the marker shows where it lies.
    c.onFeeRateInput('2');
    expect(c.selectedFeeTiers()).toEqual([]);
    expect(c.feeMarkerPosition()).toBe(0.5);

    // A comma rate reads like a dot rate.
    c.onFeeRateInput('1,0');
    expect(c.selectedFeeTiers()).toEqual(['economyFee', 'hourFee']);

    // Text under the relay floor still places the marker, at the left edge.
    c.onFeeRateInput('0,05');
    expect(c.selectedFeeTiers()).toEqual([]);
    expect(c.feeMarkerPosition()).toBe(0);
  });

  it('without recommendations no tile is selected and the marker is hidden', () => {
    const c = component as unknown as {
      onFeeRateInput(raw: string): void;
      selectedFeeTiers(): string[];
      feeMarkerPosition(): number | null;
    };
    c.onFeeRateInput('3');
    expect(c.selectedFeeTiers()).toEqual([]);
    expect(c.feeMarkerPosition()).toBeNull();
  });

  it('craftAnotherCube keeps the six sides in place until the next suggestion lands (no empty interlude)', () => {
    const c = component as unknown as {
      mintFormData: { (): Record<string, string>; update(fn: (v: Record<string, string>) => Record<string, string>): void };
      craftAnotherCube(): void;
    };
    const sides = { inscriptionId1: 'a', inscriptionId2: 'b', inscriptionId3: 'c', inscriptionId4: 'd', inscriptionId5: 'e', inscriptionId6: 'f' };
    c.mintFormData.update((v) => ({ ...v, ...sides }));
    c.craftAnotherCube();
    // The old cube stays previewable while the suggestion reloads; the
    // suggestion effect replaces exactly this snapshot when it resolves.
    for (const [k, v] of Object.entries(sides)) expect(c.mintFormData()[k]).toBe(v);
  });

  it('shows the cube-worded single-address custody caveat only when the wallet uses one address', () => {
    // Detection is ground truth (usesSingleAddress compares the two addresses
    // actually returned), never a hardcoded list.
    const c = component as unknown as { custodyCaveat(): string | null };

    // The default mock wallet returns ONE address for both roles → caveat fires,
    // and it is cube-worded (not the SDK's 'cats' default).
    const caveat = c.custodyCaveat();
    expect(caveat).toContain('your cubes at one address');
    expect(caveat).toContain('cubes.haushoppe.art');
    expect(caveat).not.toContain('your cats at one address');

    // A wallet that hands out DISTINCT payment + ordinals addresses clears it.
    walletSubject.next({
      type: KnownOrdinalWalletType.xverse,
      ordinalsAddress: 'bcrt1p_ordinals_side_distinct_from_payment',
      paymentAddress: 'bcrt1q_payment_side_distinct_from_ordinals',
    });
    expect(c.custodyCaveat()).toBeNull();
  });
});
