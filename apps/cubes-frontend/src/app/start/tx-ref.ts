import { Component, input, signal } from '@angular/core';

import { ShortId } from '../layout/short-id';
import { ShortIdPipe } from '../layout/short-id.pipe';

/**
 * A transaction id shortened the family's way. `copy` is for one the explorer
 * may not have: the text opens to the whole id on a tap and a button copies
 * it. Otherwise it links to the explorer, which shows the whole id. Both carry
 * it in `title`.
 */
@Component({
  selector: 'app-tx-ref',
  imports: [ShortId, ShortIdPipe],
  template: `
    @if (copy()) {
      @if (label()) { {{ label() }}&nbsp;}<app-short-id [value]="txid()" [(open)]="open" />
      <button type="button" class="form-link" data-role="copy" (click)="copyId()">{{ copied() ? 'Copied' : 'Copy' }}</button>
    } @else {
      <a [href]="'https://ordpool.space/tx/' + txid()" target="_blank" rel="noopener" [title]="txid()">@if (label()) {{{ label() }}&nbsp;}{{ txid() | shortId }}</a>
    }
  `,
})
export class TxRef {
  readonly txid = input.required<string>();
  /** What the id belongs to, in front of it. */
  readonly label = input('');
  readonly copy = input(false);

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
