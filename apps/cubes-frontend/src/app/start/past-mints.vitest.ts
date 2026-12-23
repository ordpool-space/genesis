/**
 * @test-kind unit
 * Real:   PastMints RENDERED through TestBed with its template, its cards, TxRef and the SDK's
 *         sentences; MintStatusService's and PastMintsService's shapes
 * Faked:  MintHistoryService -> signals the spec sets, and its calls recorded; the wallet, the
 *         cubes of the index and a transaction's status -> signals the spec sets
 * Proves: what a reader sees of every state a mint can be in, and what each button does: help
 *         comes first and without a wallet, a single click never discards an export, a shortened id
 *         always opens to the whole one, and "today" turns into the date at midnight
 */
import '@angular/localize/init';
import { Input, Output, provideZonelessChangeDetection, signal, ViewChild, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { DISCARD_EXPORT_CONFIRMATION, historyEntryTxid, historySentence, type HistoryFinding, type InscribeHistoryEntry, WalletService } from 'ordpool-sdk';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BehaviorSubject } from 'rxjs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ToggleIframeDirective } from '../layout/toggle-iframe.directive';
import { MintHistoryService } from '../services/mint-history.service';
import { MintStatusService, type MintTxStatus } from '../services/mint-status.service';
import { type MyCube, PastMintsService } from '../services/past-mints.service';
import { REAL_CUBES } from '../services/testing/real-cubes.fixture';
import { PastMints } from './past-mints';
import { CopyId } from '../layout/copy-id';
import { ShortId } from '../layout/short-id';
import { TxRef } from './tx-ref';

const WALLET = { ordinalsAddress: 'bcrt1pord', paymentAddress: 'bcrt1qpay' };
const id = (n: number, side: 'c' | 'e') => `${side}${n.toString(16).padStart(63, '0')}`;
const NOW = new Date(2026, 11, 21, 14, 40);

type Status = InscribeHistoryEntry['status'];
/** Mint `n`, sent at 14:32 on the day of `NOW`, `n` minutes earlier each. */
const entry = (n: number, status: Status, more: Partial<InscribeHistoryEntry> = {}): InscribeHistoryEntry => ({
  v: 2, kind: 'inscribe', createdAt: new Date(2026, 11, 21, 14, 32).getTime() - n * 60_000, recipients: [WALLET.ordinalsAddress], payer: WALLET.paymentAddress,
  commit: { txid: id(n, 'c'), hex: status === 'confirmed' || status === 'exported' ? null : 'aa' },
  reveal: { txid: id(n, 'e'), hex: status === 'confirmed' ? null : 'bb' },
  inscriptionIds: [`${id(n, 'e')}i0`], commitInputs: null, status, ...more,
});
const indexCube = (n: number, number: number, blockHeight: number) => ({
  source: 'index', revealTxId: id(n, 'e'), inscriptionId: `${id(n, 'e')}i0`, inscriptionNumber: number, blockHeight,
}) as unknown as MyCube & { source: 'index'; inscriptionId: string; inscriptionNumber: number; blockHeight: number };

