/**
 * @test-kind unit
 * Real:   WalletConnectComponent class through Angular DI (no template), detectWalletPlatform
 *         and the connect strings from ordpool-sdk
 * Faked:  WalletService -> hand-built object with the members the component reads and a
 *         connectXpub and a connectWallet spy (shape: the fields the component touches, no capture); a refused
 *         connect runs the SDK's real connectWallet against a Leather provider that rejects; NgbModal and
 *         ChangeDetectorRef -> empty stand-ins; cat21Config -> example.test ord URLs
 * Proves: watch-only connect hands the pasted key and the picked script type to
 *         connectXpub, re-asks on an ambiguous key, guards an empty key; a wallet that does not
 *         connect is quoted in its own words, never as JSON or a code; detectWalletPlatform
 *         classifies iPad, Mac, iPhone and Windows user agents
 */
import { ChangeDetectorRef, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import {
  CONNECT_BUTTON_ACCESSIBLE_NAME, CONNECT_BUTTON_LABEL, CONNECT_PANEL_HEADING,
  detectWalletPlatform, KnownOrdinalWalletType, Network, WalletPlatform, WalletRequestError, WalletService,
} from 'ordpool-sdk';

import { cat21Config } from '../../shared/sdk-tokens';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WalletConnectComponent } from './wallet-connect.component';

/**
 * Exercises the real component logic without rendering its template:
 * the component class is constructed through DI (TestBed.inject) with a
 * mocked WalletService, so `connectXpub()` runs against a spy. Pins the
 * args handed to WalletService.connectXpub and the script-type-ambiguous
 * retry, per wallet-picker-watch-only-shared.md.
 */
