import { inject, Injectable, signal } from '@angular/core';
import { Cat21Service, esploraHistoryNode, OpenSends, type OpenSend } from 'ordpool-sdk';

/** The two transactions of a mint. */
export interface MintPair {
  commitTxId: string;
  revealTxId: string;
}

/**
 * What this page sent, or may have sent, and somebody still has to look after
 * (ordpool-sdk docs/wallet-history.md, "What may still be on its way"). One
 * list per loaded page: another wallet, another cube and another route leave
 * it alone. `app-open-sends` shows it on every route.
 */
@Injectable({ providedIn: 'root' })
export class OpenSendsService {
  private readonly node = esploraHistoryNode([`${inject(Cat21Service).mempoolApiUrl}/api`]);

  /** For the orchestrator, which reports to it. The app runs on one network, so there is one node to ask. */
  readonly sends = new OpenSends(() => this.node);

  private readonly shown = signal<readonly OpenSend[]>([]);
  /** The entries to show, newest first. */
  readonly open = this.shown.asReadonly();

  private readonly onlyHere = signal(false);
  /** Only this page holds something somebody still needs, closed entries included. */
  readonly isPageNeeded = this.onlyHere.asReadonly();

  private readonly instead = signal<ReadonlyMap<string, MintPair>>(new Map());

  constructor() {
    this.sends.subscribe((open) => {
      this.shown.set(open);
      this.onlyHere.set(this.sends.isPageNeeded);
      this.followReplaced(open);
    });
  }

  /**
   * The pair that counts since this payment was replaced by one with a higher
   * fee, null when it was not. It outlives the entry of the list, which goes
   * once the reader closes it.
   */
  insteadOf(commitTxId: string): MintPair | null {
    return this.instead().get(commitTxId) ?? null;
  }

  private followReplaced(open: readonly OpenSend[]): void {
    const replaced = open.filter((e) => e.replacedTxids.length > 0);
    if (replaced.length === 0) return;
    const instead = new Map(this.instead());
    for (const { txid, second, replacedTxids } of replaced) {
      if (txid === null || second === null) continue;
      for (const before of replacedTxids) instead.set(before, { commitTxId: txid, revealTxId: second.txid });
      // A payment can come back and take the place of its own replacement.
      instead.delete(txid);
    }
    this.instead.set(instead);
  }

  /**
   * Takes the entry of this payment off the list, whatever it holds: the reader
   * has given the mint up elsewhere. Only the payment that counts now names it.
   * The row of a replaced one can be cleared away while the entry holds the
   * only copy of the second transaction made for the new one.
   */
  closePayment(txid: string): void {
    for (const { id } of this.open().filter((e) => e.txid === txid)) this.sends.close(id, { losesOnlyCopy: true });
  }
}
