// @vitest-environment jsdom
import '@angular/compiler';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { Input, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { formatDateTime } from 'ordpool-sdk';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Moment } from './moment';

describe('app-moment', () => {
  beforeAll(() => {
    // JIT cannot see a signal input before the class is instantiated; the Angular CLI adds the same decorator.
    Input({ isSignal: true, alias: 'seconds', required: true } as never)(Moment.prototype, 'seconds');
  });
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] }); });
  afterEach(() => { TestBed.resetTestingModule(); vi.useRealTimers(); });

  it("a block of today says so in the visitor's time, and turns into the date at midnight", () => {
    vi.setSystemTime(new Date(2026, 10, 4, 23, 59, 45));
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const fixture = TestBed.createComponent(Moment);
    const mined = new Date(2026, 10, 4, 14, 32);
    fixture.componentRef.setInput('seconds', mined.getTime() / 1000);
    fixture.detectChanges();
    const span = (fixture.nativeElement as HTMLElement).querySelector('span')!;
    expect([span.textContent, span.title]).toEqual(['today\u00a014:32', formatDateTime(mined, new Date()).title]);
    expect(span.title).toContain('2026-11-04');
    vi.advanceTimersByTime(30_000);
    fixture.detectChanges();
    expect(span.textContent).toBe('2026-11-04\u00a014:32');
  });
});

describe('one format per kind of value, from the SDK', () => {
  const app = resolve(__dirname, '..');
  const files = readdirSync(app, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(html|ts)$/.test(f) && !/\.vitest\.ts$|\.spec\.ts$/.test(f));

  for (const [what, own] of [
    ["Angular's date pipe", /\|\s*date\b|\bDatePipe\b/],
    ["the browser's locale", /\.toLocale\w*String\(/],
    ['a home-made short form', /\.slice\(-\d+\)\s*\}/],
    ['the old short form', /\bshortenId\b/],
  ] as const) {
    it(`no page uses ${what}`, () => {
      expect(files.length).toBeGreaterThan(50);
      expect(files.filter((f) => own.test(readFileSync(join(app, f), 'utf8')))).toEqual([]);
    });
  }
});