describe('WalletConnectComponent: watch-only connect', () => {
  let connectXpub: ReturnType<typeof vi.fn>;
  let connectWallet: ReturnType<typeof vi.fn>;
  let component: WalletConnectComponent;

  beforeEach(() => {
    TestBed.resetTestingModule();
    connectXpub = vi.fn();
    connectWallet = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: WalletService,
          useValue: {
            connectedWallet$: new BehaviorSubject<unknown>(null),
            wallets$: new BehaviorSubject({ installedWallets: [], notInstalledWallets: [] }),
            networkMismatch$: new BehaviorSubject(false),
            expectedNetworkGroup: 'mainnet',
            walletConnectRequested$: new Subject<void>(),
            getInstalledWallets: () => ({ installedWallets: [], notInstalledWallets: [] }),
            connectXpub,
            connectWallet,
          },
        },
        { provide: NgbModal, useValue: {} },
        { provide: ChangeDetectorRef, useValue: { markForCheck: () => undefined } },
        { provide: cat21Config, useValue: { ordApiUrl: 'https://ord.example.test', cat21OrdApiUrl: 'https://cat21.example.test' } },
      ],
    });
    // Construct the class in an injection context (so `inject()` /
    // `toSignal` / `effect` resolve) WITHOUT the injector instantiating a
    // component; the latter would demand a resolved template, which this
    // template-compiler-free vitest setup does not provide.
    component = TestBed.runInInjectionContext(() => new WalletConnectComponent());
  });

  it('connects directly when the key prefix implies the script type', () => {
    component.setXpubInput('  zpubEXAMPLE  ');
    connectXpub.mockReturnValueOnce(of({
      type: KnownOrdinalWalletType.xpub, ordinalsAddress: 'a', paymentAddress: 'b',
    }));

    component.connectXpub();

    expect(connectXpub).toHaveBeenCalledWith({
      extendedPublicKey: 'zpubEXAMPLE',
      scriptType: undefined,
      probe: expect.any(Function),
    });
    expect((component as unknown as { xpubNeedsScriptType(): boolean }).xpubNeedsScriptType()).toBe(false);
    expect((component as unknown as { xpubConnecting(): boolean }).xpubConnecting()).toBe(false);
  });

  it('reveals the account-type picker on an ambiguous key, then retries with the chosen scriptType', () => {
    component.setXpubInput('xpubEXAMPLE');

    connectXpub.mockReturnValueOnce(throwError(() => Object.assign(
      new Error('Watch-only: this key prefix (xpub/tpub) is script-type-ambiguous; pass scriptType'),
      // The SDK throws WatchOnlyDeriveError carrying a stable `code`; the
      // component branches on it, not on the (free-to-change) message.
      { code: 'script-type-ambiguous' },
    )));
    component.connectXpub();

    expect(connectXpub).toHaveBeenNthCalledWith(1, {
      extendedPublicKey: 'xpubEXAMPLE',
      scriptType: undefined,
      probe: expect.any(Function),
    });
    expect((component as unknown as { xpubNeedsScriptType(): boolean }).xpubNeedsScriptType()).toBe(true);
    expect((component as unknown as { xpubError(): string | null }).xpubError()).toContain('account type');

    component.setXpubScriptType('p2tr');
    connectXpub.mockReturnValueOnce(of({
      type: KnownOrdinalWalletType.xpub, ordinalsAddress: 'a', paymentAddress: 'b',
    }));
    component.connectXpub();

    expect(connectXpub).toHaveBeenNthCalledWith(2, {
      extendedPublicKey: 'xpubEXAMPLE',
      scriptType: 'p2tr',
      probe: expect.any(Function),
    });
  });

  it('re-evaluates a freshly pasted key: editing after an ambiguous xpub clears the script-type latch', () => {
    component.setXpubInput('xpubEXAMPLE');
    connectXpub.mockReturnValueOnce(throwError(() => Object.assign(
      new Error('Watch-only: this key prefix (xpub/tpub) is script-type-ambiguous; pass scriptType'),
      // The SDK throws WatchOnlyDeriveError carrying a stable `code`; the
      // component branches on it, not on the (free-to-change) message.
      { code: 'script-type-ambiguous' },
    )));
    component.connectXpub();
    expect((component as unknown as { xpubNeedsScriptType(): boolean }).xpubNeedsScriptType()).toBe(true);

    // Paste a SLIP-132 key next: the latch must reset so no scriptType is forced.
    component.setXpubInput('zpubEXAMPLE');
    expect((component as unknown as { xpubNeedsScriptType(): boolean }).xpubNeedsScriptType()).toBe(false);

    connectXpub.mockReturnValueOnce(of({
      type: KnownOrdinalWalletType.xpub, ordinalsAddress: 'a', paymentAddress: 'b',
    }));
    component.connectXpub();
    expect(connectXpub).toHaveBeenLastCalledWith(expect.objectContaining({ scriptType: undefined }));
  });

  it('takes the connect strings from the SDK and keeps label and accessible name distinct', () => {
    const c = component as unknown as { connectButtonLabel: string; connectButtonAccessibleName: string; connectPanelHeading: string };
    // Button: the bare verb (the icon carries the noun). Panel: the noun in full.
    expect(c.connectButtonLabel).toBe(CONNECT_BUTTON_LABEL);
    expect(c.connectPanelHeading).toBe(CONNECT_PANEL_HEADING);
    // A screen reader gets no icon, so the accessible name restores the noun.
    expect(c.connectButtonAccessibleName).toBe(CONNECT_BUTTON_ACCESSIBLE_NAME);
    expect(c.connectButtonAccessibleName).not.toBe(c.connectButtonLabel);
  });

  it.each<[string, unknown, string]>([
    ['Leather\'s JSON-RPC refusal', { jsonrpc: '2.0', id: '1', error: { code: 4001, message: 'User rejected request' } }, 'You declined the connection in your wallet.'],
    ['an Error with words', new Error('Wallet is locked'), 'Connection failed: Wallet is locked'],
    ['a refusal with a code and no words', { code: 4001 }, 'You declined the connection in your wallet.'],
    ['another code and no words', { code: -32603 }, 'Connection failed.'],
    ['an object nobody can read', { error: { code: -32603, data: { stack: 'x' } } }, 'Connection failed.'],
  ])('a wallet that does not connect, and what the dialog says: %s', async (_, thrown, sentence) => {
    // The SDK's own connect in front of a wallet that refuses with exactly this.
    vi.stubGlobal('LeatherProvider', { request: () => Promise.reject(thrown) });
    const storage = { getValue: () => null, setValue: () => undefined, removeItem: () => undefined };
    const wallets = new WalletService({ storage, network: Network.Regtest });
    connectWallet.mockImplementationOnce((type: KnownOrdinalWalletType) => wallets.connectWallet(type));
    component.connectWallet(KnownOrdinalWalletType.leather);
    const shown = () => (component as unknown as { connectError(): string | null }).connectError();
    try {
      await vi.waitFor(() => { expect(shown()).not.toBeNull(); }, { timeout: 10_000, interval: 50 });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(shown()).toBe(sentence);
  });

  // The SDK's connect hands these on as they are: Xverse's connector makes them itself.
  it.each<[string, WalletRequestError, string]>([
    ['a refusal of the SDK that carries the wallet\'s words', new WalletRequestError('connect: No account (code -32002)', { code: -32002, walletMessage: 'No account' }), 'Connection failed: No account'],
    ['a refusal whose message is for the log', new WalletRequestError('Request was cancelled', { code: null, walletMessage: null }), 'Connection failed.'],
  ])('what the dialog says about %s', (_, thrown, sentence) => {
    connectWallet.mockReturnValueOnce(throwError(() => thrown));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    component.connectWallet(KnownOrdinalWalletType.xverse);
    const logged = log.mock.calls;
    log.mockRestore();
    expect((component as unknown as { connectError(): string | null }).connectError()).toBe(sentence);
    // Its message stands in the console.
    expect(logged).toEqual([[`[cubes] connect failed: ${thrown.message}`]]);
  });

  it('a connect declined in Xverse says that it was declined, and the button takes the next click', async () => {
    // Xverse's whole answer to a declined address request is this bare word (ordpool-sdk, docs/wallet-providers-mapping.md, ERR-03).
    vi.stubGlobal('XverseProviders', { BitcoinProvider: { connect: () => Promise.reject('cancel') } });
    const storage = { getValue: () => null, setValue: () => undefined, removeItem: () => undefined };
    const wallets = new WalletService({ storage, network: Network.Regtest });
    connectWallet.mockImplementationOnce((type: KnownOrdinalWalletType) => wallets.connectWallet(type));
    const c = component as unknown as { connectError(): string | null; connectButtonDisabled(): boolean };
    component.connectWallet(KnownOrdinalWalletType.xverse);
    expect(c.connectButtonDisabled()).toBe(true);
    try {
      await vi.waitFor(() => { expect(c.connectError()).not.toBeNull(); }, { timeout: 10_000, interval: 50 });
    } finally {
      vi.unstubAllGlobals();
    }
    expect([c.connectError(), c.connectButtonDisabled()]).toEqual(['You declined the connection in your wallet.', false]);
  });

  it('guards an empty key: shows the paste hint and makes no wallet call', () => {
    component.setXpubInput('   ');
    component.connectXpub();
    expect((component as unknown as { xpubError(): string | null }).xpubError())
      .toBe('Paste your account extended public key (xpub / ypub / zpub / tpub) first.');

    // A subsequent valid attempt is the FIRST real call; the guarded one
    // never reached the wallet (positive-equality on the call count).
    component.setXpubInput('zpubEXAMPLE');
    connectXpub.mockReturnValueOnce(of({
      type: KnownOrdinalWalletType.xpub, ordinalsAddress: 'a', paymentAddress: 'b',
    }));
    component.connectXpub();
    expect(connectXpub).toHaveBeenCalledTimes(1);
    expect(connectXpub).toHaveBeenNthCalledWith(1, expect.objectContaining({ extendedPublicKey: 'zpubEXAMPLE' }));
  });
});

