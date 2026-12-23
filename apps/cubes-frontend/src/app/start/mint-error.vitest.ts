/**
 * @test-kind unit
 * Real:   MintError rendered through Angular's TestBed (jsdom)
 * Faked:  console.error -> a spy, so the diagnosis line can be read
 * Proves: a failed mint shows the SDK's sentence for the reader and never the raw text
 *         (errorMessage) or its code; the raw text and the failureCode go to the console in one
 *         line; every count in the sentence opens its own list, and a list the scan cut short
 *         says that the coin carries more; with no sentence from the SDK a neutral one stands in
 */
import { Input, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SentenceCount } from 'ordpool-sdk';
import { AssetLine } from './asset-line';
import { AssetLineText } from './asset-line-text';
import { MintError } from './mint-error';
import { RuneEtchingService } from './rune-etching.service';
import { SentenceCounts } from './sentence-counts';

/** What the SDK writes when electrs answers 503 on the UTXO list (inscribe-mint-orchestrator.ts). */
const RAW = 'Failed to load UTXOs: GET http://127.0.0.1:3010/api/address/bcrt1q/utxo HTTP 503';
const SENTENCE = 'The coins in your wallet could not be loaded. Check your connection and reload the page.';

function render(userMessage: string | null, failureCode: string | null, userMessageCounts: SentenceCount[] = []): HTMLElement {
  const fixture = TestBed.createComponent(MintError);
  fixture.componentRef.setInput('userMessage', userMessage);
  fixture.componentRef.setInput('userMessageCounts', userMessageCounts);
  fixture.componentRef.setInput('errorMessage', RAW);
  fixture.componentRef.setInput('failureCode', failureCode);
  fixture.detectChanges();
  TestBed.tick();
  return fixture.nativeElement as HTMLElement;
}

describe('MintError: the reader gets a sentence, the console gets the raw text', () => {
  let logged: string[];

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [
      provideZonelessChangeDetection(),
      // No rune in these lists, so no etching is ever looked up.
      { provide: RuneEtchingService, useValue: { etchings: () => new Map<string, string>() } },
    ] });
    // JIT cannot see signal inputs before the class is instantiated; the CLI
    // adds exactly these decorators for JIT builds.
    Input({ isSignal: true, alias: 'userMessage', required: true } as never)(MintError.prototype, 'userMessage');
    Input({ isSignal: true, alias: 'userMessageCounts', required: true } as never)(MintError.prototype, 'userMessageCounts');
    Input({ isSignal: true, alias: 'counts', required: true } as never)(SentenceCounts.prototype, 'counts');
    Input({ isSignal: true, alias: 'line', required: true } as never)(AssetLineText.prototype, 'line');
    Input({ isSignal: true, alias: 'line', required: true } as never)(AssetLine.prototype, 'line');
    Input({ isSignal: true, alias: 'testId', required: false } as never)(AssetLine.prototype, 'testId');
    Input({ isSignal: true, alias: 'complete', required: false } as never)(AssetLine.prototype, 'complete');
    Input({ isSignal: true, alias: 'errorMessage', required: true } as never)(MintError.prototype, 'errorMessage');
    Input({ isSignal: true, alias: 'failureCode', required: false } as never)(MintError.prototype, 'failureCode');
    logged = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { logged.push(args.join(' ')); });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the SDK sentence on a failed coin read, and the raw text and code only in the console', () => {
    const el = render(SENTENCE, 'coins-unavailable');
    expect(el.querySelector('[data-testid="mint-error-message"]')?.textContent?.trim()).toBe(`❌ ${SENTENCE}`);
    expect(el.textContent).not.toContain('HTTP 503');
    expect(el.textContent).not.toContain('coins-unavailable');
    expect(logged).toEqual([`[cubes] mint failed (coins-unavailable): ${RAW}`]);
  });

  it('opens one list per count, and says so where the coin carries more than the list', () => {
    const rareSat = (sat: number): SentenceCount['items'][number] => ({
      kind: 'rare-sat', id: String(sat), name: `the uncommon sat ${sat}`, link: { kind: 'sat', ref: String(sat) },
    });
    const el = render('This coin carries 11 rare sats and more than 1 rare sat.', 'funding-assets-leave', [
      { label: '11 rare sats', kind: 'rare-sat', items: Array.from({ length: 11 }, (_, i) => rareSat(i + 1)), complete: true },
      { label: 'more than 1 rare sat', kind: 'rare-sat', items: [rareSat(77)], complete: false },
    ]);
    const lists = [...el.querySelectorAll('[data-role="sentence-count"]')];
    expect(lists.map((l) => l.querySelector('[data-role="asset-count"]')?.textContent?.trim())).toEqual(['11 rare sats', 'more than 1 rare sat']);
    // The note stands there before anything is opened, so nobody takes the count for the whole.
    const notes = () => lists.map((l) => l.querySelector('[data-role="asset-items-incomplete"]')?.textContent ?? null);
    expect(notes()).toEqual([null, 'This coin carries more rare sats than listed here.']);
    for (const l of lists) l.querySelector<HTMLButtonElement>('[data-role="asset-count"]')?.click();
    TestBed.tick();
    expect(lists.map((l) => [...l.querySelectorAll('[data-role="asset-items"] a')].map((a) => a.getAttribute('href')?.split('/').pop())))
      .toEqual([Array.from({ length: 11 }, (_, i) => String(i + 1)), ['77']]);
    expect(notes()).toEqual([null, 'This coin carries more rare sats than listed here.']);
  });

  it('one inscription named by its short id is a link to it, the full id in the tooltip, not a list of one', () => {
    const id = `6fb976ab${'0'.repeat(50)}442799i0`;
    const el = render('This coin carries Inscription 6fb976ab…442799i0.', 'funding-assets-leave', [
      { label: 'Inscription 6fb976ab…442799i0', kind: 'inscription', items: [{ kind: 'inscription', id, name: `Inscription ${id}`, link: { kind: 'inscription', ref: id } }], complete: true },
    ]);
    const under = el.querySelector('[data-role="sentence-count"]')!;
    const link = under.querySelector('a');
    expect([link?.title, link?.href.endsWith(`?artifact=${id}`)]).toEqual([id, true]);
    expect((link?.textContent ?? '').replace(/\s+/g, ' ').trim()).toBe('Inscription 6fb976ab…442799i0');
    expect(under.querySelector('button')).toBeNull();
  });

  it('stands in with a neutral sentence when the SDK has none', () => {
    const el = render(null, null);
    expect(el.querySelector('[data-testid="mint-error-message"]')?.textContent?.trim())
      .toBe('❌ Something went wrong with this mint. Try again, or reload the page if it keeps happening.');
    expect(el.textContent).not.toContain('HTTP 503');
    expect(logged).toEqual([`[cubes] mint failed (no code): ${RAW}`]);
  });
});
