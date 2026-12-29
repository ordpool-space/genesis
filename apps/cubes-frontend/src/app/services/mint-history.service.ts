import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import {
  browserInscribeHistory,
  Cat21Service,
  esploraHistoryNode,
  esploraInscribeTransport,
  historyEntryTxid,
  type InscribeBroadcastTransport,
  isSettledEntry,
  loadWalletHistory,
  type OpenSend,
  OPEN_SEND_SENT,
  refreshWalletHistory,
  removeFromWalletHistory,
  resendFromWalletHistory,
  type WalletHistoryEntry,
  type WalletHistoryRefresh,
  type WalletHistoryStores,
  UtxoContentScanner,
} from 'ordpool-sdk';

import { bitcoinNetwork } from '../shared/sdk-tokens';
import { OpenSendsService } from './open-sends.service';

/** The pause before the next look at the entries that are not settled yet. It doubles every ten looks. */
export const LOOK_AGAIN_MS = 30_000;
const LOOK_AGAIN_MAX_MS = 5 * 60_000;

type Listing = Omit<WalletHistoryRefresh, 'saveError'>;
const NOTHING: Listing = { entries: [], checked: {}, unreadable: 0 };

/**
 * The mints of this browser, from the moment a transaction is signed or
 * exported (ordpool-sdk docs/wallet-history.md). The SDK stores the signed
 * pair before anything is sent and says what the node knows about it; this
 * service brings the storage, asks in a calm rhythm and holds the answer for
 * the page. Asking also sends a second transaction the network is missing.
 */
@Injectable({ providedIn: 'root' })
export class MintHistoryService {
  private readonly network = inject(bitcoinNetwork);
  private readonly sends = inject(OpenSendsService);
  private readonly scanner = inject(UtxoContentScanner);
  private readonly endpoint = `${inject(Cat21Service).mempoolApiUrl}/api`;
  private readonly node = esploraHistoryNode([this.endpoint]);

  /** `cube_signed_reveals_*` holds pairs a page without this list kept; the SDK reads and sends them from there. */
  private readonly keys = [`cube_wallet_history_${this.network}`, `cube_signed_reveals_${this.network}`] as const;
  private readonly stores: WalletHistoryStores = {
    storage: browserInscribeHistory(() => localStorage, this.keys[0]),
    earlier: browserInscribeHistory(() => localStorage, this.keys[1]),
  };

  /** What a mint sends through. It stores the pair itself, before the first send. */
  readonly transport: InscribeBroadcastTransport = esploraInscribeTransport([this.endpoint], { history: this.stores });

  private readonly kept = signal<Listing>(NOTHING);
  /** Exports the last look dropped. Their row stays until the page is loaded again. */
  private readonly dropped = signal<readonly WalletHistoryEntry[]>([]);

  /** Every mint this browser knows, newest first. */
  readonly entries = computed<WalletHistoryEntry[]>(() => {
    const byTxid = new Map([...this.dropped(), ...this.kept().entries].map((e) => [historyEntryTxid(e), e]));
    return [...byTxid.values()].sort((a, b) => b.createdAt - a.createdAt);
  });
  /** What the node last said, by the payment's txid. */
  readonly checked = computed<WalletHistoryRefresh['checked']>(() => ({
    ...Object.fromEntries(this.dropped().map((e) => [historyEntryTxid(e), { finding: 'exported-obsolete' as const }])),
    ...this.kept().checked,
  }));
  /** How many stored values are no mint. They stay stored. */
  readonly unreadable = computed(() => this.kept().unreadable);
  /** Only this page holds something that is still needed, or it is sending a signed transaction again. */
  readonly pageIsNeeded = computed(() => this.sending() || this.sends.isPageNeeded());
  private readonly sending = signal(false);
  /**
   * The page's list of open sends with what this history knows on top. Both
   * ask the node, each in a rhythm of its own. Only an entry the list cannot
   * judge yet takes the history's word: on what was sent or replaced the list
   * has the more exact sentence.
   */
  readonly openSends = computed(() => this.sends.open().map((entry): OpenSend => {
    const finding = entry.txid === null ? undefined : this.checked()[entry.txid]?.finding;
    return entry.state === 'unclear' && (finding === 'waiting' || finding === 'confirmed') ? { ...entry, state: 'sent', sentence: OPEN_SEND_SENT } : entry;
  }));

  private readonly takenOff = signal<ReadonlySet<string>>(new Set());
  /** The payments of the mints the reader took off the list. */
  readonly removed = this.takenOff.asReadonly();

  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private quietLooks = 0;
  private destroyed = false;