/**
 * The SDK's detectWalletPlatform() picks the wallet set (Desktop extensions
 * vs Mobile in-app deep-links) AND, in this component, which empty-state
 * footer copy shows. iPadOS Safari sends a desktop "Macintosh" UA, so the
 * maxTouchPoints tiebreak is what keeps iPads on the Mobile set. Pinned at
 * the cubes boundary because the footer's platform branch depends on it.
 */
describe('detectWalletPlatform', () => {
  const winWith = (userAgent: string, maxTouchPoints: number) =>
    ({ navigator: { userAgent, maxTouchPoints } }) as unknown as Window;
  const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Safari/604.1';

  it('classifies an iPad (Macintosh UA + touch points) as Mobile', () => {
    expect(detectWalletPlatform(winWith(MAC_UA, 5))).toBe(WalletPlatform.Mobile);
  });

  it('classifies a real Mac (Macintosh UA, no touch) as Desktop', () => {
    expect(detectWalletPlatform(winWith(MAC_UA, 0))).toBe(WalletPlatform.Desktop);
  });

  it('classifies an iPhone as Mobile via the UA token', () => {
    expect(detectWalletPlatform(winWith('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1', 5)))
      .toBe(WalletPlatform.Mobile);
  });

  it('classifies desktop Chrome on Windows as Desktop', () => {
    expect(detectWalletPlatform(winWith('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36', 0)))
      .toBe(WalletPlatform.Desktop);
  });
});

/**
 * Closing the picker without connecting. ng-bootstrap rejects a modal's
 * `result` on dismiss (Escape is reason 1, ModalDismissReasons.ESC), so the
 * component has to take that path as a close: the picker opens again on the
 * next click, and the rejection is handled (vitest fails the run on an
 * unhandled one, as the browser guard fails an e2e lane on "Uncaught (in
 * promise) 1").
 */
describe('WalletConnectComponent: dismissing the picker', () => {
  it('opens again after an Escape dismiss', async () => {
    TestBed.resetTestingModule();
    const opened: Array<{ result: Promise<unknown> }> = [];
    const open = vi.fn(() => {
      // The shape NgbModalRef.result has after an Escape: rejected with 1.
      const ref = { result: Promise.reject(1), close: () => undefined };
      opened.push(ref);
      return ref;
    });
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: WalletService,
          useValue: {
            connectedWallet$: new BehaviorSubject<unknown>(null),
            wallets$: new BehaviorSubject({ installedWallets: [], notInstalledWallets: [] }),
            networkMismatch$: new BehaviorSubject(false),
            expectedNetworkGroup: 'mainnet',
            walletConnectRequested$: new Subject<void>(),
            getInstalledWallets: () => ({ installedWallets: [], notInstalledWallets: [] }),
          },
        },
        { provide: NgbModal, useValue: { open } },
        { provide: ChangeDetectorRef, useValue: { markForCheck: () => undefined } },
        { provide: cat21Config, useValue: { ordApiUrl: 'https://ord.example.test', cat21OrdApiUrl: 'https://cat21.example.test' } },
      ],
    });
    const component = TestBed.runInInjectionContext(() => new WalletConnectComponent());
    // No template in this setup, so the dialog's template ref is a stand-in.
    (component as unknown as { connectTemplate: () => unknown }).connectTemplate = () => ({});

    component.open();
    await opened[0].result.catch((reason: unknown) => expect(reason).toBe(1));
    await Promise.resolve();

    component.open();
    expect(open).toHaveBeenCalledTimes(2);
    await opened[1].result.catch(() => undefined);
  });
});
