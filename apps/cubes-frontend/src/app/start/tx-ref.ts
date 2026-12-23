import { Component, input } from '@angular/core';

import { CopyId } from '../layout/copy-id';
import { ShortIdPipe } from '../layout/short-id.pipe';

/**
 * A transaction id shortened the family's way. `copy` is for one the explorer
 * may not have: the text opens to the whole id on a tap and a button copies
 * it. Otherwise it links to the explorer, which shows the whole id. Both carry
 * it in `title`.
 */
@Component({
  selector: 'app-tx-ref',
  imports: [CopyId, ShortIdPipe],
  template: `
    @if (copy()) {
      @if (label()) { {{ label() }}&nbsp;}<app-copy-id [value]="txid()" />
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
}
