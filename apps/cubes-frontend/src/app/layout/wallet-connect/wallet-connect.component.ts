import { ChangeDetectorRef, Component, DestroyRef, TemplateRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NgbModal, NgbModalRef, NgbPopover, NgbPopoverModule } from '@ng-bootstrap/ng-bootstrap';
// From the main entry `ordpool-sdk`: it carries the stateful `WalletService`
// class (the `/core` subpath ships only the pure helpers + orchestrators).
// Both dist outputs are built by the SDK's prepare hook at install time.
import {
  CONNECT_BUTTON_ACCESSIBLE_NAME, CONNECT_BUTTON_LABEL, CONNECT_PANEL_HEADING,
  KnownOrdinalWallets, KnownOrdinalWalletType, makeWatchOnlyProbe, toWalletRequestError,
  WalletCapability, WalletPickerView, walletPickerView, WalletRequestError, WalletService,
  WatchOnlyScriptType,
} from 'ordpool-sdk';

import { cat21Config } from '../../shared/sdk-tokens';

import { environment } from '../../../environments/environment';
import { CopyId } from '../copy-id';

/**
 * What the dialog says when a wallet did not connect: the wallet's own words
 * behind the fact, or the fact alone when it gave none. The `message` of a
 * `WalletRequestError` is for a log and can be JSON or a bare code.
 */
function connectFailure(err: unknown): string {
  const failure = toWalletRequestError(err);
  const words = failure instanceof WalletRequestError ? failure.walletMessage : failure.message;
  return words === null ? 'Connection failed.' : `Connection failed: ${words}`;
}

/**
 * Always-visible wallet-connect widget for the app-shell header.
 * NgbModal for the picker, NgbPopover for the connected-state menu.
 *
 * The picker is the SDK's `walletPickerRows()` verbatim: it offers
 * exactly the wallets that can inscribe on this device (platform is a
 * filter, never a badge), each as one row of logo + name + one button,
 * with the button label owned by the SDK so the three sites cannot
 * drift. A row carries no capability detail before connect: the
 * single-action list already excludes anything that can't inscribe, so
 * there is nothing to warn about at login.
 *
 * Extra vs cat21-indexer: subscribes to `walletConnectRequested$` so
 * any consumer (e.g. the Mint CTA in start.component) can trigger the
 * picker from a distance via `walletService.requestWalletConnect()`.
 */
@Component({
  selector: 'app-wallet-connect',
  templateUrl: './wallet-connect.component.html',
  styleUrls: ['./wallet-connect.component.scss'],
  imports: [NgbPopoverModule, CopyId],
})
export class WalletConnectComponent {
  private readonly walletService = inject(WalletService);
  private readonly sdkConfig = inject(cat21Config);
  private readonly modalService = inject(NgbModal);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  /**
   * The connect control's strings, identical on every family site (SDK):
   * the button shows a wallet icon + the bare verb, the panel it opens says
   * the noun in full, and the button's accessible name carries the noun too
   * because a screen reader never sees the icon. Label and accessible name
   * are deliberately different; the icon is cubes' own.
   */
  protected readonly connectButtonLabel = CONNECT_BUTTON_LABEL;
  protected readonly connectButtonAccessibleName = CONNECT_BUTTON_ACCESSIBLE_NAME;
  protected readonly connectPanelHeading = CONNECT_PANEL_HEADING;

  protected readonly connectedWallet = toSignal(this.walletService.connectedWallet$, { initialValue: null });
  protected readonly wallets = toSignal(this.walletService.wallets$, {
    initialValue: { installedWallets: [], notInstalledWallets: [] },
  });

