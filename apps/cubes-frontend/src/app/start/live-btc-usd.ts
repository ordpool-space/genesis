import { computed, DestroyRef, DOCUMENT, inject, type Signal, signal } from '@angular/core';
import { currentRate } from 'ordpool-sdk';
import { catchError, of, timeout } from 'rxjs';

import { type BtcUsd, PriceService } from '../services/price.service';

const MINUTE_MS = 60_000;
/** How long a rate is kept before the page asks for the next one. */
const ASK_AGAIN_MS = 10 * MINUTE_MS;
/** A request without an answer by then counts as failed. Shorter than a minute, so two never overlap. */
const GIVE_UP_MS = 20_000;

/**
 * Today's price of a bitcoin in dollars, kept current while the page that
 * calls this is open (HQ FAMILY_UX.md, "Money is"). Null without a rate.
 *
 * It asks once a minute at most, one request at a time: every 10 minutes while
 * the page is visible, a minute after a request that brought no rate, and when
 * a hidden tab comes back. A hidden tab does not ask. The last rate stays
 * until a new one arrives or the SDK counts it as too old (`currentRate`), and
 * then goes at that moment: the amounts stand without a dollar value.
 */
export function liveBtcUsd(): Signal<number | null> {
  const price = inject(PriceService);
  const document = inject(DOCUMENT);
  const destroyRef = inject(DestroyRef);

  const last = signal<BtcUsd | null>(null);
  const now = signal(Date.now());
  let askedAt = -Infinity;
  let failed = false;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  const current = computed(() => {
    const rate = last();
    return rate && currentRate({ time: rate.time, USD: rate.usd }, 'USD', now());
  });
  /** Looks at the clock, and once more in the first moment the rate no longer counts. */
  const look = () => {
    now.set(Date.now());
    clearTimeout(expiry);
    const rate = current();
    if (rate) expiry = setTimeout(look, rate.countsUntil + 1 - Date.now());
  };

  const ask = () => {
    askedAt = Date.now();
    const request = price.getBtcUsd().pipe(
      timeout(GIVE_UP_MS),
      catchError(() => of(null)),
    ).subscribe((rate) => {
      failed = rate === null;
      if (rate) last.set(rate);
      look();
    });
    destroyRef.onDestroy(() => request.unsubscribe());
  };
  /** Asks when the last request is at least this long ago. */
  const askAfter = (wait: number) => {
    if (document.hidden) return;
    look();
    if (Date.now() - askedAt >= wait) ask();
  };

  const minute = setInterval(() => askAfter(failed ? MINUTE_MS : ASK_AGAIN_MS), MINUTE_MS);
  const visible = () => askAfter(MINUTE_MS);
  document.addEventListener('visibilitychange', visible);
  destroyRef.onDestroy(() => {
    clearInterval(minute);
    clearTimeout(expiry);
    document.removeEventListener('visibilitychange', visible);
  });
  askAfter(0);

  return computed(() => current()?.rate ?? null);
}
