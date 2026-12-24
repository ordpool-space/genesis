import { Component, computed, input, signal } from '@angular/core';

import { ShortId } from '../layout/short-id';

/** The signed second transactions that only this page has, each with a button that copies it, by hand where the browser refuses the clipboard. */
@Component({
  selector: 'app-second-transactions',
  imports: [ShortId],
  host: { class: 'form-section' },
  template: `
    @if (hint()) {
      <p class="form-small" data-testid="mint-second-transaction-hint">{{ mints().length > 1
        ? 'Do not close this page before you have copied each of these second transactions: your browser could not keep them.'
        : 'Do not close this page before you have copied the second transaction: your browser could not keep it.' }}</p>
    }
    @for (mint of mints(); track mint.commitTxId) {
      <div class="form-section" data-testid="mint-second-transaction">
        @if (named()) {
          <p class="form-small" data-testid="mint-second-transaction-payment">Payment <app-short-id [value]="mint.commitTxId" /></p>
        }
        <p><button type="button" class="btn btn-sm btn-primary" data-testid="mint-second-transaction-copy"
                   (click)="copy(mint)">{{ done()[mint.commitTxId] === 'copied' ? 'Copied' : 'Copy the second transaction' }}</button></p>
        @if (done()[mint.commitTxId] === 'by-hand') {
          <p class="form-small">Copying did not work. Select the text here and copy it yourself.</p>
          <textarea class="form-control form-control-sm font-monospace" rows="3" readonly aria-label="Second transaction"
                    data-testid="mint-second-transaction-text">{{ mint.revealHex }}</textarea>
        }
      </div>
    }
  `,
})
export class SecondTransactions {
  readonly mints = input.required<readonly { commitTxId: string; revealHex: string }[]>();
  /** Whether each one says which payment it belongs to. */
  readonly named = input(false);
  /** The sentence above the buttons already says not to close the page. */
  readonly alreadyTold = input(false);
  protected readonly hint = computed(() => this.mints().length > 0 && !(this.alreadyTold() && this.mints().length === 1));
  protected readonly done = signal<Readonly<Record<string, 'copied' | 'by-hand'>>>({});

  protected async copy({ commitTxId, revealHex }: { commitTxId: string; revealHex: string }): Promise<void> {
    // Outside a secure context the browser offers no clipboard at all.
    const how = await (navigator.clipboard?.writeText(revealHex) ?? Promise.reject(new Error('no clipboard')))
      .then(() => 'copied' as const, () => 'by-hand' as const);
    // The label speaks of the clipboard, which holds one text: the last one copied.
    this.done.update((all) => ({
      ...(how === 'copied' ? Object.fromEntries(Object.entries(all).filter(([, before]) => before !== 'copied')) : all),
      [commitTxId]: how,
    }));
  }
}
