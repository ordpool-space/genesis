import { Component, computed, input, signal } from '@angular/core';
import { shortenIdentifier } from 'ordpool-sdk';

/**
 * A transaction id shortened the family's way. `copy` is for one the explorer
 * may not have: the text opens to the whole id on a tap and a button copies
 * it. Otherwise it links to the explorer, which shows the whole id. Both carry
 * it in `title`.
 */
@Component({
  selector: 'app-tx-ref',
  template: `
    @if (copy()) {
      @if (label()) { {{ label() }}&nbsp;}<button type="button" class="tx-ref-id" [class.tx-ref-open]="open()" [title]="txid()"
              [attr.aria-label]="txid()" [attr.aria-expanded]="open()" data-role="id" (click)="open.set(!open())">{{ open() ? txid() : short() }}</button>
      <button type="button" class="form-link" data-role="copy" (click)="copyId()">{{ copied() ? 'Copied' : 'Copy' }}</button>
    } @else {
      <a [href]="'https://ordpool.space/tx/' + txid()" target="_blank" rel="noopener" [title]="txid()">@if (label()) {{{ label() }}&nbsp;}{{ short() }}</a>
    }
  `,
})
export class TxRef {
  readonly txid = input.required<string>();
  /** What the id belongs to, in front of it. */
  readonly label = input('');
  readonly copy = input(false);

  protected readonly short = computed(() => shortenIdentifier(this.txid()));
  protected readonly open = signal(false);
  protected readonly copied = signal(false);

  protected async copyId(): Promise<void> {
    // Outside a secure context the browser offers no clipboard at all.
    this.copied.set(await (navigator.clipboard?.writeText(this.txid()) ?? Promise.reject(new Error('no clipboard')))
      .then(() => true, () => false));
    // To copy by hand the whole id has to be there.
    if (!this.copied()) this.open.set(true);
  }
}
