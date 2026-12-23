import { NgTemplateOutlet } from '@angular/common';
import { afterNextRender, Component, computed, DestroyRef, ElementRef, inject, Injector, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { DISCARD_EXPORT_CONFIRMATION, entryBelongsTo, HISTORY_ACTION_LABELS, type HistoryAction, WalletService } from 'ordpool-sdk';

import { from } from 'rxjs';

import { environment } from '../../environments/environment';
import { ToggleIframeDirective } from '../layout/toggle-iframe.directive';
import { cubesInReveals } from '../services/cube-in-reveal';
import { MintHistoryService } from '../services/mint-history.service';
import { MintStatusService } from '../services/mint-status.service';
import { PastMintsService } from '../services/past-mints.service';
import { rxResourceFixed } from '../shared/utils/rx-resource-fixed';
import { pastMintCards, shownWithoutWallet, uncheckedSentence } from './past-mint-cards';
import { TxRef } from './tx-ref';

/** How often the clock behind "today" moves on. */
const CLOCK_MS = 30_000;

/** Tiles in a row of the grid, as `_past-mints.scss` lays them out. */
const columnsNow = (): number => (window.innerWidth >= 992 ? 4 : window.innerWidth >= 768 ? 3 : 2);

/**
 * "Your past mints": every cube of this reader from the moment it is signed or
 * exported. Mints that need the reader come first and stand there without a
 * connected wallet too, because only this browser has their second
 * transaction.
 */
@Component({
  selector: 'app-past-mints',
  imports: [NgTemplateOutlet, RouterLink, ToggleIframeDirective, TxRef],
  templateUrl: './past-mints.html',
  host: { '(window:resize)': 'columns.set(columnsNow())' },
})
export class PastMints {
  protected readonly wallets = inject(WalletService);
  protected readonly pastMints = inject(PastMintsService);
  protected readonly history = inject(MintHistoryService);
  private readonly mintStatus = inject(MintStatusService);
  private readonly injector = inject(Injector);

  /** Our own node: it renders a cube from the mempool before it confirms. */
  protected readonly previewBase = environment.ownPreviewIframe;
  protected readonly labels = HISTORY_ACTION_LABELS;
  protected readonly discardWarning = DISCARD_EXPORT_CONFIRMATION;

  protected readonly wallet = toSignal(this.wallets.connectedWallet$, { initialValue: null });
  private readonly now = signal(new Date());
  protected readonly columnsNow = columnsNow;
  protected readonly columns = signal(columnsNow());
  protected readonly showAll = signal(false);

  /** The kept reveals, the same list as long as it holds the same ones. */
  private readonly keptReveals = computed(
    () => this.history.entries().flatMap((e) => (e.kind === 'inscribe' && e.reveal.hex !== null ? [e.reveal.hex] : [])),
    { equal: (a, b) => a.length === b.length && a.every((revealHex, i) => revealHex === b[i]) },
  );
  private readonly cubes = rxResourceFixed({
    params: () => this.keptReveals(),
    stream: ({ params }) => from(cubesInReveals(params)),
  });
  /** A parser that does not load leaves the list without previews, nothing else. */
  private cubeIn(revealHex: string): string | null | undefined {
    return this.cubes.error() ? null : this.cubes.value()?.get(revealHex);
  }

  protected readonly cards = computed(() => {
    const wallet = this.wallet();
    const checked = this.history.checked();
    return pastMintCards({
      entries: this.history.entries().filter((e) => (wallet ? entryBelongsTo(e, wallet) : shownWithoutWallet(e, checked))),
      checked,
      myCubes: this.pastMints.myCubes(),
      indexed: this.pastMints.indexedByReveal(),
      cubeIn: (revealHex) => this.cubeIn(revealHex),
      statusOf: (txid) => this.mintStatus.statusOf(txid)(),
      now: this.now(),
    });
  });
  protected readonly unchecked = computed(() => uncheckedSentence(this.cards()));
  protected readonly rows = computed(() => this.cards().filter((c) => c.shape === 'row'));

  private readonly allTiles = computed(() => {
    const tiles = this.cards().filter((c) => c.shape === 'tile');
    return { open: tiles.filter((c) => c.icon !== 'done'), confirmed: tiles.filter((c) => c.icon === 'done') };
  });
  /** Every mint that is still open, then two rows of confirmed ones until the reader asks for all. */
  protected readonly tiles = computed(() => {
    const { open, confirmed } = this.allTiles();
    return [...open, ...(this.showAll() ? confirmed : confirmed.slice(0, 2 * this.columns()))];
  });
  protected readonly more = computed(() => {
    const { open, confirmed } = this.allTiles();
    return open.length + confirmed.length - this.tiles().length;
  });

  /** The mint whose button was clicked, while that runs. */
  protected readonly busy = signal<string | null>(null);
  /** The export the reader is asked about once more. */
  protected readonly discarding = signal<string | null>(null);
  protected readonly failed = signal<{ txid: string; text: string } | null>(null);
  private readonly keepButton = viewChild<ElementRef<HTMLButtonElement>>('keepButton');

  constructor() {
    const clock = setInterval(() => this.now.set(new Date()), CLOCK_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(clock));
  }

  protected act(action: HistoryAction, txid: string): void {
    switch (action) {
      case 'resend': void this.run(txid, () => this.history.resend(txid)); return;
      case 'remove': this.remove(txid); return;
      case 'discard':
        this.discarding.set(txid);
        // The way back has the focus: a second press of Enter must not discard anything.
        afterNextRender(() => this.keepButton()?.nativeElement.focus(), { injector: this.injector });
    }
  }

  protected remove(txid: string): void {
    void this.run(txid, () => this.history.remove(txid).then(() => null)).then(() => this.discarding.set(null));
  }

  protected keep(): void {
    this.discarding.set(null);
  }

  private async run(txid: string, work: () => Promise<string | null>): Promise<void> {
    this.busy.set(txid);
    this.failed.set(null);
    try {
      const text = await work();
      if (text !== null) this.failed.set({ txid, text });
    } catch (err) {
      console.error(`[cubes] the stored mint ${txid} could not be changed:`, err);
      this.failed.set({ txid, text: 'Your browser could not change this list. Reload the page and try again.' });
    } finally {
      this.busy.set(null);
    }
  }
}
