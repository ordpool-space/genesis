import { DestroyRef, inject, Injectable, signal } from '@angular/core';

const TICK_MS = 30_000;

/** The current time for texts that say "today", which a page left open past midnight must stop saying. */
@Injectable({ providedIn: 'root' })
export class ClockService {
  private readonly tick = signal(new Date());
  readonly now = this.tick.asReadonly();

  constructor() {
    const timer = setInterval(() => this.tick.set(new Date()), TICK_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }
}