function setUp() {
  const world = {
    entries: signal<InscribeHistoryEntry[]>([]),
    findings: signal<Record<string, HistoryFinding>>({}),
    unreadable: signal(0),
    myCubes: signal<MyCube[]>([]),
    indexed: signal(new Map<string, ReturnType<typeof indexCube>>()),
    statuses: signal<Record<string, MintTxStatus>>({}),
    indexReady: signal(true),
    wallet: new BehaviorSubject<typeof WALLET | null>(WALLET),
    resend: vi.fn(async (_txid: string): Promise<string | null> => null),
    remove: vi.fn(async (_txid: string) => undefined),
    connect: vi.fn(),
  };
  const checked = () => Object.fromEntries(Object.entries(world.findings()).map(([k, finding]) => [k, { finding }]));
  TestBed.configureTestingModule({ providers: [
    provideZonelessChangeDetection(), provideRouter([]),
    { provide: WalletService, useValue: { connectedWallet$: world.wallet, requestWalletConnect: world.connect } },
    { provide: MintHistoryService, useValue: { entries: world.entries, checked, unreadable: world.unreadable, resend: world.resend, remove: world.remove } },
    { provide: PastMintsService, useValue: { myCubes: world.myCubes, indexedByReveal: world.indexed, indexReady: world.indexReady } },
    { provide: MintStatusService, useValue: { statusOf: (txid: string) => () => world.statuses()[txid] ?? { state: 'unknown' } } },
  ] });
  const fixture: ComponentFixture<PastMints> = TestBed.createComponent(PastMints);
  document.body.append(fixture.nativeElement as HTMLElement);
  const el = fixture.nativeElement as HTMLElement;
  /** Shows these mints, each with what the node said about it. */
  const show = (...mints: [InscribeHistoryEntry, HistoryFinding?][]) => {
    world.entries.set(mints.map(([e]) => e));
    world.findings.set(Object.fromEntries(mints.filter(([, f]) => f).map(([e, f]) => [historyEntryTxid(e), f!])));
    fixture.detectChanges();
  };
  const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
  return { ...world, fixture, el, show, settle };
}

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/[\s\u00a0]+/g, ' ').trim();
const cards = (el: HTMLElement, where: 'my-cubes-rows' | 'my-cubes-list') => [...el.querySelectorAll<HTMLElement>(`[data-testid="${where}"] [data-testid="my-cube"]`)];
const role = <T extends HTMLElement>(el: HTMLElement, name: string) => el.querySelector<T>(`[data-role="${name}"]`);
const word = (el: HTMLElement) => text(el.querySelector('.past-mint-status'));

