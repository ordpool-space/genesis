import { Component, input, model } from '@angular/core';

import { ShortIdPipe } from './short-id.pipe';

/** A shortened id or address as text: the whole one is in the tooltip, and a tap opens it where there is no hover. */
@Component({
  selector: 'app-short-id',
  imports: [ShortIdPipe],
  template: `<button type="button" class="short-id" [class.short-id-open]="open()" [title]="value()"
    [attr.aria-label]="value()" [attr.aria-expanded]="open()" data-role="id" (click)="open.set(!open())">{{ open() ? value() : (value() | shortId) }}</button>`,
})
export class ShortId {
  readonly value = input.required<string>();
  readonly open = model(false);
}
