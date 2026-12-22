import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import { Transaction } from '@scure/btc-signer';
import { hex } from '@scure/base';
import {
  Cat21Service,
  esploraInscribeTransport,
  type InscribeBroadcastTransport,
  type InscribeHistoryRecord,
  type InscribeHistoryStorage,
  inscribeHistoryRecord,
  type PackageAcceptResult,
  KnownOrdinalWalletType,
  readInscribeHistory,
  recordInscribe,
  refreshInscribeHistory,
  type TxChainStatus,
  WalletService,
} from 'ordpool-sdk';

import { bitcoinNetwork } from '../shared/sdk-tokens';
import { PastMintsService } from './past-mints.service';
import { refusedPaymentMayBeOut } from './payment-refusal';

/** Confirmed inscribes kept for looking up; an unfinished one is always kept. */
const CONFIRMED_KEPT = 10;

/** Core's reject reason for a transaction it already holds. */
const ALREADY_IN_MEMPOOL = 'txn-already-in-mempool';

/** How long a status lookup may take before it counts as unanswered. */
const STATUS_TIMEOUT_MS = 15_000;

/** How long to wait before looking again for a payment the network does not show yet. */
export const LOOK_AGAIN_MS = 30_000;

/** A signed reveal the network does not have although its commit is out. */
export interface RevealToSend {
  commitTxId: string;
  revealTxId: string;
  revealHex: string;
}

/** The transaction id of a signed transaction, from its bytes. */
function txidOf(rawHex: string): string {
  return Transaction.fromRaw(hex.decode(rawHex), {
    allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true,
  }).id;
}

/** What storage holds: the records that can be read, and the raw text when any of it cannot. */
interface Stored {
  records: InscribeHistoryRecord[];
  unreadable: string | null;
}

function parseStored(raw: string | null): Stored {
  if (raw === null) return { records: [], unreadable: null };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { records: [], unreadable: raw };
  }
  const records = readInscribeHistory(value);
  return { records, unreadable: Array.isArray(value) && value.length === records.length ? null : raw };
}

/** `kept` and `incoming` as one list: a confirmed reveal stays confirmed, otherwise the newer observation counts. */
function merged(kept: readonly InscribeHistoryRecord[], incoming: readonly InscribeHistoryRecord[]): InscribeHistoryRecord[] {
  const byCommit = new Map(kept.map((r) => [r.commit.txid, r]));
  for (const r of incoming) {
    if (byCommit.get(r.commit.txid)?.status !== 'confirmed') byCommit.set(r.commit.txid, r);
  }
  return [...byCommit.values()].sort((a, b) => b.createdAt - a.createdAt);
}

/** `list` without its oldest confirmed record, or null when every record is unfinished. */
function withoutOldestConfirmed(list: readonly InscribeHistoryRecord[]): InscribeHistoryRecord[] | null {
  const oldest = list.filter((r) => r.status === 'confirmed').at(-1);
  return oldest ? list.filter((r) => r !== oldest) : null;
}

/**
 * Keeps the signed commit and reveal of every mint in this browser until the
 * reveal has confirmed. The commit pays for a reveal that only these bytes can
 * complete, so they are stored before anything is sent, and a page that opens
 * later sends a missing reveal itself. The reveal's one-time key is not
 * stored: a signed transaction needs none.
 */
@Injectable({ providedIn: 'root' })
export class SignedRevealsService {
  private readonly storageKey = `cube_signed_reveals_${inject(bitcoinNetwork)}`;
  private readonly endpoint = `${inject(Cat21Service).mempoolApiUrl}/api`;
  private readonly pastMints = inject(PastMintsService);
  private readonly wallets = inject(WalletService);
  private readonly node = esploraInscribeTransport([this.endpoint]);

  /** Reveals the last check could not send although their commit is out. */
  readonly stranded = signal<readonly RevealToSend[]>([]);

  /** The last mint stopped because its pair could not be stored; nothing was sent. */
  readonly storingFailed = signal(false);

  /** A signed pair is on its way to the network. Set before the first send, cleared by the page. */
  readonly sending = signal(false);

