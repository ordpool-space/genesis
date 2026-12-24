/**
 * @test-kind unit
 * Real:   InscriptionLookupService with Angular's HttpClient
 * Faked:  the network -> HttpTestingController answering ord's `/inscription/<number>` with a
 *         answer for 12345, its 404 and its 400 (captured 2026-12-24 from ord.ordpool.space), or
 *         an empty body; cat21Config -> test.ord.example
 * Proves: a lookup by number returns ord's inscription id, and null when ord answers no id
 *         or an error
 */
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { cat21Config } from '../shared/sdk-tokens';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { InscriptionLookupService } from './inscription-lookup.service';

const TEST_ORD_URL = 'https://test.ord.example';

/** GET https://ord.ordpool.space/inscription/12345 with `Accept: application/json`, 2026-12-24. */
const INSCRIPTION_12345 = {
  address: 'bc1p668wpequx7nnxm50exy280z7mpa7spjzuwmffyu8crp66mmlzkxqdef7cy', charms: [], child_count: 0, children: [],
  content_length: 8, content_type: 'text/plain;charset=utf-8', effective_content_type: 'text/plain;charset=utf-8', fee: 560, height: 775472,
  id: 'fa220ec48af2fa529d9a1fb0b1cd208253d648bd37f5a94f7b7c582bbe58f4cci0', metaprotocol: null,
  next: 'cae2d30cbd07748dd94b26cd2d33f7ed92effd0b95c489c86ab19f2c9517f2cdi0', number: 12345, parents: [],
  previous: '478464b48faf7168f40e782d90d1d7308e398724f89443044c4ec7c98cc548cci0', rune: null, sat: 1925395680241874,
  satpoint: 'fa220ec48af2fa529d9a1fb0b1cd208253d648bd37f5a94f7b7c582bbe58f4cc:0:0', timestamp: 1675797860, value: 600,
};

describe('InscriptionLookupService', () => {
  let svc: InscriptionLookupService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: cat21Config,
          useValue: {
            mempoolApiUrl: '',
            cat21ApiUrl: '',
            ordApiUrl: TEST_ORD_URL,
            cat21OrdApiUrl: '',
          },
        },
      ],
    });
    svc = TestBed.inject(InscriptionLookupService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('returns the id from ord-proxy on success', async () => {
    const promise = firstValueFrom(svc.lookupById('12345'));
    const req = httpMock.expectOne(`${TEST_ORD_URL}/inscription/12345`);
    expect(req.request.method).toBe('GET');
    req.flush(INSCRIPTION_12345);
    await expect(promise).resolves.toBe(INSCRIPTION_12345.id);
  });

  it('returns null when ord-proxy returns no id', async () => {
    const promise = firstValueFrom(svc.lookupById('99999'));
    httpMock.expectOne(`${TEST_ORD_URL}/inscription/99999`).flush({});
    await expect(promise).resolves.toBeNull();
  });

  it('returns null on HTTP error', async () => {
    const promise = firstValueFrom(svc.lookupById('999999999'));
    httpMock
      .expectOne(`${TEST_ORD_URL}/inscription/999999999`)
      .flush('inscription 999999999 not found', { status: 404, statusText: 'Not Found' });
    await expect(promise).resolves.toBeNull();
  });

  it('returns null for a number too large for ord', async () => {
    const promise = firstValueFrom(svc.lookupById('99999999999999999999'));
    httpMock
      .expectOne(`${TEST_ORD_URL}/inscription/99999999999999999999`)
      .flush('Invalid URL: number too large to fit in target type', { status: 400, statusText: 'Bad Request' });
    await expect(promise).resolves.toBeNull();
  });
});
