import { afterNextRender, Component, effect, ElementRef, inject, Injector, signal, viewChild } from '@angular/core';
import { amountBackTransactionLine, ONLY_COPY_QUESTION, type OpenSend } from 'ordpool-sdk';

import { MintHistoryService } from '../services/mint-history.service';
import { OpenSendsService } from '../services/open-sends.service';
import { AmountBack } from './amount-back';
import { CopyId } from './copy-id';
import { ShortId } from './short-id';
import { ShortIdPipe } from './short-id.pipe';

/**
 * The mints that may still be on their way, on every route and without a
 * wallet too, until the reader closes them. The words are the SDK's. A signed
 * second transaction that only this page has can be copied here, by hand where
 * the browser refuses the clipboard, and closing it asks first. No node keeps a
 * transaction another one replaced, so its id is copied and links nowhere.
 */
@Component({
  selector: 'app-open-sends',
  imports: [AmountBack, CopyId, ShortId, ShortIdPipe],
  host: { 'aria-live': 'polite' },
  template: `
    @if (history.openSends().length > 0) {
      <div class="form-column mb-4" data-testid="open-sends">
        @for (entry of history.openSends(); track entry.id) {
          <div class="alert form-notice" [class.alert-success]="entry.state === 'sent'" [class.alert-warning]="entry.state !== 'sent'"
               data-testid="open-send" [attr.data-state]="entry.state" [attr.data-failure-code]="entry.failureCode">
            <p [id]="'open-send-' + entry.id" data-testid="open-send-sentence">{{ entry.sentence }}</p>
            @if (entry.feeWarning; as warning) {
              <p data-testid="open-send-fee-warning">{{ warning }}</p>
            }
            @if (entry.sendingAddress; as address) {
              <p data-testid="open-send-from">Paid from <app-short-id [value]="address" /></p>
            }
            @if (entry.txid; as txid) {
              <p data-testid="open-send-payment">{{ entry.amountBack === null ? 'Payment' : transactionLine(txid).label }}
                @if (entry.state === 'replaced') {
                  <app-copy-id [value]="txid" />
                } @else {
                  <a [href]="'https://ordpool.space/tx/' + txid" target="_blank" rel="noopener" [title]="txid">{{ txid | shortId }}</a>
                }
              </p>
            }
            @if (entry.amountBack === 'offered') {
              <app-amount-back [sendId]="entry.id" />
            }
            @if (entry.second?.onlyCopy; as signed) {
              @if (!tellsToCopy(entry)) {
                <p data-testid="mint-second-transaction-hint">Do not close this page before you have copied the second transaction: your browser could not keep it.</p>
              }
              <p><button type="button" class="btn btn-sm btn-primary" data-testid="mint-second-transaction-copy"
                         (click)="copy(entry.id, signed)">{{ copied()[entry.id] === 'copied' ? 'Copied' : 'Copy the second transaction' }}</button></p>
              @if (copied()[entry.id] === 'by-hand') {
                <p>Copying did not work. Select the text here and copy it yourself.</p>
                <textarea class="form-control form-control-sm font-monospace" rows="3" readonly aria-label="Second transaction"
                          data-testid="mint-second-transaction-text">{{ signed }}</textarea>
              }
            }
            @if (asking() === entry.id && entry.second?.onlyCopy) {
              <p role="alert" data-testid="open-send-question">{{ question.question }}</p>
              <p class="d-flex flex-wrap gap-3">
                <button #keep type="button" class="btn btn-sm btn-primary" data-testid="open-send-keep" (click)="asking.set(null)">{{ question.keep }}</button>
                <button type="button" class="form-link" data-testid="open-send-close-anyway" (click)="closeAnyway(entry)">{{ question.close }}</button>
              </p>
            } @else {
              <p><button type="button" class="form-link" data-testid="open-send-close"
                         [attr.aria-describedby]="'open-send-' + entry.id" (click)="close(entry)">Close</button></p>
            }
          </div>
        }
      </div>
    }
  `,
})
export class OpenSendsList {
  private readonly openSends = inject(OpenSendsService);
  protected readonly history = inject(MintHistoryService);
  private readonly injector = inject(Injector);

  protected readonly transactionLine = amountBackTransactionLine;
  protected readonly question = ONLY_COPY_QUESTION;
  /** The entry the reader is asked about before its only copy goes. */
  protected readonly asking = signal<string | null>(null);
  protected readonly copied = signal<Readonly<Record<string, 'copied' | 'by-hand'>>>({});
  private readonly keepButton = viewChild<ElementRef<HTMLButtonElement>>('keep');

  constructor() {
    // The reader is at the Mint button, further down, when this page becomes the only place of a signed transaction.
    const shown = new Set<string>();
    effect(() => {
      const fresh = this.history.openSends().find((e) => e.second?.onlyCopy && !shown.has(e.id));
      if (!fresh) return;
      shown.add(fresh.id);
      afterNextRender(() => document.getElementById(`open-send-${fresh.id}`)?.scrollIntoView({ block: 'center' }), { injector: this.injector });
    });
  }

  /** The SDK's sentence already asks to copy the second transaction first. */
  protected tellsToCopy(entry: OpenSend): boolean {
    return entry.sentence.includes('do not close this page before you have copied the second one');
  }

  protected close({ id }: OpenSend): void {
    if (this.openSends.sends.close(id)) return;
    this.asking.set(id);
    // The way back has the focus: a second press of Enter must not lose anything.
    afterNextRender(() => this.keepButton()?.nativeElement.focus(), { injector: this.injector });
  }

  protected closeAnyway({ id }: OpenSend): void {
    this.asking.set(null);
    this.openSends.sends.close(id, { losesOnlyCopy: true });
  }

  protected async copy(id: string, signed: string): Promise<void> {
    // Outside a secure context the browser offers no clipboard at all.
    const how = await (navigator.clipboard?.writeText(signed) ?? Promise.reject(new Error('no clipboard')))
      .then(() => 'copied' as const, () => 'by-hand' as const);
    // The label speaks of the clipboard, which holds one text: the last one copied.
    this.copied.update((all) => ({
      ...(how === 'copied' ? Object.fromEntries(Object.entries(all).filter(([, before]) => before !== 'copied')) : all),
      [id]: how,
    }));
  }
}
