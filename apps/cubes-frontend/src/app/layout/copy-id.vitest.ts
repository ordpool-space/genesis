// @vitest-environment jsdom
/**
 * Pins:   "Copied" and an opened address belong to one value. Another value in the same place has neither.
 * Real:   CopyId, ShortId, rendered
 * Stubbed: navigator.clipboard (jsdom has none)
 */
import '@angular/compiler';

import { Input, Output, provideZonelessChangeDetection } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CopyId } from './copy-id';
import { ShortId } from './short-id';

const FIRST = 'bcrt1qfirstaccountfirstaccountfirstaccount1';
const SECOND = 'bcrt1qsecondaccountsecondaccountsecondacc2';

describe('app-copy-id', () => {
  const writeText = vi.fn<(text: string) => Promise<void>>();
  let fixture: ComponentFixture<CopyId>;
  const button = (role: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(`[data-role="${role}"]`)!;
  const shown = () => [button('id').textContent, button('copy').textContent];
  const click = async (role: string) => { button(role).click(); await fixture.whenStable(); fixture.detectChanges(); };
  const show = (value: string) => { fixture.componentRef.setInput('value', value); fixture.detectChanges(); };

  beforeAll(() => {
    // JIT cannot see a signal input before the class is instantiated; the Angular CLI adds the same decorators.
    for (const [proto, name, required] of [[CopyId.prototype, 'value', true], [CopyId.prototype, 'what', false], [ShortId.prototype, 'value', true], [ShortId.prototype, 'opened', false]] as const) {
      Input({ isSignal: true, alias: name, required } as never)(proto, name);
    }
    Output('openedChange')(ShortId.prototype, 'opened');
  });
  beforeEach(() => {
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    fixture = TestBed.createComponent(CopyId);
    show(FIRST);
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.unstubAllGlobals(); writeText.mockReset(); });

  it('says "Copied" for the copied value and "Copy" for the next one', async () => {
    writeText.mockResolvedValue();
    await click('copy');
    expect(writeText.mock.calls).toEqual([[FIRST]]);
    expect(shown()).toEqual(['bcrt1qfi…account1', 'Copied']);
    show(SECOND);
    expect(shown()).toEqual(['bcrt1qse…condacc2', 'Copy']);
  });

  it('opens the whole value on a tap, closes it on the next, and shows another value shortened', async () => {
    await click('id');
    expect(shown()).toEqual([FIRST, 'Copy']);
    await click('id');
    expect(shown()).toEqual(['bcrt1qfi…account1', 'Copy']);
    await click('id');
    show(SECOND);
    expect(shown()).toEqual(['bcrt1qse…condacc2', 'Copy']);
  });

  it('opens the whole value when the browser refuses the clipboard, and only for that value', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    await click('copy');
    expect(shown()).toEqual([FIRST, 'Copy']);
    show(SECOND);
    expect(shown()).toEqual(['bcrt1qse…condacc2', 'Copy']);
  });

  it('a value that arrives while the first is being copied does not read as copied', async () => {
    let done!: () => void;
    writeText.mockReturnValue(new Promise((resolve) => { done = resolve; }));
    button('copy').click();
    show(SECOND);
    done();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
    expect(shown()).toEqual(['bcrt1qse…condacc2', 'Copy']);
  });
});