  /**
   * The connect dialog straight from the SDK's `walletPickerView`: the rows
   * usable on this device (inscription-capable wallets, matrix order, each
   * tagged connect / install / open-in-app / connect-xpub with its button
   * label), the other platform's wallets under their heading, and the
   * "No wallet detected" line exactly when no provider is detected. The page
   * renders it verbatim. `walletPickerView` runs its own provider detection
   * over `window`; reading `this.wallets()` here is the recompute trigger, so
   * the view re-evaluates while `wallets$` polls detection during the first
   * seconds after load (a wallet extension can inject late).
   *
   * The other platform's wallets are shown, not hidden: hiding them told
   * someone holding Leather on a phone that we do not support Leather.
   */
  protected readonly view = computed<WalletPickerView>(() => {
    this.wallets(); // re-emit trigger: recompute when runtime detection changes
    return walletPickerView({
      win: typeof window !== 'undefined' ? window : undefined,
      capability: WalletCapability.Inscription,
      currentUrl: typeof window !== 'undefined' ? window.location.href : undefined,
    });
  });

  /** True when the connected wallet's address prefix doesn't match
   *  the configured network (mainnet/regtest/testnet). Drives the
   *  red banner in the popover. */
  protected readonly networkMismatch = toSignal(this.walletService.networkMismatch$, { initialValue: false });
  protected readonly expectedNetworkGroup = this.walletService.expectedNetworkGroup;

  protected readonly knownOrdinalWallets = KnownOrdinalWallets;
  protected readonly connectButtonDisabled = signal(false);
  protected readonly connectError = signal<string | null>(null);

  // --- Watch-only (xpub) paste-connect state ------------------------------
  /** True while the paste-xpub form is expanded inside the connect modal. */
  protected readonly xpubOpen = signal(false);
  /** The pasted account extended public key. */
  protected readonly xpubInput = signal('');
  /** True once the SDK reports the key is script-type-ambiguous (plain
   *  xpub/tpub), which is when the account-type <select> is shown. */
  protected readonly xpubNeedsScriptType = signal(false);
  protected readonly xpubScriptType = signal<WatchOnlyScriptType>('p2tr');
  protected readonly xpubError = signal<string | null>(null);
  protected readonly xpubConnecting = signal(false);

  private readonly connectTemplate = viewChild.required<TemplateRef<unknown>>('connectModal');
  private modalRef: NgbModalRef | undefined;

  constructor() {
    // Remote trigger: consumers call walletService.requestWalletConnect()
    // to open the picker from anywhere in the app (e.g. Mint CTA).
    this.walletService.walletConnectRequested$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.open());

