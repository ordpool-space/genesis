/**
 * @test-kind unit
 * Real:   liveBtcUsd, PriceService, Angular's HttpClient and the page's visibilitychange event
 * Faked:  the network -> HttpTestingController answering `/api/v1/prices` with the fields
 *         api.ordpool.space answered on 2026-12-23; the clock -> vitest's fake timers;
 *         `document.hidden` -> set per test
 * Proves: when the page asks for the rate (HQ FAMILY_UX.md, "Money is"), how long it keeps
 *         one, and that requests never overlap or go out more than once a minute
 */
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection, type Signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { environment } from '../../environments/environment';
import { liveBtcUsd } from './live-btc-usd';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 11, 23, 12, 0, 0);
const PRICES_URL = `${environment.mempoolApiUrl}/api/v1/prices`;

describe('liveBtcUsd', () => {
  let http: HttpTestingController;
  let rate: Signal<number | null>;
  let hidden: boolean;
  /** Every look at `document.hidden`: the first thing the page does when a timer or the tab wakes it. */
  let looks: MockInstance<() => boolean>;

  const open = () => { rate = TestBed.runInInjectionContext(() => liveBtcUsd()); };
  /** The requests sent since the last call. */
  const asked = () => http.match(PRICES_URL);
  const answer = (usd: number, ageMs = 0) => {
    const requests = asked();
    expect(requests).toHaveLength(1);
    requests[0].flush({ time: Math.floor((Date.now() - ageMs) / 1000), USD: usd, EUR: 43668 });
  };
  const fail = () => {
    const requests = asked();
    expect(requests).toHaveLength(1);
    requests[0].flush('down', { status: 503, statusText: 'Service Unavailable' });
  };
  const show = (visible: boolean) => {
    hidden = !visible;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    hidden = false;
    looks = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('asks on opening and has the rate from the answer on', () => {
    open();
    expect(rate()).toBeNull();
    answer(46542);
    expect(rate()).toBe(46542);
  });

  it('asks again after 10 minutes, not before', () => {
    open();
    answer(46542);
    vi.advanceTimersByTime(9 * MINUTE);
    expect(asked()).toHaveLength(0);
    vi.advanceTimersByTime(MINUTE);
    answer(47000);
    expect(rate()).toBe(47000);
  });

  it('does not ask while the tab is hidden, and asks once when it comes back', () => {
    open();
    answer(46542);
    show(false);
    vi.advanceTimersByTime(HOUR);
    expect(asked()).toHaveLength(0);
    show(true);
    answer(47000);
    expect(rate()).toBe(47000);
    vi.advanceTimersByTime(9 * MINUTE);
    expect(asked()).toHaveLength(0);
  });

  it('a page opened in a hidden tab asks when it is first shown', () => {
    hidden = true;
    open();
    expect(asked()).toHaveLength(0);
    show(true);
    answer(46542);
    expect(rate()).toBe(46542);
  });

  it('switching back and forth asks once a minute at most', () => {
    open();
    answer(46542);
    for (let i = 0; i < 5; i++) { show(false); show(true); }
    expect(asked()).toHaveLength(0);
  });

  it('a failed request keeps the last rate and is repeated after a minute, then every 10 again', () => {
    open();
    answer(46542);
    vi.advanceTimersByTime(10 * MINUTE);
    fail();
    expect(rate()).toBe(46542);
    vi.advanceTimersByTime(MINUTE - 1);
    expect(asked()).toHaveLength(0);
    vi.advanceTimersByTime(1);
    answer(47000);
    expect(rate()).toBe(47000);
    vi.advanceTimersByTime(9 * MINUTE);
    expect(asked()).toHaveLength(0);
  });

  it('an answer without a rate counts as failed', () => {
    open();
    answer(-1);
    expect(rate()).toBeNull();
    vi.advanceTimersByTime(MINUTE);
    answer(46542);
    expect(rate()).toBe(46542);
  });

  it('a request without an answer is cancelled before the next one goes out', () => {
    open();
    const [silent] = asked();
    vi.advanceTimersByTime(20_000);
    expect(silent.cancelled).toBe(true);
    expect(asked()).toHaveLength(0);
    vi.advanceTimersByTime(MINUTE - 20_000);
    answer(46542);
    expect(rate()).toBe(46542);
  });

  it('a rate from more than 3 hours ago is no rate', () => {
    open();
    answer(46542, 3 * HOUR + 1000);
    expect(rate()).toBeNull();
  });

  it('a rate of exactly 3 hours still counts, and is gone a minute later when nothing newer comes', () => {
    open();
    answer(46542, 3 * HOUR);
    expect(rate()).toBe(46542);
    vi.advanceTimersByTime(MINUTE);
    expect(rate()).toBeNull();
  });

  it('a rate goes in the first moment it is older than 3 hours, not with the next look at the minute', () => {
    open();
    answer(46542, 3 * HOUR - 1000);
    vi.advanceTimersByTime(1000);
    expect(rate()).toBe(46542);
    vi.advanceTimersByTime(1);
    expect(rate()).toBeNull();
  });

  it('a newer rate moves that moment', () => {
    open();
    answer(46542, 3 * HOUR - 10 * MINUTE - 1000);
    vi.advanceTimersByTime(10 * MINUTE);
    answer(47000);
    vi.advanceTimersByTime(2000);
    expect(rate()).toBe(47000);
  });

  it('a visitor whose clock runs up to 3 hours behind keeps the rate, further behind there is none', () => {
    open();
    answer(46542, -3 * HOUR);
    expect(rate()).toBe(46542);
    vi.advanceTimersByTime(10 * MINUTE);
    answer(47000, -3 * HOUR - 1000);
    expect(rate()).toBeNull();
  });

  it('a tab that comes back after 3 hours shows no old rate while it asks', () => {
    open();
    answer(46542);
    show(false);
    vi.advanceTimersByTime(3 * HOUR + MINUTE);
    show(true);
    expect(rate()).toBeNull();
    answer(47000);
    expect(rate()).toBe(47000);
  });

  it('a closed page asks no more and drops the open request', () => {
    open();
    const [request] = asked();
    TestBed.resetTestingModule();
    expect(request.cancelled).toBe(true);
    looks.mockClear();
    vi.advanceTimersByTime(HOUR);
    show(true);
    expect(looks).not.toHaveBeenCalled();
    expect(http.match(PRICES_URL)).toHaveLength(0);
  });

  it('a closed page leaves no timer behind', () => {
    const before = vi.getTimerCount();
    open();
    answer(46542);
    expect(vi.getTimerCount()).toBeGreaterThan(before);
    TestBed.resetTestingModule();
    expect(vi.getTimerCount()).toBe(before);
  });
});
