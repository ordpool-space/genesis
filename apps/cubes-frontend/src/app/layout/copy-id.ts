import { Component, computed, input, signal } from '@angular/core';

import { ShortId } from './short-id';

/** A shortened id or address with a button that copies the whole one. Where the browser refuses the clipboard, the whole one opens to be copied by hand. */
@Component({
  selector: 'app-copy-id',
  imports: [ShortId],
  template: `<app-short-id [value]="value()" [(opened)]="opened" />
    <button type="button" class="form-link" data-role="copy" [attr.aria-label]="what() ? (copied() ? 'Copied ' : 'Copy ') + what() : null" (click)="copy()">{{ copied() ? 'Copied' : 'Copy' }}</button>`,
})
export class CopyId {
  readonly value = input.required<string>();
  /** What the button copies, for a screen reader where several stand close together. */
  readonly what = input('');

  /** Both name the value they are about, so another value in its place counts as neither opened nor copied. */
  protected readonly opened = signal('');
  private readonly inClipboard = signal('');
  protected readonly copied = computed(() => this.inClipboard() === this.value());

  protected async copy(): Promise<void> {
    const value = this.value();
    // Outside a secure context the browser offers no clipboard at all.
    const copied = await (navigator.clipboard?.writeText(value) ?? Promise.reject(new Error('no clipboard')))
      .then(() => true, () => false);
    this.inClipboard.set(copied ? value : '');
    // To copy by hand the whole value has to be there.
    if (!copied) this.opened.set(value);
  }
}
