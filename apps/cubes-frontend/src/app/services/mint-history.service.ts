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
  pageQueue,
  readWalletHistory,
  recordWalletHistory,
  refreshWalletHistory,
  removeFromWalletHistory,
  resendFromWalletHistory,
  type SignedInscribePair,
  type WalletHistoryEntry,
  type WalletHistoryRefresh,
  type WalletHistoryStorage,
  type WalletHistoryStores,
} from 'ordpool-sdk';

import { bitcoinNetwork } from '../shared/sdk-tokens';
import { OpenSendsService } from './open-sends.service';

/** The pause before the next look at the entries that are not settled yet. It doubles every ten looks. */
export const LOOK_AGAIN_MS = 30_000;
const LOOK_AGAIN_MAX_MS = 5 * 60_000;

type Listing = Omit<WalletHistoryRefresh, 'saveError'>;
const NOTHING: Listing = { entries: [], checked: {}, unreadable: [] };

/** A list that lives as long as this page does. */
function pageStorage(): WalletHistoryStorage {
  let list: unknown = null;
  return { load: () => list, save: (history) => { list = history; }, exclusive: pageQueue() };
}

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
  private readonly endpoint = `${inject(Cat21Service).mempoolApiUrl}/api`;
  private readonly node = esploraHistoryNode([this.endpoint]);

  /** `cube_signed_reveals_*` holds pairs a page without this list kept; the SDK reads and sends them from there. */
  private readonly keys = [`cube_wallet_history_${this.network}`, `cube_signed_reveals_${this.network}`] as const;
  private readonly stores: WalletHistoryStores = {
    storage: browserInscribeHistory(() => localStorage, this.keys[0]),
    earlier: browserInscribeHistory(() => localStorage, this.keys[1]),
  };

  /**
   * Pairs the browser would not store although their payment may be out. They
   * are asked about and sent like the stored ones, and the page asks before it
   * goes while there is one.
   */
  private readonly held: WalletHistoryStores = { storage: pageStorage(), earlier: null };

  /** What a mint sends through. It stores the pair itself, before the first send. */
  readonly transport: InscribeBroadcastTransport = esploraInscribeTransport([this.endpoint], { history: this.stores });

  private readonly kept = signal<Listing>(NOTHING);
  private readonly heldHere = signal<Listing>(NOTHING);
  /** Exports the last look dropped. Their row stays until the page is loaded again. */
  private readonly dropped = signal<readonly WalletHistoryEntry[]>([]);

  /** Every mint this browser knows, newest first. */
  readonly entries = computed<WalletHistoryEntry[]>(() => {
    const byTxid = new Map([...this.dropped(), ...this.kept().entries, ...this.heldHere().entries].map((e) => [historyEntryTxid(e), e]));
    return [...byTxid.values()].sort((a, b) => b.createdAt - a.createdAt);
  });
  /** What the node last said, by the payment's txid. */
  readonly checked = computed<WalletHistoryRefresh['checked']>(() => ({
    ...Object.fromEntries(this.dropped().map((e) => [historyEntryTxid(e), { finding: 'exported-obsolete' as const }])),
    ...this.kept().checked,
    ...this.heldHere().checked,
  }));
  /** How many stored values are no mint. They stay stored. */
  readonly unreadable = computed(() => this.kept().unreadable.length);
  /** The page holds the only copy of a signed transaction, or is sending one. */
  readonly pageIsNeeded = computed(() => this.sending() || this.heldHere().entries.some((e) => e.status !== 'confirmed')
    || this.openSends().some((e) => !!e.second?.onlyCopy));
  private readonly sending = signal(false);
  /** The second transactions of the signed pairs the browser has stored. An export holds one too, but no signed payment yet. */
  private readonly storedReveals = computed<ReadonlySet<string>>(() =>
    new Set(this.kept().entries.flatMap((e) => (e.kind === 'inscribe' && e.status !== 'exported' && e.reveal.hex !== null ? [e.reveal.hex] : []))));
  /**
   * The page's list of open sends with what this history knows on top. It asks
   * the node in a rhythm of its own, and it may have stored a pair later on:
   * then the second transaction is not only here any more. Only an entry the
   * list cannot judge yet takes the history's word: on what was sent or
   * replaced the list has the more exact sentence.
   */
  readonly openSends = computed(() => this.sends.open().map((entry): OpenSend => {
    const finding = entry.txid === null ? undefined : this.checked()[entry.txid]?.finding;
    const isOut = finding === 'waiting' || finding === 'confirmed';
    const { second } = entry;
    const isSafe = isOut || (second?.onlyCopy != null && this.storedReveals().has(second.onlyCopy));
    return {
      ...entry,
      ...(isOut && entry.state === 'unclear' ? { state: 'sent', sentence: OPEN_SEND_SENT } : {}),
      second: second && isSafe ? { ...second, onlyCopy: null } : second,
    };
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
    // The list of open sends stores a pair of its own when a first transaction was replaced. A browser tells only the other tabs about that.
    const unsubscribe = this.sends.sends.subscribe((open) => {
      const known = new Set(this.entries().map(historyEntryTxid));
      if (open.some((e) => e.txid !== null && !e.second?.onlyCopy && !known.has(e.txid))) void this.showSent();
    });
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      unsubscribe();
      clearTimeout(this.timer);
      window.removeEventListener('storage', otherTab);
    });
  }

  /** Shows what is stored, then asks the node about it, again and again until the block of every mint is deep enough. */
  async start(): Promise<void> {
    await this.inTurn(() => this.reload());
    await this.refresh();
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
        const [stores, into] = this.holds(txid) ? [this.held, this.heldHere] : [this.stores, this.kept];
        const { failure, saveError, ...listing } = await resendFromWalletHistory(stores, txid, this.node, this.transport);
        this.show(into, listing, saveError);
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
      await removeFromWalletHistory(this.held, txid);
      this.takenOff.update((all) => new Set([...all, txid]));
      this.sends.closePayment(txid);
      await this.reload();
    });
  }

  /** Drops the pair that only this page holds, once the reader has said so. */
  letGo(txid: string): Promise<void> {
    return this.inTurn(async () => {
      await removeFromWalletHistory(this.held, txid);
      await this.reload();
    });
  }

  /**
   * Keeps a pair whose payment may be out in this page, unless the browser has
   * its second transaction. True when only this page has it.
   */
  holdUnlessStored({ commit, reveal }: SignedInscribePair, wallet: { paymentAddress: string; ordinalsAddress: string }): Promise<boolean> {
    return this.inTurn(async () => {
      const { entries } = await loadWalletHistory(this.stores).catch(() => NOTHING);
      if (entries.some((e) => e.kind === 'inscribe' && e.reveal.hex === reveal.hex)) return false;
      await recordWalletHistory(this.held.storage, {
        v: 2, kind: 'inscribe', createdAt: Date.now(), recipients: [wallet.ordinalsAddress], payer: wallet.paymentAddress,
        commit, reveal, inscriptionIds: [`${reveal.txid}i0`], commitInputs: null, status: 'pending',
      });
      await this.reload();
      return true;
    });
  }

  private holds(txid: string): boolean {
    return this.heldHere().entries.some((e) => historyEntryTxid(e) === txid);
  }

  private async look(): Promise<void> {
    await this.inTurn(async () => {
      await this.storeHeld();
      for (const [stores, into] of [[this.stores, this.kept], [this.held, this.heldHere]] as const) {
        try {
          const { saveError, ...listing } = await refreshWalletHistory(stores, this.node);
          this.show(into, listing, saveError);
        } catch (err) {
          // A browser that blocks its storage must not keep the page from sending what it holds itself.
          console.error('[cubes] the stored mints could not be checked:', err);
        }
      }
    });
    this.plan();
  }

  /** Moves what only this page holds into the browser's storage, as soon as that takes it. */
  private async storeHeld(): Promise<void> {
    for (const entry of readWalletHistory(await this.held.storage.load())) {
      const stored = await recordWalletHistory(this.stores.storage, entry).then(() => true, () => false);
      if (stored) await removeFromWalletHistory(this.held, historyEntryTxid(entry));
    }
  }

  private show(into: typeof this.kept, listing: Listing, saveError: string | null): void {
    const before = into().entries;
    const gone = before.filter((e) => listing.checked[historyEntryTxid(e)]?.finding === 'exported-obsolete');
    if (gone.length > 0) this.dropped.update((list) => [...list, ...gone]);
    if (saveError !== null) console.error(`[cubes] what the node said about the stored mints could not be saved: ${saveError}`);
    into.set(listing);
  }

  /** The lists as they are stored now, with what the node last said. */
  private async reload(): Promise<void> {
    for (const [stores, into] of [[this.stores, this.kept], [this.held, this.heldHere]] as const) {
      try {
        const listing = await loadWalletHistory(stores);
        into.update(({ checked }) => ({ ...listing, checked }));
      } catch (err) {
        console.error('[cubes] the stored mints could not be read:', err);
      }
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