  constructor() {
    const otherTab = (event: StorageEvent) => {
      if (event.key === null || this.keys.some((key) => key === event.key)) void this.inTurn(() => this.reload());
    };
    window.addEventListener('storage', otherTab);
    // The browser's own question before the page goes. This service lives on every route, and so does what it asks about.
    const askBeforeUnload = (event: BeforeUnloadEvent) => {
      if (this.pageIsNeeded()) event.preventDefault();
    };
    window.addEventListener('beforeunload', askBeforeUnload);
    // The list of open sends stores too: a pair made again for a replaced payment, one the browser had no room for before,
    // and the way back of an amount. A browser tells only the other tabs about that.
    let amounts = '';
    const unsubscribe = this.sends.sends.subscribe((open) => {
      const known = new Set(this.entries().map(historyEntryTxid));
      // The transaction that brings an amount back is no mint of the history, so its id never gets known: there the change counts.
      const isNew = open.some((e) => e.amountBack !== 'sent' && e.txid !== null && !e.second?.onlyCopy && !known.has(e.txid));
      const before = amounts;
      amounts = open.flatMap((e) => (e.amountBack === null ? [] : [`${e.id} ${e.amountBack}`])).join();
      if (isNew || amounts !== before) void this.showSent();
    });
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      unsubscribe();
      clearTimeout(this.timer);
      window.removeEventListener('storage', otherTab);
      window.removeEventListener('beforeunload', askBeforeUnload);
    });
  }

  /**
   * Shows what is stored, then asks the node about it, again and again until
   * the block of every mint is deep enough. Then the page's list takes over
   * what an earlier page left open: an amount to get back needs no wallet, so
   * the button for it is there without one.
   */
  async start(): Promise<void> {
    await this.inTurn(() => this.reload());
    await this.refresh();
    await this.sends.sends.adopt(this.stores, this.network, { scan: this.scanner, catUtxoContent: this.scanner });
  }

  /**
   * Shows a mint that has just been sent. The node is asked at the next look:
   * the index behind it may need a moment to know a transaction, and a mint
   * must not read "Not found" seconds after it went out.
   */
  async showSent(): Promise<void> {
    await this.inTurn(() => this.reload());
    this.quietLooks = 0;
    this.plan();
  }

  /** Asks the node about every mint that is not settled and sends what is missing. */
  async refresh(): Promise<void> {
    this.quietLooks = 0;
    await this.look();
  }

  /** Sends a mint's kept transactions again. The reason for the reader when it did not work, else null. */
  async resend(txid: string): Promise<string | null> {
    this.sending.set(true);
    try {
      return await this.inTurn(async () => {
        const { failure, saveError, ...listing } = await resendFromWalletHistory(this.stores, txid, this.node, this.transport);
        this.show(listing, saveError);
        if (failure) console.error(`[cubes] ${txid} was not sent again: ${failure.errorMessage}`);
        return failure?.userMessage ?? null;
      });
    } finally {
      this.sending.set(false);
      this.plan();
    }
  }

  /** Takes a mint off the list, at the reader's request. */
  remove(txid: string): Promise<void> {
    return this.inTurn(async () => {
      await removeFromWalletHistory(this.stores, txid);
      this.takenOff.update((all) => new Set([...all, txid]));
      this.sends.closePayment(txid);
      await this.reload();
    });
  }

  private async look(): Promise<void> {
    await this.inTurn(async () => {
      try {
        const { saveError, ...listing } = await refreshWalletHistory(this.stores, this.node);
        this.show(listing, saveError);
      } catch (err) {
        console.error('[cubes] the stored mints could not be checked:', err);
      }
    });
    this.plan();
  }

  private show(listing: Listing, saveError: string | null): void {
    const before = this.kept().entries;
    const gone = before.filter((e) => listing.checked[historyEntryTxid(e)]?.finding === 'exported-obsolete');
    if (gone.length > 0) this.dropped.update((list) => [...list, ...gone]);
    if (saveError !== null) console.error(`[cubes] what the node said about the stored mints could not be saved: ${saveError}`);
    this.kept.set(listing);
  }

  /** The list as it is stored now, with what the node last said. */
  private async reload(): Promise<void> {
    try {
      const listing = await loadWalletHistory(this.stores);
      this.kept.update(({ checked }) => ({ ...listing, checked }));
    } catch (err) {
      console.error('[cubes] the stored mints could not be read:', err);
    }
  }

  /**
   * A mint one block deep keeps its transactions, because its block can still
   * fall out of the chain. Looking on until it is settled also makes the room
   * in the browser that a full one tells the reader to wait for.
   */
  private plan(): void {
    clearTimeout(this.timer);
    if (this.destroyed || !this.entries().some((e) => !isSettledEntry(e) && e.status !== 'not-sent')) return;
    const pause = Math.min(LOOK_AGAIN_MS * 2 ** Math.floor(this.quietLooks / 10), LOOK_AGAIN_MAX_MS);
    this.timer = setTimeout(() => {
      this.quietLooks += 1;
      void this.look();
    }, pause);
  }

  /** One after the other, so an older answer never lands on a newer one. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.queue.then(work);
    this.queue = mine.catch(() => undefined);
    return mine;
  }
}
