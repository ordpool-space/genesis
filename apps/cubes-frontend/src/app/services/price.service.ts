import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { catchError, map, Observable, of } from 'rxjs';

import { environment } from '../../environments/environment';

interface PriceResponse {
  time?: number;
  USD?: number;
  EUR?: number;
}

/** What a bitcoin costs in dollars, and since when (Unix seconds). */
export interface BtcUsd { usd: number; time: number }

/**
 * Cheap `sat → USD` conversion for the mint cost readout.
 *
 * Hits `<mempoolApiUrl>/api/v1/prices` (mempool-fork endpoint, served
 * by our ordpool-backend at api.ordpool.space). An empty `mempoolApiUrl`
 * (the regtest and central builds) makes it same-origin `/api/v1/prices`,
 * which their dev-server proxy hands to the stack's ordpool-backend, so
 * every build asks the same endpoint and renders its answer the same way.
 * Any network / parse error falls back to null.
 */
@Injectable({ providedIn: 'root' })
export class PriceService {
  private readonly http = inject(HttpClient);
  private readonly base = environment.mempoolApiUrl;

  getBtcUsd(): Observable<BtcUsd | null> {
    return this.http.get<PriceResponse>(`${this.base}/api/v1/prices`).pipe(
      // Upstream (ordpool-backend price-updater) seeds `USD: -1` on
      // cold start and can transiently return 0 / non-number values
      // when a fetch fails. Treat anything that isn't a positive
      // finite number as "no price".
      map((p) => {
        const v = p?.USD;
        return typeof v === 'number' && Number.isFinite(v) && v > 0 && Number.isFinite(p.time) ? { usd: v, time: p.time! } : null;
      }),
      catchError(() => of(null)),
    );
  }
}
