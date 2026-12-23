import { Component, computed, inject, input } from '@angular/core';
import { formatDateTime } from 'ordpool-sdk';

import { ClockService } from '../services/clock.service';

/** When a block was mined, in the visitor's time zone: "today 14:32" or "2026-11-04 14:32", the full date in the tooltip. */
@Component({
  selector: 'app-moment',
  template: `<span [title]="shown().title">{{ shown().text }}</span>`,
})
export class Moment {
  /** A block's timestamp, in seconds. */
  readonly seconds = input.required<number>();
  private readonly clock = inject(ClockService);
  protected readonly shown = computed(() => formatDateTime(new Date(this.seconds() * 1000), this.clock.now()));
}