  /**
   * Pairs the browser would not store although their payment may be out. They
   * live as long as this page does, so it asks before it goes.
   */
  readonly unstored = signal<readonly InscribeHistoryRecord[]>([]);

  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => { this.destroyed = true; });
  }

  private readonly storage: InscribeHistoryStorage = {
    load: () => this.read(),
    save: (history) => this.write(history),
  };

  /**
   * Storage for a lookup: the pairs are stored already and only their last
   * known status is updated, so a write the browser refuses must not keep the
   * page from offering the reveals it could not send.
   */
  private readonly lookupStorage: InscribeHistoryStorage = {
    load: () => this.known(),
    save: (history) => {
      try {
        this.write(history);
      } catch (err) {
        console.error('[cubes] the status of the signed transactions could not be stored:', err);
      }
      this.releaseHeld(history);
    },
  };

  /**
   * The transport a mint sends through. The SDK checks the pair before it sends
   * anything, so the pair is stored between that check and its answer: a
   * failure there still means nothing was sent.
   */
  readonly transport: InscribeBroadcastTransport = {
    testPackage: async (hexes) => {
      let checks: readonly PackageAcceptResult[];
      try {
        checks = await this.node.testPackage(hexes);
      } catch (err) {
        // Whoever signs in a wallet of their own can have sent the payment from there.
        if (hexes.length === 2 && this.signedElsewhere()) await this.keepOrHold(this.recordOf(hexes[0], hexes[1]));
        throw err;
      }
      // A single transaction is the SDK asking about the reveal alone, whose pair is stored already.
      if (hexes.length === 2) await this.keepBeforeSending(hexes[0], hexes[1], checks);
      return checks;
    },
    submitPackage: (hexes) => this.node.submitPackage(hexes),
    sendTransaction: (rawHex) => this.node.sendTransaction(rawHex),
  };

  private async keepBeforeSending(commitHex: string, revealHex: string, checks: readonly PackageAcceptResult[]): Promise<void> {
    const [payment] = checks;
    const commitIsOut = payment?.['reject-reason'] === ALREADY_IN_MEMPOOL;
    const accepted = checks.length === 2 && checks.every((c) => c.allowed === true);
    const commitMayBeOut = payment?.allowed !== true && refusedPaymentMayBeOut(payment?.['reject-reason']);
    if (!commitMayBeOut && !accepted) return;
    this.storingFailed.set(false);
    const record = this.recordOf(commitHex, revealHex);
    if (commitMayBeOut) {
      await this.keepOrHold(record);
    } else {
      try {
        await this.keep(record);
      } catch (err) {
        this.storingFailed.set(true);
        throw err;
      }
    }
    if (accepted || commitIsOut) this.sending.set(true);
  }

  /** The connected wallet only shows its coins here and signs on another device or in another program. */
  signedElsewhere(): boolean {
    return this.wallets.connectedWallet$.value?.type === KnownOrdinalWalletType.xpub;
  }

  private recordOf(commitHex: string, revealHex: string): InscribeHistoryRecord {
    const commit = { txid: txidOf(commitHex), hex: commitHex };
    const reveal = { txid: txidOf(revealHex), hex: revealHex };
    return inscribeHistoryRecord({ commit, reveal }, [`${reveal.txid}i0`], Date.now());
  }

  /**
   * Keeps a pair whose commit may be out already, in this page where the
   * browser stores nothing: the reveal has to follow, and giving it up would
   * strand it.
   */
  private async keepOrHold(record: InscribeHistoryRecord): Promise<void> {
    try {
      await this.keep(record);
    } catch (err) {
      console.error('[cubes] the signed reveal could not be stored:', err);
      this.unstored.update((list) => [...list, record]);
    }
  }

  /**
   * Lets go of the pairs this page no longer has to hold: those the browser
   * has stored, and those whose reveal has confirmed. `history` may lack a
   * pair that came while its lookup ran, so every pair is looked at by itself.
   */
  private releaseHeld(history: readonly InscribeHistoryRecord[]): void {
    const confirmed = new Set(history.filter((r) => r.status === 'confirmed').map((r) => r.commit.txid));
    this.unstored.update((list) => list.filter((r) => !confirmed.has(r.commit.txid) && !this.isStored(r)));
  }

  /** Whether the browser has exactly this pair; storage that does not open has nothing. */
  private isStored(record: InscribeHistoryRecord): boolean {
    try {
      return this.read().some((r) => r.commit.txid === record.commit.txid && r.reveal.hex === record.reveal.hex);
    } catch {
      return false;
    }
  }

  /** Stores the pair and reads it back; throws when it is not there afterwards. */
  private async keep(record: InscribeHistoryRecord): Promise<void> {
    await recordInscribe(this.storage, record, Infinity);
    if (!this.isStored(record)) {
      throw new Error('the browser did not keep the signed transactions');
    }
  }

  /**
   * Looks up every reveal that has not confirmed and sends the ones the
   * network is missing. Those it could not send land in `stranded`. Returns
   * by commit where the network has the reveal now (`followed`) and where it
   * knows neither of the two (`absent`).
   */
  async sendMissing(): Promise<ReadonlyMap<string, 'followed' | 'absent'>> {
    const found = new Map<string, 'followed' | 'absent'>();
    if (!this.known().some((r) => r.status !== 'confirmed')) return found;
    const { history, results } = await refreshInscribeHistory(
      this.lookupStorage,
      { txStatus: (txid) => this.txStatus(txid), sendTransaction: (rawHex) => this.node.sendTransaction(rawHex) },
      Infinity,
    );
    // A page closed before its mint had settled never listed the cube under "My cubes".
    for (const { commit, reveal } of history) {
      const result = results[commit.txid];
      const onItsWay = result?.resend === 'sent' || result?.decision.why === 'reveal-in-mempool'
        || result?.decision.why === 'reveal-confirmed';
      if (result?.decision.why === 'commit-missing') found.set(commit.txid, 'absent');
      if (!onItsWay) continue;
      found.set(commit.txid, 'followed');
      this.pastMints.recordFromStorage(commit.txid, reveal.txid);
    }
    this.stranded.set(history
      .filter((r) => results[r.commit.txid]?.resend === 'failed')
      .map((r) => ({ commitTxId: r.commit.txid, revealTxId: r.reveal.txid, revealHex: r.reveal.hex })));
    return found;
  }

  /**
   * Looks for a payment that may be out without this page having sent it, until the
   * network shows it and its reveal has followed. False when the node then
   * refused the reveal, which the page offers as `stranded`, or when the page
   * goes first. `onAbsent` hears every clear answer that the network does not
   * know the payment.
   */
  async sendOncePaymentIsFound(commitTxId: string, onAbsent: () => void = () => undefined): Promise<boolean> {
    while (!this.destroyed) {
      try {
        const found = (await this.sendMissing()).get(commitTxId);
        if (found === 'followed') return true;
        if (found === 'absent') onAbsent();
      } catch (err) {
        console.error('[cubes] stored signed transactions could not be checked:', err);
      }
      if (this.stranded().some((r) => r.commitTxId === commitTxId)) return false;
      await new Promise((resolve) => { setTimeout(resolve, LOOK_AGAIN_MS); });
    }
    return false;
  }

  /**
   * Where the network has a transaction. Asks for the transaction itself:
   * `/tx/<txid>/status` answers `{"confirmed":false}` for an unknown one too,
   * so only the 404 of `/tx/<txid>` says it is missing. Anything else that is
   * not a clear answer rejects, which the SDK reads as "ask again later".
   */
  private async txStatus(txid: string): Promise<TxChainStatus> {
    const res = await fetch(`${this.endpoint}/tx/${txid}`, { signal: AbortSignal.timeout(STATUS_TIMEOUT_MS) });
    if (res.status === 404) return 'missing';
    if (!res.ok) throw new Error(`status of ${txid} unavailable: HTTP ${res.status}`);
    const tx = await res.json() as { status?: { confirmed?: unknown } } | null;
    const confirmed = tx?.status?.confirmed;
    if (typeof confirmed !== 'boolean') throw new Error(`status of ${txid} unavailable: the answer carries none`);
    return confirmed ? 'confirmed' : 'mempool';
  }

  /**
   * Whether this browser holds the reveal, so closing the page does not lose
   * it. Storage that cannot be read holds nothing the reader could rely on.
   */
  holds(revealTxId: string): boolean {
    try {
      return this.read().some((r) => r.reveal.txid === revealTxId);
    } catch {
      return false;
    }
  }

  /** The stored pairs and the ones only this page holds. */
  private known(): InscribeHistoryRecord[] {
    const unstored = this.unstored();
    if (unstored.length === 0) return this.read();
    try {
      return merged(this.read(), unstored);
    } catch {
      // Storage that does not even open must not hide what this page holds.
      return [...unstored];
    }
  }

  private read(): InscribeHistoryRecord[] {
    return parseStored(localStorage.getItem(this.storageKey)).records;
  }

  /**
   * Writes `history` over what is stored now, not over what was loaded: a
   * lookup takes seconds, and a mint in this or another tab may have been
   * stored meanwhile. Only confirmed records give way when space runs out.
   * Text that cannot be read may still hold a signed reveal, so it is set
   * aside under a key of its own first; where that fails, nothing is written.
   */
  private write(history: readonly InscribeHistoryRecord[]): void {
    const { records, unreadable } = parseStored(localStorage.getItem(this.storageKey));
    if (unreadable !== null) {
      const aside = `${this.storageKey}_unreadable_${crypto.randomUUID()}`;
      localStorage.setItem(aside, unreadable);
      if (localStorage.getItem(aside) !== unreadable) throw new Error('the browser did not keep the unreadable signed transactions');
      console.error(`[cubes] stored signed transactions could not be read; their text is kept under ${aside}`);
    }
    let list: InscribeHistoryRecord[] = merged(records, history);
    const confirmed = list.filter((r) => r.status === 'confirmed');
    const dropped = new Set(confirmed.slice(CONFIRMED_KEPT));
    list = list.filter((r) => !dropped.has(r));
    for (;;) {
      try {
        localStorage.setItem(this.storageKey, JSON.stringify(list));
        return;
      } catch (err) {
        const smaller = withoutOldestConfirmed(list);
        if (smaller === null) throw err;
        list = smaller;
      }
    }
  }
}
