/**
 * @test-kind unit (seam)
 * Real:   CoinCard rendered with its template (TestBed, JIT), and the
 *         SDK's coinCardView computing the views from candidate coins of each kind
 * Faked:  nothing; the candidates are plain values in the shape the page passes
 * Proves: the rendered card shows exactly what coinCardView returns: the amount, the badge,
 *         the fee line, the outpoint line with the full outpoint in title, each content line
 *         with its link and title (a rune with its amount), the reason a coin cannot be
 *         picked, each status note, the scan button's label, and the radio checked and
 *         disabled as the view says; with a rate each amount carries its value in dollars
 *
 * Load-bearing seam test: the SDK's own suite pins coinCardView's strings, and only this
 * spec pins that cubes renders them verbatim. A card that retypes, drops or reorders one
 * of them is red here and green everywhere else.
 */
import { Input, provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { CoinCardView, coinCardView, FiatRate, UtxoScanBucket } from 'ordpool-sdk';

import { AssetLine } from './asset-line';
import { AssetLineText } from './asset-line-text';
import { CoinCard } from './coin-card';

const INSCRIPTION = `${'ab'.repeat(32)}i0`;
const RARE_TXID = 'cd'.repeat(32);

const USD: FiatRate = { rate: 65_000, currency: 'USD' };

/** One card per kind of coin a list meets. */
const cards = (fiat: FiatRate | null): { name: string; bucket: UtxoScanBucket; view: CoinCardView }[] => [
  {
    // Recommended, picked, over-paying, plain bitcoin, unconfirmed.
    name: 'a recommended plain coin that over-pays',
    bucket: 'clean',
    view: coinCardView(
      { txid: 'ef'.repeat(32), vout: 1, value: 21_000, bucket: 'clean', status: { confirmed: false } },
      {
        feeRate: 5,
        fiat,
        recommendation: { status: 'auto', recommended: { txid: 'ef'.repeat(32), vout: 1 } },
        pickedOutpoint: `${'ef'.repeat(32)}:1`,
        fee: { txid: 'ef'.repeat(32), vout: 1, finalFeeSats: 1_200, vsize: 240, absorbedSubDustSats: 246 },
      },
    ),
  },
  {
    // The best fit of a blocked mint, carrying an inscription and a rare sat.
    name: 'a best-fit coin carrying assets',
    bucket: 'assets',
    view: coinCardView(
      {
        txid: RARE_TXID, vout: 0, value: 100_000, bucket: 'assets',
        assets: {
          inscriptionIds: [INSCRIPTION], catIds: [], cats: [], catSat: null,
          rareSat: { sat: '2500000000', block: 5, rarity: 'uncommon' },
          rareSats: [{ sat: '2500000000', offset: 0, block: 5, kind: 'uncommon' }],
          incomplete: false, moreRareSats: false,
          // Three runes: divisibility 2, divisibility 0, and one whose balance
          // could not be read, which says so instead of dropping the amount.
          runeNames: ['UNCOMMON•GOODS', 'ZERO•DIV•RUNE', 'NO•BALANCE•RUNE'],
          runeBalances: {
            'UNCOMMON•GOODS': { amount: '100000', divisibility: 2, symbol: '@' },
            'ZERO•DIV•RUNE': { amount: '7', divisibility: 0, symbol: null },
          },
        },
        status: { confirmed: true },
      },
      {
        feeRate: 5,
        fiat,
        recommendation: { status: 'expert-required', recommended: { txid: RARE_TXID, vout: 0 } },
        pickedOutpoint: null,
        fee: { txid: RARE_TXID, vout: 0, finalFeeSats: 765, vsize: 153, absorbedSubDustSats: 0 },
      },
    ),
  },
  {
    // Too small at this rate and not scanned: dimmed, the reason, the note.
    name: 'a coin that cannot pay and was not scanned',
    bucket: 'unscanned',
    view: coinCardView(
      { txid: '12'.repeat(32), vout: 2, value: 546, bucket: 'unscanned', status: { confirmed: false } },
      {
        feeRate: 5,
        fiat,
        recommendation: null,
        pickedOutpoint: null,
        fee: { txid: '12'.repeat(32), vout: 2, finalFeeSats: null, vsize: null, absorbedSubDustSats: null },
      },
    ),
  },
  {
    // Not scanned yet and able to pay: pickable, with the card's "Check" button.
    name: 'a coin that can pay and was not scanned',
    bucket: 'unscanned',
    view: coinCardView(
      { txid: '56'.repeat(32), vout: 1, value: 40_000, bucket: 'unscanned', status: { confirmed: true } },
      {
        feeRate: 5,
        fiat,
        recommendation: null,
        pickedOutpoint: null,
        fee: { txid: '56'.repeat(32), vout: 1, finalFeeSats: 750, vsize: 150, absorbedSubDustSats: 0 },
      },
    ),
  },
  {
    // Content that could not be checked: pickable, its content line says so.
    name: 'a coin whose content could not be checked',
    bucket: 'failed',
    view: coinCardView(
      { txid: '34'.repeat(32), vout: 0, value: 50_000, bucket: 'failed', status: { confirmed: true } },
      {
        feeRate: 0.5,
        fiat,
        recommendation: null,
        pickedOutpoint: null,
        fee: { txid: '34'.repeat(32), vout: 0, finalFeeSats: 300, vsize: 150, absorbedSubDustSats: 0 },
      },
    ),
  },
  {
    // More inscriptions than anyone reads by name: one counted line, the list behind it.
    name: 'a coin carrying twelve inscriptions',
    bucket: 'assets',
    view: coinCardView(
      {
        txid: '78'.repeat(32), vout: 0, value: 60_000, bucket: 'assets',
        assets: {
          inscriptionIds: Array.from({ length: 12 }, (_, i) => `${i.toString(16).padStart(64, '0')}i0`),
          catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false,
          runeNames: [], runeBalances: null,
        },
        status: { confirmed: true },
      },
      {
        feeRate: 5,
        fiat,
        recommendation: null,
        pickedOutpoint: null,
        fee: { txid: '78'.repeat(32), vout: 0, finalFeeSats: 765, vsize: 153, absorbedSubDustSats: 0 },
      },
    ),
  },
];
const views = cards(null);

function render(view: CoinCardView, bucket: UtxoScanBucket): ComponentFixture<CoinCard> {
  TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
  const fixture = TestBed.createComponent(CoinCard);
  fixture.componentRef.setInput('view', view);
  fixture.componentRef.setInput('index', 0);
  fixture.componentRef.setInput('bucket', bucket);
  fixture.detectChanges();
  return fixture;
}

const text = (el: Element | null): string | null => el?.textContent?.trim() ?? null;

describe('CoinCard renders coinCardView verbatim', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    // vitest runs the component through JIT, which cannot see an `input()`
    // field before the class is instantiated. The Angular CLI adds exactly this
    // decorator for JIT builds; the spec does the same so `setInput` reaches
    // the signal (as funding-dropped-selection.vitest.ts does).
    for (const name of ['view', 'index', 'bucket']) {
      Input({ isSignal: true, alias: name, required: true } as never)(CoinCard.prototype, name);
    }
    Input({ isSignal: true, alias: 'line', required: true } as never)(AssetLineText.prototype, 'line');
    Input({ isSignal: true, alias: 'line', required: true } as never)(AssetLine.prototype, 'line');
    Input({ isSignal: true, alias: 'testId', required: false } as never)(AssetLine.prototype, 'testId');
    Input({ isSignal: true, alias: 'complete', required: false } as never)(AssetLine.prototype, 'complete');
  });

  for (const { name, bucket, view } of views) {
    it(name, () => {
      const root: HTMLElement = render(view, bucket).nativeElement;
      const radio = root.querySelector('input[type="radio"]') as HTMLInputElement;

      expect(text(root.querySelector('[data-role="amount"]'))).toBe(view.amountLabel);
      expect(text(root.querySelector('[data-role="badge"]'))).toBe(view.badge);
      expect(text(root.querySelector('[data-role="fee"]'))).toBe(view.feeLine);
      const outpointLine = root.querySelector('[data-role="outpoint"]');
      expect(text(outpointLine)).toBe(view.outpointLine);
      expect(outpointLine?.getAttribute('title')).toBe(view.outpointTitle);

      // A line reads as its `text`; an identifier in it stands in its own
      // element (the identifier face) holding the SDK's `parts.short`, after
      // the words of `parts.label`. A cat number is a name and has none.
      const lines = [...root.querySelectorAll('[data-role="content"]')].map((line) => {
        const target = line.querySelector('a, button, span');
        const id = target?.querySelector('[data-role="asset-id"]') ?? null;
        const words = target?.cloneNode(true) as Element | undefined;
        words?.querySelector('[data-role="asset-id"]')?.remove();
        return {
          text: text(target),
          title: target?.getAttribute('title') ?? null,
          href: target?.tagName === 'A' ? target.getAttribute('href') : null,
          words: text(words ?? null),
          identifier: text(id),
        };
      });
      expect(lines).toEqual(view.contentLines.map((line) => ({
        text: line.text,
        title: line.title,
        href: line.href,
        words: line.parts?.label ?? line.text,
        identifier: line.parts?.short ?? null,
      })));
      expect(view.contentLines.some((line) => line.parts?.short)).toBe(name === 'a best-fit coin carrying assets');

      expect(text(root.querySelector('[data-role="disabled-reason"]'))).toBe(view.disabledReason);
      expect([...root.querySelectorAll('[data-role="note"]')].map(text)).toEqual(view.statusNotes);
      expect(text(root.querySelector('[data-role="scan"]'))).toBe(view.scanAction?.label ?? null);
      expect(radio.checked).toBe(view.picked);
      expect(radio.disabled).toBe(view.disabledReason !== null);
    });
  }

  it('with a rate every amount carries its value, the radio is named with it once, and without a rate no value shows', () => {
    const shown = (fiat: FiatRate | null) => {
      TestBed.resetTestingModule();
      const { view, bucket } = cards(fiat)[0];
      const root: HTMLElement = render(view, bucket).nativeElement;
      return [
        text(root.querySelector('[data-role="amount"]')),
        root.querySelector('input[type="radio"]')?.getAttribute('aria-label'),
        text(root.querySelector('[data-role="fee"]')),
      ].map((t) => t?.replace(/\u00a0/g, ' '));
    };
    expect(shown(USD)).toEqual([
      '21 000 sats ($13.65)',
      '21 000 sats ($13.65)',
      'Fee 1 200 sats ($0.78), including 246 sats ($0.16) of change too small to send back',
    ]);
    expect(shown(null)).toEqual(['21 000 sats', '21 000 sats', 'Fee 1 200 sats, including 246 sats of change too small to send back']);
  });

  it('the amount can break before its value and nowhere else, the text staying the SDK\'s', () => {
    const amount = (fiat: FiatRate | null) => {
      TestBed.resetTestingModule();
      const { view, bucket } = cards(fiat)[0];
      const el = (render(view, bucket).nativeElement as HTMLElement).querySelector('[data-role="amount"]')!;
      expect(el.textContent).toBe(view.amountLabel);
      const breaks = [...el.querySelectorAll('wbr')].map((w) => w.nextSibling?.textContent);
      return { breaks, spaces: el.textContent?.includes(' ') };
    };
    expect(amount(USD)).toEqual({ breaks: ['($13.65)'], spaces: false });
    expect(amount(null)).toEqual({ breaks: [], spaces: false });
  });

  it('a counted line opens the SDK\'s full list, each asset linked, and never picks the coin', () => {
    const { view, bucket } = views[views.length - 1];
    const [line] = view.contentLines;
    const fixture = render(view, bucket);
    const root: HTMLElement = fixture.nativeElement;
    document.body.append(root);
    let picks = 0;
    fixture.componentInstance.pick.subscribe(() => picks++);
    const button = root.querySelector<HTMLButtonElement>('[data-role="asset-count"]');
    expect(text(button)).toBe('12\u00a0inscriptions');
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('[data-role="asset-items"]')).toBeNull();

    button?.click();
    fixture.detectChanges();
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    const items = [...root.querySelectorAll('[data-role="asset-items"] a')];
    expect(items).toHaveLength(12);
    expect(items.map((a) => [text(a), a.getAttribute('title'), a.getAttribute('href')]))
      .toEqual(line.items?.map((item) => [item.text, item.title, item.href]));
    expect(picks).toBe(0);
    expect(root.querySelector<HTMLInputElement>('input[type="radio"]')?.checked).toBe(false);

    button?.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-role="asset-items"]')).toBeNull();
    root.remove();
  });

  it('covers the strings it claims to: every field the views above carry is non-empty somewhere', () => {
    // The cases above are only evidence if between them they exercise each
    // field; a set of views that never has a badge would pass a card that
    // drops the badge.
    expect(views.some((v) => v.view.badge === 'Recommended')).toBe(true);
    expect(views.some((v) => v.view.badge === 'Best fit, not picked')).toBe(true);
    expect(views.some((v) => v.view.disabledReason !== null)).toBe(true);
    expect(views.some((v) => v.view.statusNotes.length > 1)).toBe(true);
    expect(views.some((v) => v.view.contentLines.some((l) => l.href !== null))).toBe(true);
    expect(views.some((v) => v.view.contentLines.some((l) => l.href === null))).toBe(true);
    expect(views.some((v) => v.view.picked)).toBe(true);
    expect(views.some((v) => v.view.feeLine?.includes('including'))).toBe(true);
    expect(views.some((v) => v.view.feeLine === null)).toBe(true);
    expect(views.some((v) => v.view.scanAction?.label === 'Check')).toBe(true);
    expect(views.some((v) => v.view.scanAction?.label === 'Check again')).toBe(true);
    // A coin that cannot pay offers no scan: a scan would not make it pickable.
    expect(views.some((v) => v.view.disabledReason !== null && v.bucket === 'unscanned' && v.view.scanAction === null)).toBe(true);
    // A rune line carries the amount this coin holds, at divisibility 2 and 0,
    // and says so when the amount could not be read.
    const runeLines = views.flatMap((v) => v.view.contentLines.map((l) => l.text)).filter((t) => /^Rune\s/.test(t));
    expect(runeLines).toEqual([
      // ord writes a pile without group separators (`Display for Pile`).
      'Rune UNCOMMON•GOODS 1000\u00a0@',
      'Rune ZERO•DIV•RUNE 7\u00a0¤',
      'Rune NO•BALANCE•RUNE (amount unknown)',
    ]);
  });
});