    // Close the modal as soon as a wallet lands. Belt-and-suspenders
    // beyond the closeModal() in the connect handler, in case the
    // connect flow resolves out-of-band.
    effect(() => {
      if (this.connectedWallet()) this.closeModal();
    });
  }

  open(): void {
    if (this.modalRef) return; // already open: remote-trigger no-op
    this.connectButtonDisabled.set(false);
    this.connectError.set(null);
    this.xpubOpen.set(false);
    this.modalRef = this.modalService.open(this.connectTemplate(), {
      ariaLabelledBy: 'wallet-connect-title',
      centered: true,
    });
    // ng-bootstrap settles `result` on close and REJECTS it on dismiss (Escape
    // with reason 1, a backdrop click, the X button). A dismiss is the reader
    // closing the picker, an outcome like a close, so both paths clear the
    // ref; a bare `.finally()` would leave the rejection unhandled.
    const forget = (): void => { this.modalRef = undefined; };
    this.modalRef.result.then(forget, forget);
  }

  closeModal(): void {
    this.modalRef?.close();
    this.modalRef = undefined;
    this.connectButtonDisabled.set(false);
  }

  connectWallet(type: KnownOrdinalWalletType): void {
    // Unisat / most wallets: disable while a connect is in flight so
    // the user can't spam the extension's single popup.
    if (type !== KnownOrdinalWalletType.leather) {
      this.connectButtonDisabled.set(true);
    }
    this.connectError.set(null);
    this.walletService.connectWallet(type)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.closeModal();
          // Zoneless safety: the wallet's connect resolution often
          // fires outside any tracked context (extension postMessage
          // → tap() → connectedWallet$.next). Nudge CD so the header
          // button repaints immediately.
          this.cdr.markForCheck();
        },
        error: (err) => {
          this.connectError.set(connectFailure(err));
          this.connectButtonDisabled.set(false);
          this.cdr.markForCheck();
        },
      });
  }

  /** Expand the paste-xpub form (from the watch-only row's Connect button). */
  openXpubForm(): void {
    this.xpubOpen.set(true);
    this.xpubInput.set('');
    this.xpubNeedsScriptType.set(false);
    this.xpubScriptType.set('p2tr');
    this.xpubError.set(null);
    this.xpubConnecting.set(false);
  }

  cancelXpubForm(): void {
    this.xpubOpen.set(false);
    this.xpubError.set(null);
  }

  setXpubInput(value: string): void {
    this.xpubInput.set(value);
    // A fresh key is re-evaluated from scratch: a SLIP-132 prefix (ypub /
    // zpub) implies its type, so clear the ambiguity latch and any prior
    // error instead of forwarding a scriptType chosen for a previous key.
    this.xpubNeedsScriptType.set(false);
    this.xpubError.set(null);
  }

  setXpubScriptType(value: string): void {
    this.xpubScriptType.set(value as WatchOnlyScriptType);
  }

  /**
   * Connect a watch-only wallet from the pasted account extended public key.
   * Composes the SDK's `connectXpub` (derive + scan + auto-pick) with an
   * electrs probe wired to this app's mempool API. On the SDK's
   * `script-type-ambiguous` error (a plain xpub/tpub), reveal the
   * account-type picker and let the user retry, mirroring the cat21 sites.
   */
  connectXpub(): void {
    const extendedPublicKey = this.xpubInput().trim();
    if (!extendedPublicKey) {
      this.xpubError.set('Paste your account extended public key (xpub / ypub / zpub / tpub) first.');
      return;
    }
    this.xpubError.set(null);
    this.xpubConnecting.set(true);
    // Only forward scriptType once the SDK has told us the key is
    // ambiguous: a SLIP-132 prefix (ypub/zpub/…) implies the type, and
    // passing a conflicting one throws.
    const scriptType = this.xpubNeedsScriptType() ? this.xpubScriptType() : undefined;
    this.walletService.connectXpub({
      extendedPublicKey,
      scriptType,
      probe: makeWatchOnlyProbe({
        // esplora lives behind the `/api` prefix on our backend (electrs);
        // makeWatchOnlyProbe hits `${esploraApiUrl}/address/:a/utxo`.
        esploraApiUrl: `${environment.mempoolApiUrl}/api`,
        ordApiUrl: this.sdkConfig.ordApiUrl,             // full ord: inscriptions, runes, rare sats
        cat21OrdApiUrl: this.sdkConfig.cat21OrdApiUrl,   // cat21-ord: cats
        contentScan: this.sdkConfig.contentScan,         // the same network and palindrome setting as the scanner
      }),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.xpubConnecting.set(false);
          // connectedWallet$ fires → the constructor effect closes the modal.
          this.cdr.markForCheck();
        },
        error: (err) => {
          this.xpubConnecting.set(false);
          // Branch on the SDK's stable WatchOnlyDeriveError.code, not the
          // human-readable message (free to change). `code` is a plain string
          // field, cross-realm safe, so no instanceof is needed.
          const code = (err as { code?: string } | null)?.code;
          const msg = err instanceof Error ? err.message : String(err);
          if (code === 'script-type-ambiguous') {
            this.xpubNeedsScriptType.set(true);
            this.xpubError.set('This looks like a plain xpub/tpub. Pick the account type (Taproot is recommended for ordinals), then connect again.');
          } else {
            this.xpubError.set(msg);
          }
          this.cdr.markForCheck();
        },
      });
  }

  disconnect(popover: NgbPopover): void {
    popover.close();
    this.walletService.disconnectWallet();
  }
}
