import { Component, input, signal } from '@angular/core';

import { ShortId } from './short-id';

/** A shortened id or address with a button that copies the whole one. Where the browser refuses the clipboard, the whole one opens to be copied by hand. */
@Component({
  selector: 'app-copy-id',
  imports: [ShortId],
  template: `<app-short-id [value]="value()" [(open)]="open" />
    <button type="button" class="form-link" data-role="copy" [attr.aria-label]="what() ? (copied() ? 'Copied ' : 'Copy ') + what() : null" (click)="copy()">{{ copied() ? 'Copied' : 'Copy' }}</button>`,
})
export class CopyId {
  readonly value = input.required<string>();
  /** What the button copies, for a screen reader where several stand close together. */
  readonly what = input('');

  protected readonly open = signal(false);
  protected readonly copied = signal(false);

  protected async copy(): Promise<void> {
    // Outside a secure context the browser offers no clipboard at all.
    this.copied.set(await (navigator.clipboard?.writeText(this.value()) ?? Promise.reject(new Error('no clipboard')))
      .then(() => true, () => false));
    // To copy by hand the whole value has to be there.
    if (!this.copied()) this.open.set(true);
  }
}