describe('Your past mints', () => {
  beforeAll(async () => {
    // JIT cannot see signal inputs and queries before the class is instantiated; the Angular CLI adds the same decorators.
    for (const [proto, name, required] of [
      [TxRef.prototype, 'txid', true], [TxRef.prototype, 'label', false], [TxRef.prototype, 'copy', false], [CopyId.prototype, 'value', true], [CopyId.prototype, 'what', false], [ShortId.prototype, 'value', true], [ShortId.prototype, 'opened', false],
      [ToggleIframeDirective.prototype, 'toggleInscriptionId', false], [ToggleIframeDirective.prototype, 'previewBase', false], [ToggleIframeDirective.prototype, 'cubeHtml', false],
    ] as const) Input({ isSignal: true, alias: name, required } as never)(proto, name);
    Output('openedChange')(ShortId.prototype, 'opened');
    ViewChild('keepButton', { isSignal: true } as never)(PastMints.prototype, 'keepButton');
    const here = dirname(fileURLToPath(import.meta.url));
    await resolveComponentResources(async (url: string) => readFileSync(join(here, url), 'utf8'));
  });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
    vi.stubGlobal('IntersectionObserver', class { observe(): void { /* never in view */ } disconnect(): void { /* nothing held */ } unobserve(): void { /* nothing held */ } });
    vi.stubGlobal('innerWidth', 1280);
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('what each state looks like', () => {
    const ROWS: [Status, HistoryFinding, string, string | null, boolean][] = [
      ['commit-missing', 'missing', 'Not found', 'Send again', true],
      ['pending', 'replaced-unconfirmed', 'Coin used twice', null, false],
      ['pending', 'replaced-confirmed', 'Cannot be confirmed', 'Remove from this list', true],
      ['exported', 'exported', 'Exported', 'Discard', true],
      ['exported', 'exported-obsolete', 'Cannot be confirmed', null, false],
      ['commit-only', 'commit-only', 'Waiting for a block', null, false],
      ['pending', 'unavailable', 'Not checked', null, false],
    ];
    for (const [status, finding, shown, button, needsReader] of ROWS) {
      it(`${finding}: a row with the SDK's sentence, "${shown}" and ${button ? `"${button}"` : 'no button'}`, () => {
        const { el, show } = setUp();
        const mint = entry(0, status);
        show([mint, finding]);
        expect(cards(el, 'my-cubes-list')).toHaveLength(0);
        const [row] = cards(el, 'my-cubes-rows');
        expect(word(row)).toBe(shown);
        expect(text(role(row, 'sentence'))).toBe(historySentence(mint, finding).sentence);
        expect(role(row, 'action') && text(role(row, 'action'))).toBe(button);
        expect(row.classList.contains('past-mint-needs-reader')).toBe(needsReader);
        // The explorer has the payment only where the node has it, and the cube of no row.
        const ids = (selector: string) => [...row.querySelectorAll<HTMLElement>(`.past-mint-ids ${selector}`)].map((i) => i.title);
        const [payment, cube] = [id(0, 'c'), id(0, 'e')];
        expect([ids('a'), ids('[data-role="id"]')]).toEqual(finding === 'commit-only' ? [[payment], [cube]] : [[], [payment, cube]]);
        expect(row.querySelectorAll('[data-role="copy"]')).toHaveLength(finding === 'commit-only' ? 1 : 2);
        expect(text(role(row, 'time'))).toBe(`${status === 'exported' ? 'exported' : 'sent'} today 14:32`);
        expect(text(role(row, 'discard-warning'))).toBe(finding === 'exported' ? DISCARD_EXPORT_CONFIRMATION : '');
        // Orange is the next step: sending again is, throwing something away never.
        expect(role(row, 'action')?.classList.contains('btn-primary') ?? null).toBe(button && button === 'Send again');
      });
    }

    it('before the node was asked no row has a button', () => {
      const { el, show } = setUp();
      show([entry(0, 'commit-missing')], [entry(1, 'exported')]);
      expect(cards(el, 'my-cubes-rows').map((r) => [word(r), role(r, 'action')])).toEqual([['Not found', null], ['Exported', null]]);
    });

    it('waiting and confirmed are tiles; a confirmed one has its number and block as soon as the index knows it', () => {
      const { el, show, statuses, indexed } = setUp();
      statuses.set({ [id(1, 'e')]: { state: 'confirmed', blockHeight: 796018 } });
      indexed.set(new Map([[id(2, 'e'), indexCube(2, 13691222, 796019)]]));
      show([entry(0, 'pending'), 'waiting'], [entry(1, 'confirmed')], [entry(2, 'confirmed')]);
      expect(cards(el, 'my-cubes-rows')).toHaveLength(0);
      expect(cards(el, 'my-cubes-list').map((t) => [text(t.querySelector('.past-mint-title')), word(t), text(role(t, 'time')), text(role(t, 'block'))])).toEqual([
        ['Your cube', 'Waiting for a block', 'sent today 14:32', ''],
        ['Your cube', 'Confirmed', '', 'block 796018'],
        ['Cube #13691222', 'Confirmed', '', 'block 796019'],
      ]);
      expect(cards(el, 'my-cubes-list')[2].querySelector('a')!.getAttribute('href')).toBe(`/inscription/${id(2, 'e')}i0`);
    });

    it('a mint no node took is not listed: nothing of it went out', () => {
      const { el, show } = setUp();
      show([entry(0, 'not-sent')]);
      expect(el.querySelectorAll('[data-testid="my-cube"]')).toHaveLength(0);
      expect(el.querySelector('[data-testid="my-cubes-empty-none"]')).toBeTruthy();
    });

    it('with no answer about any of them they stay tiles, and the sentence stands once above', () => {
      const { el, show } = setUp();
      show([entry(0, 'pending'), 'unavailable'], [entry(1, 'exported'), 'unavailable'], [entry(2, 'confirmed')]);
      expect(cards(el, 'my-cubes-rows')).toHaveLength(0);
      expect(cards(el, 'my-cubes-list').map(word)).toEqual(['Not checked', 'Not checked', 'Confirmed']);
      expect(text(el.querySelector('[data-testid="my-cubes-unchecked"]'))).toBe('We could not check this transaction just now. We will ask again.');
    });

    it('stored values that cannot be read are told, and kept', () => {
      const { el, unreadable, show } = setUp();
      expect(el.querySelector('[data-testid="my-cubes-unreadable"]')).toBeNull();
      unreadable.set(1);
      show();
      expect(text(el.querySelector('[data-testid="my-cubes-unreadable"]'))).toBe('Some saved mints could not be read, so they are not shown here. Your browser still keeps them.');
    });
  });

  it('the same mint in the index, the history and the notes is one tile, told by the index', () => {
    const { el, show, myCubes } = setUp();
    const noted = (n: number) => ({ source: 'local', revealTxId: id(n, 'e'), commitTxId: id(n, 'c'), createdAt: '2026-12-01T10:00:00.000Z', ordinalsAddress: WALLET.ordinalsAddress, inscriptionIds: [] }) as unknown as MyCube;
    myCubes.set([indexCube(0, 7, 100), noted(0), noted(1), noted(2)]);
    show([entry(0, 'pending'), 'waiting'], [entry(1, 'pending'), 'waiting']);
    expect(cards(el, 'my-cubes-list').map((t) => [t.dataset['reveal'], word(t)])).toEqual([
      // A mint only its ids were noted of, which the node does not answer about, claims nothing.
      [id(1, 'e'), 'Waiting for a block'], [id(2, 'e'), 'Not checked'], [id(0, 'e'), 'Confirmed'],
    ]);
  });

  it('confirmed mints fill two rows, "Show all" brings the rest; an open one is never held back', () => {
    const { el, show } = setUp();
    show(...Array.from({ length: 12 }, (_, i): [InscribeHistoryEntry] => [entry(i, 'confirmed')]), [entry(20, 'pending'), 'waiting'], [entry(21, 'commit-missing'), 'missing']);
    const all = () => el.querySelector<HTMLButtonElement>('[data-testid="my-cubes-show-all"]');
    expect(cards(el, 'my-cubes-list').map(word)).toEqual(['Waiting for a block', ...Array(8).fill('Confirmed')]);
    expect(text(all())).toBe('Show all 14');
    vi.stubGlobal('innerWidth', 390);
    window.dispatchEvent(new Event('resize'));
    TestBed.tick();
    expect(cards(el, 'my-cubes-list')).toHaveLength(5);
    all()!.click();
    TestBed.tick();
    expect([cards(el, 'my-cubes-list').length, all()]).toEqual([13, null]);
  });

  it('without a wallet: what needs the reader and what names no owner is there, the rest is not', () => {
    const { el, show, wallet, connect } = setUp();
    wallet.next(null);
    show([entry(0, 'commit-missing'), 'missing'], [entry(1, 'exported'), 'exported'], [entry(2, 'pending'), 'waiting'], [entry(3, 'confirmed')], [entry(4, 'pending', { payer: null }), 'waiting']);
    expect(el.querySelectorAll('[data-testid="my-cube"]')).toHaveLength(3);
    expect([...cards(el, 'my-cubes-rows'), ...cards(el, 'my-cubes-list')].map((c) => c.dataset['reveal'])).toEqual([id(0, 'e'), id(1, 'e'), id(4, 'e')]);
    el.querySelector<HTMLButtonElement>('[data-testid="my-cubes-connect-link"]')!.click();
    expect(connect).toHaveBeenCalledOnce();
    // Another wallet's mints are not this one's.
    wallet.next({ ordinalsAddress: 'bcrt1pother', paymentAddress: 'bcrt1qother' });
    TestBed.tick();
    expect([...el.querySelectorAll<HTMLElement>('[data-testid="my-cube"]')].map((c) => c.dataset['reveal'])).toEqual([id(4, 'e')]);
  });

  describe('the buttons', () => {
    it('Send again sends this mint, is off meanwhile, and a refusal stands in the row', async () => {
      const { el, show, resend, settle } = setUp();
      let answer: (reason: string | null) => void = () => undefined;
      resend.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
      show([entry(0, 'commit-missing'), 'missing'], [entry(1, 'commit-missing'), 'missing']);
      const [first, second] = cards(el, 'my-cubes-rows');
      role<HTMLButtonElement>(first, 'action')!.click();
      TestBed.tick();
      expect(resend).toHaveBeenCalledExactlyOnceWith(id(0, 'c'));
      expect([first, second].map((r) => role<HTMLButtonElement>(r, 'action')!.disabled)).toEqual([true, true]);
      answer('The fee rate is too low.');
      await settle();
      expect([first, second].map((r) => text(role(r, 'failed')))).toEqual(['The fee rate is too low.', '']);
      expect(role<HTMLButtonElement>(first, 'action')!.disabled).toBe(false);
    });

    it('a list the browser cannot change is told in the row', async () => {
      const { el, show, remove, settle } = setUp();
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      remove.mockRejectedValue(new Error('denied'));
      show([entry(0, 'pending'), 'replaced-confirmed']);
      role<HTMLButtonElement>(cards(el, 'my-cubes-rows')[0], 'action')!.click();
      await settle();
      expect(remove).toHaveBeenCalledExactlyOnceWith(id(0, 'c'));
      expect(text(role(el, 'failed'))).toBe('Your browser could not change this list. Reload the page and try again.');
    });

    it('a single click on Discard deletes nothing: it asks, with the focus on "Keep it", and Escape keeps', async () => {
      const { el, show, remove, settle } = setUp();
      show([entry(0, 'exported'), 'exported']);
      const discard = () => role<HTMLButtonElement>(el, 'action');
      discard()!.click();
      await settle();
      expect(remove).not.toHaveBeenCalled();
      expect([text(role(el, 'discard-yes')), text(role(el, 'discard-no')), discard()]).toEqual(['Yes, discard it', 'Keep it', null]);
      expect(document.activeElement).toBe(role(el, 'discard-no'));

      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle();
      expect(text(discard())).toBe('Discard');
      discard()!.click();
      await settle();
      role(el, 'discard-no')!.click();
      await settle();
      expect(text(discard())).toBe('Discard');
      expect(remove).not.toHaveBeenCalled();

      discard()!.click();
      await settle();
      role(el, 'discard-yes')!.click();
      await settle();
      expect(remove).toHaveBeenCalledExactlyOnceWith(id(0, 'c'));
    });
  });

  it('every shortened id has the whole one in its tooltip and behind a tap; Copy takes the whole one, and a refusal opens it', async () => {
    const { el, show, settle } = setUp();
    show([entry(0, 'commit-missing'), 'missing'], [entry(1, 'pending'), 'waiting']);
    const [row] = cards(el, 'my-cubes-rows');
    const ids = [...row.querySelectorAll<HTMLButtonElement>('[data-role="id"]')];
    expect(ids.map((b) => b.title)).toEqual([id(0, 'c'), id(0, 'e')]);
    expect(text(ids[0])).not.toBe(id(0, 'c'));
    ids[0].click();
    TestBed.tick();
    expect(text(ids[0])).toBe(id(0, 'c'));
    const link = cards(el, 'my-cubes-list')[0].querySelector('a')!;
    expect([link.title, link.href, link.target, link.rel]).toEqual([id(1, 'e'), `https://ordpool.space/tx/${id(1, 'e')}`, '_blank', 'noopener']);

    const copy = row.querySelectorAll<HTMLButtonElement>('[data-role="copy"]')[1];
    const writeText = vi.fn(async (_text: string) => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    copy.click();
    await settle();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(id(0, 'e'));
    expect([text(copy), text(ids[1])]).toEqual(['Copied', text(ids[1])]);
    vi.stubGlobal('navigator', {});
    copy.click();
    await settle();
    expect([text(copy), text(ids[1])]).toEqual(['Copy', id(0, 'e')]);
  });

  it('a page left open past midnight: "today" turns into the date', () => {
    const { el, show } = setUp();
    show([entry(0, 'pending'), 'waiting']);
    expect(text(role(el, 'time'))).toBe('sent today 14:32');
    vi.advanceTimersByTime(10 * 60 * 60_000);
    TestBed.tick();
    expect(text(role(el, 'time'))).toBe('sent 2026-12-21 14:32');
    expect(role(el, 'time')!.title).toContain('2026-12-21');
  });

  it('a cube is drawn in the isolated frame, from the kept transaction while no node may have it; anything else says "No preview"', async () => {
    const { el, show, settle } = setUp();
    const cube = REAL_CUBES[2];
    show([entry(0, 'confirmed')], [entry(1, 'exported', { reveal: { txid: id(1, 'e'), hex: cube.revealHex } }), 'exported'], [entry(2, 'exported'), 'exported']);
    await vi.waitFor(async () => { await settle(); expect(el.querySelectorAll('[data-role="preview"]')).toHaveLength(2); });
    for (const frame of el.querySelectorAll('[data-role="preview"]')) {
      expect([frame.getAttribute('sandbox'), frame.getAttribute('referrerpolicy'), frame.hasAttribute('src')]).toEqual(['allow-scripts', 'no-referrer', false]);
    }
    const [real, none] = cards(el, 'my-cubes-rows');
    expect(real.querySelector('iframe')).toBeTruthy();
    expect([none.querySelector('iframe'), text(role(none, 'no-preview')), text(role(none, 'action'))]).toEqual([null, 'No preview', 'Discard']);
  });
});
