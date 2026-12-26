import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { type HistoryFinding, historyEntryTxid, historySentence, type SignedInscribePair } from 'ordpool-sdk';

import { MintHistoryService } from './mint-history.service';
import { OpenSendsService } from './open-sends.service';
import { PastMintsService } from './past-mints.service';

/** A mint that failed although its payment may be out. */
export interface OpenMint {
  commitTxId: string;
  /** The six sides as they stood in the form. */
  sides: string[];
  ordinalsAddress: string;
}

/** What the history says once the network has the payment. */
const WENT_OUT: readonly (HistoryFinding | null)[] = ['waiting', 'confirmed', 'commit-only'];

/**
 * The mints of this page whose payment may be out. They belong to the page,
 * not to the wallet or the form: another account, another cube or another
 * route changes nothing about what became of them. `MintHistoryService` asks
 * the node and sends what is missing; this service says what that means for
 * the cube.
 */
@Injectable({ providedIn: 'root' })
export class OpenMintsService {
  private readonly history = inject(MintHistoryService);
  private readonly pastMints = inject(PastMintsService);
  private readonly sends = inject(OpenSendsService);

  private readonly tracked = signal<readonly OpenMint[]>([]);
  /** The payments the node was asked about after the mint failed. What it said before that was about the export. */
  private readonly asked = signal<ReadonlySet<string>>(new Set());
  /** Oldest first, each by the payment that counts now, without those the reader took off the list. */
  readonly mints = computed(() => this.tracked().map((m) => ({ ...m, commitTxId: this.paymentNow(m.commitTxId) }))
    .filter((m) => !this.history.removed().has(m.commitTxId)));

  constructor() {
    // A mint that is in the list already, whichever way it got there, moves along when its payment is replaced.
    effect(() => this.pastMints.moveReplaced((commitTxId) => this.sends.insteadOf(commitTxId)));

    // A mint that failed and went out after all: its six sides are taken, like those of any other.
    effect(() => {
      const out = this.mints().filter((m) => this.wentOut(m) !== null);
      untracked(() => {
        for (const { commitTxId, ordinalsAddress, sides } of out) {
          const entry = this.entryOf(commitTxId);
          if (entry?.kind !== 'inscribe' || this.pastMints.pastMints().some((p) => p.revealTxId === entry.reveal.txid)) continue;
          this.pastMints.record({ commitTxId, revealTxId: entry.reveal.txid, ordinalsAddress, inscriptionIds: sides });
        }
      });
    });
  }

  wasAsked(mint: OpenMint): boolean {
    return [...this.asked()].some((txid) => this.paymentNow(txid) === mint.commitTxId);
  }

  /** The payment that counts for a mint that began with this one: another one once the wallet replaced it. */
  paymentNow(commitTxId: string): string {
    return this.sends.insteadOf(commitTxId)?.commitTxId ?? commitTxId;
  }

  /** What the history found out about the payment, null while it has not been asked. */
  findingOf(mint: OpenMint): HistoryFinding | null {
    const entry = this.entryOf(mint.commitTxId);
    if (!this.wasAsked(mint) || !entry) return null;
    return entry.status === 'confirmed' ? 'confirmed' : this.history.checked()[mint.commitTxId]?.finding ?? null;
  }

  /** The network has the payment: the history's sentence for it, else null. */
  wentOut(mint: OpenMint): string | null {
    const [entry, finding] = [this.entryOf(mint.commitTxId), this.findingOf(mint)];
    return entry && finding && WENT_OUT.includes(finding) ? historySentence(entry, finding).sentence : null;
  }

  /**
   * Follows a failed mint: its pair is held by the page if the browser did not
   * keep it, and the node is asked. From then on the history goes on asking and
   * sends the second transaction as soon as the payment shows. `known` is
   * called with the payment's txid once it is clear, before the node is asked.
   */
  async follow(
    failed: { pair: SignedInscribePair | null; startedAt: number; sides: string[]; wallet: { paymentAddress: string; ordinalsAddress: string } },
    known: (commitTxId: string) => void,
  ): Promise<void> {
    const { pair, startedAt, sides, wallet } = failed;
    let commitTxId = pair?.commit.txid;
    const track = (txid: string) => {
      this.tracked.update((list) => [...list.filter((m) => m.commitTxId !== txid), { commitTxId: txid, sides, ordinalsAddress: wallet.ordinalsAddress }]);
      known(txid);
    };
    if (pair) {
      track(pair.commit.txid);
      await this.history.holdUnlessStored(pair, wallet);
    } else {
      // Without a signed pair the mint stopped at the export, which the history has.
      await this.history.showSent();
      const exported = this.history.entries().find((e) => e.kind === 'inscribe' && e.createdAt >= startedAt);
      commitTxId = exported && historyEntryTxid(exported);
      if (commitTxId) track(commitTxId);
    }
    await this.history.refresh();
    if (commitTxId) this.asked.update((all) => new Set([...all, commitTxId]));
  }

  private entryOf(commitTxId: string) {
    return this.history.entries().find((e) => historyEntryTxid(e) === commitTxId) ?? null;
  }
}
