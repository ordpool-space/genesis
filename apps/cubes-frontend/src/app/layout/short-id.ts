import { Component, computed, input, model } from '@angular/core';

import { ShortIdPipe } from './short-id.pipe';

/** A shortened id or address as text: the whole one is in the tooltip, and a tap opens it where there is no hover. */
@Component({
  selector: 'app-short-id',
  imports: [ShortIdPipe],
  template: `<button type="button" class="short-id" [class.short-id-open]="open()" [title]="value()"
    [attr.aria-label]="value()" [attr.aria-expanded]="open()" data-role="id" (click)="opened.set(open() ? '' : value())">{{ open() ? value() : (value() | shortId) }}</button>`,
})
export class ShortId {
  readonly value = input.required<string>();
  /** The value that was opened. Another value in its place starts shortened. */
  readonly opened = model('');
  protected readonly open = computed(() => this.opened() === this.value());
}
