import { inject, Injectable, signal } from '@angular/core';
import { Transaction } from '@scure/btc-signer';
import { hex } from '@scure/base';
import {
  Cat21Service,
  esploraInscribeTransport,
  esploraTxStatus,
  type InscribeBroadcastTransport,
  type InscribeHistoryRecord,
  type InscribeHistoryStorage,
  inscribeHistoryRecord,
  type PackageAcceptResult,
  readInscribeHistory,
  recordInscribe,
  refreshInscribeHistory,
} from 'ordpool-sdk';

import { bitcoinNetwork } from '../shared/sdk-tokens';
import { PastMintsService } from './past-mints.service';

/** Confirmed inscribes kept for looking up; an unfinished one is always kept. */
const CONFIRMED_KEPT = 10;

/** Core's reject reason for a transaction it already holds. */
const ALREADY_IN_MEMPOOL = 'txn-already-in-mempool';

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
  private readonly node = esploraInscribeTransport([this.endpoint]);

  /** Reveals the last check could not send although their commit is out. */
  readonly stranded = signal<readonly RevealToSend[]>([]);

  /** The last mint stopped because its pair could not be stored; nothing was sent. */
  readonly storingFailed = signal(false);

  /** A signed pair is on its way to the network. Set before the first send, cleared by the page. */
  readonly sending = signal(false);

  private readonly storage: InscribeHistoryStorage = {
    load: () => this.read(),
    save: (history) => this.write(history),
  };

  /**
   * The transport a mint sends through. The SDK checks the pair before it sends
   * anything, so the pair is stored between that check and its answer: a
   * failure there still means nothing was sent.
   */
  readonly transport: InscribeBroadcastTransport = {
    testPackage: async (hexes) => {
      const checks = await this.node.testPackage(hexes);
      // A single transaction is the SDK asking about the reveal alone, whose pair is stored already.
      if (hexes.length === 2) await this.keepBeforeSending(hexes[0], hexes[1], checks);
      return checks;
    },
    submitPackage: (hexes) => this.node.submitPackage(hexes),
    sendTransaction: (rawHex) => this.node.sendTransaction(rawHex),
  };

  private async keepBeforeSending(commitHex: string, revealHex: string, checks: readonly PackageAcceptResult[]): Promise<void> {
    const commitIsOut = checks[0]?.['reject-reason'] === ALREADY_IN_MEMPOOL;
    const accepted = checks.length === 2 && checks.every((c) => c.allowed === true);
    if (!commitIsOut && !accepted) return;
    this.storingFailed.set(false);
    try {
      await this.keep(commitHex, revealHex);
    } catch (err) {
      if (!commitIsOut) {
        this.storingFailed.set(true);
        throw err;
      }
      // The commit is out already, so the reveal has to follow; holding it back would strand it for certain.
      console.error('[cubes] the signed reveal could not be stored:', err);
    }
    this.sending.set(true);
  }

  /** Stores the pair and reads it back; throws when it is not there afterwards. */
  private async keep(commitHex: string, revealHex: string): Promise<void> {
    const commit = { txid: txidOf(commitHex), hex: commitHex };
    const reveal = { txid: txidOf(revealHex), hex: revealHex };
    await recordInscribe(this.storage, inscribeHistoryRecord({ commit, reveal }, [`${reveal.txid}i0`], Date.now()), Infinity);
    if (!this.read().some((r) => r.commit.txid === commit.txid && r.reveal.hex === revealHex)) {
      throw new Error('the browser did not keep the signed transactions');
    }
  }

  /**
   * Looks up every reveal that has not confirmed and sends the ones the
   * network is missing. Those it could not send land in `stranded`.
   */
  async sendMissing(): Promise<void> {
    if (!this.read().some((r) => r.status !== 'confirmed')) return;
    const { history, results } = await refreshInscribeHistory(
      this.storage,
      { txStatus: esploraTxStatus([this.endpoint]), sendTransaction: (rawHex) => this.node.sendTransaction(rawHex) },
      Infinity,
    );
    // A page closed before its mint had settled never listed the cube under "My cubes".
    for (const { commit, reveal } of history) {
      const result = results[commit.txid];
      const onItsWay = result?.resend === 'sent' || result?.decision.why === 'reveal-in-mempool';
      if (onItsWay && !this.pastMints.pastMints().some((m) => m.revealTxId === reveal.txid)) {
        this.pastMints.record(commit.txid, reveal.txid);
      }
    }
    this.stranded.set(history
      .filter((r) => results[r.commit.txid]?.resend === 'failed')
      .map((r) => ({ commitTxId: r.commit.txid, revealTxId: r.reveal.txid, revealHex: r.reveal.hex })));
  }

  /** Whether this browser holds the reveal, so closing the page does not lose it. */
  holds(revealTxId: string): boolean {
    return this.read().some((r) => r.reveal.txid === revealTxId);
  }

  private read(): InscribeHistoryRecord[] {
    const raw = localStorage.getItem(this.storageKey);
    if (raw === null) return [];
    try {
      return readInscribeHistory(JSON.parse(raw));
    } catch (err) {
      console.error('[cubes] the stored signed transactions are unreadable:', err);
      return [];
    }
  }

  /**
   * Writes `history` over what is stored now, not over what was loaded: a
   * lookup takes seconds, and a mint in this or another tab may have been
   * stored meanwhile. Only confirmed records give way when space runs out.
   */
  private write(history: readonly InscribeHistoryRecord[]): void {
    let list: InscribeHistoryRecord[] = merged(this.read(), history);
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
