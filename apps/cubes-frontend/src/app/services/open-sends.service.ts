import { inject, Injectable, signal } from '@angular/core';
import { Cat21Service, esploraHistoryNode, OpenSends, type OpenSend } from 'ordpool-sdk';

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

  constructor() {
    this.sends.subscribe((open) => this.shown.set(open));
  }

  /** Takes the entry of this payment off the list, whatever it holds: the reader has given the mint up elsewhere. */
  closePayment(txid: string): void {
    for (const { id } of this.open().filter((e) => e.txid === txid)) this.sends.close(id, { losesOnlyCopy: true });
  }
}
