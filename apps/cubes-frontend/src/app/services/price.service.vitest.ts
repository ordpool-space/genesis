/**
 * @test-kind unit
 * Real:   PriceService with Angular's HttpClient
 * Faked:  the network -> HttpTestingController answering `/api/v1/prices` with the regtest
 *         ordpool-backend's cold-start body (captured in genesis run 46305503213, form-kit lane,
 *         2026-11-29) and with that body carrying a rate
 * Proves: the cold-start sentinel (`USD: -1`) and an error yield no rate (null), a positive
 *         `USD` yields that rate, and the request goes to `<mempoolApiUrl>/api/v1/prices`
 */
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { environment } from '../../environments/environment';
import { PriceService } from './price.service';

/** The regtest ordpool-backend's answer before its price updater has a rate (run 46305503213). */
const COLD_START = {
  time: 0, USD: -1, EUR: -1, GBP: -1, CAD: -1, CHF: -1, AUD: -1, JPY: -1, BGN: -1, BRL: -1, CNY: -1, CZK: -1,
  DKK: -1, HKD: -1, HRK: -1, HUF: -1, IDR: -1, ILS: -1, INR: -1, ISK: -1, KRW: -1, MXN: -1, MYR: -1, NOK: -1,
  NZD: -1, PHP: -1, PLN: -1, RON: -1, RUB: -1, SEK: -1, SGD: -1, THB: -1, TRY: -1, ZAR: -1,
};
const PRICES_URL = `${environment.mempoolApiUrl}/api/v1/prices`;

describe('PriceService', () => {
  let svc: PriceService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting()],
    });
    svc = TestBed.inject(PriceService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  it('reads the cold-start sentinel (USD -1) as no rate', async () => {
    const rate = firstValueFrom(svc.getBtcUsd());
    httpMock.expectOne(PRICES_URL).flush(COLD_START);
    expect(await rate).toBeNull();
  });

  it('returns a positive USD rate as it is, with its time', async () => {
    const rate = firstValueFrom(svc.getBtcUsd());
    httpMock.expectOne(PRICES_URL).flush({ ...COLD_START, time: 1795975204, USD: 60_002 });
    expect(await rate).toEqual({ usd: 60_002, time: 1795975204 });
  });

  it('reads the rate and its time from the answer of ordpool.space', async () => {
    const rate = firstValueFrom(svc.getBtcUsd());
    // GET https://api.ordpool.space/api/v1/prices, 2026-11-29T18:14:03Z (ordpoolPricesFixture of ordpool-sdk/e2e).
    httpMock.expectOne(PRICES_URL).flush({ time: 1795975204, USD: 60002, EUR: 54891, GBP: 45877, CAD: 85551, CHF: 50140, AUD: 90000, JPY: 9569030 });
    expect(await rate).toEqual({ usd: 60_002, time: 1795975204 });
  });

  it('reads a failed request as no rate', async () => {
    const rate = firstValueFrom(svc.getBtcUsd());
    httpMock.expectOne(PRICES_URL).flush('down', { status: 503, statusText: 'Service Unavailable' });
    expect(await rate).toBeNull();
  });
});
