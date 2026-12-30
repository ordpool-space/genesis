import type { Locator, Page } from '@playwright/test';

/**
 * The form kit's geometry (HQ FORM-CONCEPT.md, "Spacing, alignment, type"),
 * measured in the page: what a reader sees as one left edge, one right edge and
 * two gaps. Each function returns the violations as sentences naming the
 * element, so a red lane says what moved and by how much; an empty list is the
 * pass.
 *
 * Half a pixel of tolerance: layout positions are fractional, and the defects
 * this is for (a stray margin, a utility padding, a component-local gap) move
 * an element by whole pixels.
 */
const TOLERANCE_PX = 0.5;

/**
 * The checkout column: every piece named in `leftEdge` starts on the column's
 * left content edge, every piece in `rightEdge` ends on its right content edge,
 * the column's sections stand `--form-gap` apart and the parts of each section
 * `--form-gap-sm` apart. Pieces that are not rendered in this state are
 * skipped; the caller names the ones it expects with `required`.
 */
export async function formColumnViolations(
  column: Locator,
  pieces: { leftEdge: string[]; rightEdge: string[]; required: string[] },
): Promise<string[]> {
  return column.evaluate((root, p) => {
    const tol = p.tol;
    const out: string[] = [];
    const cs = getComputedStyle(root);
    const box = root.getBoundingClientRect();
    const left = box.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
    const right = box.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
    const px = (v: string): number => {
      const probe = document.createElement('div');
      probe.style.width = v;
      root.appendChild(probe);
      const w = probe.getBoundingClientRect().width;
      probe.remove();
      return w;
    };
    const gap = px('var(--form-gap)');
    const gapSm = px('var(--form-gap-sm)');
    if (!(gap > 0) || !(gapSm > 0)) out.push(`the gap tokens do not resolve: --form-gap ${gap}px, --form-gap-sm ${gapSm}px`);

    const shown = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const byId = (id: string): Element[] =>
      [...root.querySelectorAll(id.endsWith('*') ? `[data-testid^="${id.slice(0, -1)}"]` : `[data-testid="${id}"]`)].filter(shown);

    for (const id of p.required) {
      if (byId(id).length === 0) out.push(`${id} is not on screen`);
    }
    for (const id of p.leftEdge) {
      for (const el of byId(id)) {
        const d = el.getBoundingClientRect().left - left;
        if (Math.abs(d) > tol) out.push(`${id} starts ${d.toFixed(1)} px off the left edge`);
      }
    }
    for (const id of p.rightEdge) {
      for (const el of byId(id)) {
        const d = el.getBoundingClientRect().right - right;
        if (Math.abs(d) > tol) out.push(`${id} ends ${d.toFixed(1)} px off the right edge`);
      }
    }

    // Consecutive rendered children of a flex column, measured edge to edge.
    const gaps = (parent: Element, want: number, label: string): void => {
      const kids = [...parent.children].filter(shown);
      for (let i = 1; i < kids.length; i++) {
        const d = kids[i].getBoundingClientRect().top - kids[i - 1].getBoundingClientRect().bottom;
        if (Math.abs(d - want) > tol) {
          const name = (el: Element) => el.getAttribute('data-testid') ?? el.tagName.toLowerCase() + '.' + [...el.classList].join('.');
          out.push(`${label}: ${d.toFixed(1)} px between ${name(kids[i - 1])} and ${name(kids[i])}, the token is ${want.toFixed(1)} px`);
        }
      }
    };
    gaps(root, gap, 'section gap');
    for (const section of root.querySelectorAll('.form-section')) {
      if (shown(section)) gaps(section, gapSm, 'gap inside a section');
    }
    return out;
  }, { ...pieces, tol: TOLERANCE_PX });
}

/**
 * The connect dialog: every row has one height, every row button one width
 * (the widest label's) and one right edge, and every logo starts on the edge
 * the intro line starts on.
 */
export async function connectDialogViolations(dialog: Locator): Promise<string[]> {
  return dialog.evaluate((root, tol) => {
    const out: string[] = [];
    const rects = (sel: string) => [...root.querySelectorAll(sel)].map((el) => ({ el, r: el.getBoundingClientRect() }));
    const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);

    const actions = rects('.connect-action');
    if (actions.length < 2) out.push(`${actions.length} row buttons, a dialog with one cannot show an equal width`);
    const widths = actions.map((a) => a.r.width);
    if (spread(widths) > tol) out.push(`row buttons are ${[...new Set(widths.map((w) => w.toFixed(1)))].join(' / ')} px wide, not one width`);
    const rights = actions.map((a) => a.r.right);
    if (spread(rights) > tol) out.push(`row buttons end at ${[...new Set(rights.map((x) => x.toFixed(1)))].join(' / ')} px, not on one edge`);

    const rows = rects('.connect-row');
    const heights = rows.map((a) => a.r.height);
    if (spread(heights) > tol) out.push(`rows are ${[...new Set(heights.map((h) => h.toFixed(1)))].join(' / ')} px tall, not one height`);

    const intro = root.querySelector('.connect-intro')?.getBoundingClientRect();
    if (!intro) out.push('the intro line is not on screen');
    for (const { el, r } of rects('.connect-logo')) {
      if (intro && Math.abs(r.left - intro.left) > tol) {
        out.push(`${el.closest('[data-testid]')?.getAttribute('data-testid') ?? 'a logo'} starts ${(r.left - intro.left).toFixed(1)} px off the intro's edge`);
      }
    }
    return out;
  }, TOLERANCE_PX);
}

/** Each text on a coin card that runs past the card's right edge, with how far. */
export async function coinCardOverflows(list: Locator): Promise<string[]> {
  return list.evaluate((el) => {
    const out: string[] = [];
    const range = document.createRange();
    for (const card of el.querySelectorAll('.coin-card')) {
      const edge = card.getBoundingClientRect().right;
      for (const part of card.querySelectorAll('[data-role]')) {
        range.selectNodeContents(part);
        const over = Math.max(...[...range.getClientRects()].map((r) => r.right)) - edge;
        if (over > 0) out.push(`${part.getAttribute('data-role')} "${part.textContent?.trim()}" runs ${over.toFixed(1)} px past its card`);
      }
    }
    return out;
  });
}

/**
 * A number never breaks from its unit or its word (HQ FORM-CONCEPT.md,
 * "Numbers never break"): "21 000 sats", "0.02000000 BTC", "5 sat/vB", "block 6", "Fee 954 sats"
 * stay on one line, and a line breaks only between parts. Each such pair in
 * the text under `root` is measured with a Range, and a pair whose glyphs sit
 * on more than one line is named. Text that wraps elsewhere passes.
 */
export async function numberBreaks(root: Locator): Promise<string[]> {
  return root.evaluate((el) => {
    const pairs = /\d[\d\u00a0 ]*(?:\.\d{8})?[\u00a0 ](?:sat\/vB|(?:sats?|BTC)(?:\u00a0\([^)]*\))?|vB|weight[\u00a0 ]units)(?![a-z])|(?:block|Fee|Cat|Cube|commit|reveal)[\u00a0 ]#?\d[\d\u00a0 ]*\d|(?:block|Fee|Cat|Cube|commit|reveal)[\u00a0 ]#?\d/g;
    const out: string[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      for (const match of text.matchAll(pairs)) {
        const start = match.index ?? 0;
        range.setStart(node, start);
        range.setEnd(node, start + match[0].length);
        const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.top);
        if (tops.length > 0 && Math.max(...tops) - Math.min(...tops) > 2) {
          const owner = node.parentElement?.closest('[data-testid]')?.getAttribute('data-testid') ?? node.parentElement?.tagName.toLowerCase();
          out.push(`"${match[0].replace(/\u00a0/g, '\u2423')}" in ${owner} breaks across lines`);
        }
      }
    }
    return out;
  });
}

/**
 * The ledger's numbers end on the column's right edge (HQ FORM-CONCEPT.md,
 * "Cost line"): the rightmost glyph of its value columns, measured with a
 * Range on the text, not the cell box, stands where the ledger's box ends,
 * at every width. A column that stays in the grid empty (a fiat column
 * without a rate) keeps its gap and holds the numbers off the edge while
 * every box still lines up, so the box checks cannot see it. The "Paid from"
 * row is left out: its "Change" link ends on the edge either way.
 */
export async function ledgerTextEdgeViolations(ledger: Locator): Promise<string[]> {
  return ledger.evaluate((el) => {
    const edge = el.getBoundingClientRect().right;
    const range = document.createRange();
    let right = -Infinity;
    let owner = '';
    for (const cell of el.querySelectorAll('.ledger-value')) {
      if (cell.closest('.ledger-row') || !(cell.textContent ?? '').trim()) continue;
      range.selectNodeContents(cell);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      if (rects.length === 0) continue;
      const cellRight = Math.max(...rects.map((r) => r.right));
      if (cellRight > right) {
        right = cellRight;
        owner = cell.getAttribute('data-testid') ?? '';
      }
    }
    if (right === -Infinity) return ['the ledger shows no number'];
    const off = edge - right;
    return Math.abs(off) > 0.5 ? [`the ledger's numbers end ${off.toFixed(1)} px before its right edge (rightmost: ${owner})`] : [];
  });
}

/** The room a fee-strip text needs on each side inside its segment (HQ FORM-CONCEPT.md, "Fee rate"). */
export const FEE_STRIP_RESERVE_PX = 4;

/** One fee-strip measurement: what is wrong, and each segment's tightest side. */
export interface FeeStripReading {
  violations: string[];
  /** Per segment test id: the smallest gap, in px, between any word of its text and the segment's inner border edge. */
  reserves: Record<string, number>;
}

/**
 * The fee strip at any width (HQ FORM-CONCEPT.md, "Fee rate"). Every word of
 * each segment, read with a Range on its text node, keeps FEE_STRIP_RESERVE_PX
 * to both inner edges of the segment's border (its padding counts as room;
 * the label and the rate are grid items as wide as the segment, so their
 * element boxes say nothing about the text); a label may break between words, never
 * inside one; every segment stays inside the strip; and the rates of a row of
 * segments stand on one baseline (within 1 px). The strip clips its overflow,
 * so text pushed past a segment is hidden rather than scrolled, and only the
 * text's own position shows it.
 */
export async function feeStripReading(bar: Locator): Promise<FeeStripReading> {
  return bar.evaluate((strip, reserve) => {
    const violations: string[] = [];
    const reserves: Record<string, number> = {};
    const stripBox = strip.getBoundingClientRect();
    const range = document.createRange();
    const rateBottoms: { top: number; bottom: number; name: string }[] = [];
    for (const segment of strip.querySelectorAll<HTMLElement>('.fee-bar-segment')) {
      const name = segment.getAttribute('data-testid') ?? 'a segment';
      const box = segment.getBoundingClientRect();
      if (box.left < stripBox.left - 0.5 || box.right > stripBox.right + 0.5) violations.push(`${name} runs out of the strip`);
      const style = getComputedStyle(segment);
      const left = box.left + parseFloat(style.borderLeftWidth);
      const right = box.right - parseFloat(style.borderRightWidth);
      let tightest = Infinity;
      const walker = document.createTreeWalker(segment, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const word of (node.textContent ?? '').matchAll(/\S+/g)) {
          range.setStart(node, word.index ?? 0);
          range.setEnd(node, (word.index ?? 0) + word[0].length);
          const rects = [...range.getClientRects()].filter((r) => r.width > 0);
          if (new Set(rects.map((r) => Math.round(r.top))).size > 1) violations.push(`"${word[0]}" in ${name} breaks inside the word`);
          for (const r of rects) tightest = Math.min(tightest, r.left - left, right - r.right);
        }
      }
      reserves[name] = +tightest.toFixed(1);
      if (tightest < reserve - 0.05) violations.push(`${name} keeps ${tightest.toFixed(1)} px beside its text, under ${reserve}`);
      const rate = segment.querySelector('strong');
      if (rate) rateBottoms.push({ top: Math.round(box.top), bottom: rate.getBoundingClientRect().bottom, name });
    }
    for (const row of new Set(rateBottoms.map((r) => r.top))) {
      const rates = rateBottoms.filter((r) => r.top === row);
      const spread = Math.max(...rates.map((r) => r.bottom)) - Math.min(...rates.map((r) => r.bottom));
      if (spread > 1) violations.push(`the rates of the row at ${row} px stand ${spread.toFixed(1)} px apart: ${rates.map((r) => r.name).join(', ')}`);
    }
    return { violations, reserves };
  }, FEE_STRIP_RESERVE_PX);
}

/**
 * An identifier on a coin card stays in one piece (HQ FORM-CONCEPT.md,
 * "Numbers never break"): a shortened id ("ab12cd34…ef56ab78i0") and a cat or
 * inscription number ("#4242"). The card may break the line before one, on
 * the ordinary space after "Inscription" or "Cat", never inside it. A rune
 * name is left out: it has no break opportunity of its own and breaks where
 * it alone is wider than the line (assetLinesOutside keeps it in its box).
 * Each token under `root` is measured with a Range, and one whose glyphs sit
 * on more than one line is named.
 */
export async function identifierBreaks(root: Locator): Promise<string[]> {
  return root.evaluate((el) => {
    const tokens = /[0-9a-f]{4,}\u2026[0-9a-fi]{4,}|#\d+/g;
    const out: string[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of (node.textContent ?? '').matchAll(tokens)) {
        const start = match.index ?? 0;
        range.setStart(node, start);
        range.setEnd(node, start + match[0].length);
        const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.top);
        if (tops.length > 0 && Math.max(...tops) - Math.min(...tops) > 2) out.push(`"${match[0]}" breaks across lines`);
      }
    }
    return out;
  });
}

/**
 * Every glyph of an asset line stays inside its coin card or notice (HQ
 * FORM-CONCEPT.md, asset lines break anywhere): each text node under a card's
 * content line or a notice list item, read with a Range, ends within the
 * content box of its `.coin-card` or `.form-notice`. A box that clips or a
 * page that scrolls would hide the same overflow from a box-based check.
 */
export async function assetLinesOutside(root: Locator): Promise<string[]> {
  return root.evaluate((el) => {
    const out: string[] = [];
    const range = document.createRange();
    for (const line of el.querySelectorAll('.coin-card [data-role="content"], .form-notice-list > li')) {
      const box = line.closest('.coin-card, .form-notice');
      if (!box) continue;
      const r = box.getBoundingClientRect();
      const cs = getComputedStyle(box);
      const left = r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
      const right = r.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        range.selectNodeContents(node);
        for (const rect of [...range.getClientRects()].filter((x) => x.width > 0)) {
          if (rect.right > right + 0.5 || rect.left < left - 0.5) {
            out.push(`"${(node.textContent ?? '').trim().slice(0, 40)}" runs ${(rect.right - right).toFixed(1)} px past its ${box.classList.contains('coin-card') ? 'coin card' : 'notice'}`);
            break;
          }
        }
      }
    }
    return out;
  });
}

/**
 * Every ledger cell, "Paid from" aside, that is not on one line or is wider
 * than its cell, and every amount that is not on the first line of a label
 * that breaks. A label may break between words only where label, gap and its
 * own amount, each on one line, are wider than the ledger (HQ
 * FORM-CONCEPT.md, "Cost line"); the text says which of the two it is. For a
 * ledger without a rate: with one, `ledgerFitReading` reads the two lines of a row.
 */
export async function ledgerRowBreaks(ledger: Locator): Promise<string[]> {
  return ledger.evaluate((root) => {
    const range = document.createRange();
    const oneLineWidth = (cell: HTMLElement): number => {
      const before = cell.style.whiteSpace;
      cell.style.whiteSpace = 'nowrap';
      range.selectNodeContents(cell);
      const { width } = range.getBoundingClientRect();
      cell.style.whiteSpace = before;
      return width;
    };
    const cells = [...root.querySelectorAll<HTMLElement>('.ledger-label, .ledger-value')].filter((cell) => !cell.closest('.ledger-wide'));
    return cells.flatMap((cell) => {
      const name = cell.getAttribute('data-testid') ?? (cell.textContent ?? '').trim();
      const lineHeight = parseFloat(getComputedStyle(cell).lineHeight);
      const out: string[] = [];
      if (cell.scrollWidth > cell.clientWidth + 0.5) out.push(`${name} is ${cell.scrollWidth} px in a ${cell.clientWidth} px cell`);
      if (cell.getBoundingClientRect().height > lineHeight * 1.5) {
        const amount = cell.classList.contains('ledger-label') ? cell.nextElementSibling?.querySelector<HTMLElement>('.ledger-value') : null;
        const needed = amount ? oneLineWidth(cell) + parseFloat(getComputedStyle(root).columnGap) + oneLineWidth(amount) : 0;
        const firstTop = (el: HTMLElement): number => {
          range.selectNodeContents(el);
          return range.getClientRects()[0].top;
        };
        if (amount && Math.abs(firstTop(cell) - firstTop(amount)) > 2) out.push(`the amount beside ${name} is not on its first line`);
        out.push(needed > root.clientWidth ? `${name} breaks between words, the row does not hold it` : `${name} wraps onto a second line`);
      }
      return out;
    });
  });
}

/**
 * The ledger's main rows add up to the cost line (HQ FORM-CONCEPT.md, "Cost
 * line"): Commit, Reveal and the new cube's postage, read as rendered, sum to
 * "You pay". A sub-line (the leftover inside the commit fee) is part of the
 * row above it and is not added. Returns the parts and the total as numbers.
 */
export async function ledgerSum(page: Page): Promise<{ parts: Record<string, number>; total: number }> {
  const sats = async (testId: string) => Number(((await page.getByTestId(testId).textContent()) ?? '').replace(/\D/g, ''));
  const parts: Record<string, number> = {};
  for (const id of ['mint-found-funds-commit-fee', 'mint-found-funds-reveal-fee', 'mint-found-funds-postage']) parts[id] = await sats(id);
  return { parts, total: await sats('mint-total-cost') };
}

/**
 * The leftover is a sub-line of the commit (HQ FORM-CONCEPT.md): it stands
 * between the Commit and Reveal rows, its label set in from the column's
 * left edge and smaller than the main rows.
 */
export async function leftoverSubLineViolations(page: Page): Promise<string[]> {
  const box = async (id: string) => page.getByTestId(id).boundingBox();
  const commit = page.getByTestId('mint-ledger').locator('.ledger-label').first();
  const commitBox = await commit.boundingBox();
  const leftover = await box('mint-dust-fold-label');
  const reveal = await page.getByTestId('mint-ledger').locator('.ledger-label').nth(2).boundingBox();
  const out: string[] = [];
  if (!commitBox || !leftover || !reveal) return ['the commit, leftover or reveal label is missing'];
  if (!(leftover.y > commitBox.y && leftover.y < reveal.y)) out.push('the leftover does not stand between Commit and Reveal');
  const textLeft = async (loc: Locator) => loc.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    return Math.min(...[...r.getClientRects()].filter((x) => x.width > 0).map((x) => x.left));
  });
  const inset = (await textLeft(page.getByTestId('mint-dust-fold-label'))) - (await textLeft(commit));
  if (inset < 4) out.push(`the leftover label is set in ${inset.toFixed(1)} px, under 4`);
  const size = async (loc: Locator) => loc.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  if (!((await size(page.getByTestId('mint-found-funds-dust-fold'))) < (await size(page.getByTestId('mint-found-funds-commit-fee'))))) out.push('the leftover amount is not smaller than the commit fee');
  return out;
}

/**
 * The ledger's type sizes: a main row (label and amount) in the form's body
 * size, a sub-row (`.ledger-sub`) and the "Paid from" row (`.ledger-wide`) in
 * its small size (HQ FORM-CONCEPT.md, "Three sizes"), and so is a fiat amount
 * that stands under its sat amount below 576 px ("Cost line"). Both sizes are read
 * from the form's own tokens through a probe inside the ledger, so the check
 * follows the stylesheet instead of a copied pixel value. Cells hidden by
 * the layout (an empty fiat or vB column) are skipped.
 */
export async function ledgerSizeViolations(ledger: Locator): Promise<string[]> {
  return ledger.evaluate((root) => {
    const tokenPx = (token: string) => {
      const probe = document.createElement('span');
      probe.style.fontSize = `var(${token})`;
      root.appendChild(probe);
      const px = parseFloat(getComputedStyle(probe).fontSize);
      probe.remove();
      return px;
    };
    const body = tokenPx('--form-text-body');
    const small = tokenPx('--form-text-small');
    const out: string[] = [];
    if (!(small < body)) out.push(`small ${small} px is not below body ${body} px`);
    for (const el of root.querySelectorAll<HTMLElement>('.ledger-label, .ledger-value')) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || el.getClientRects().length === 0) continue;
      // Below 576 px the fiat amount stands under the sat amount in the
      // same cell (`.ledger-amount` then has a box of its own) and is small.
      const amount = el.closest('.ledger-amount');
      const stackedFiat = el.classList.contains('ledger-fiat') && amount !== null && getComputedStyle(amount).display !== 'contents';
      const sub = el.classList.contains('ledger-sub') || el.closest('.ledger-wide') !== null || stackedFiat;
      const want = sub ? small : body;
      const got = parseFloat(style.fontSize);
      if (Math.abs(got - want) > 0.1) {
        const name = el.getAttribute('data-testid') ?? el.textContent?.trim().slice(0, 30);
        out.push(`${name} is ${got} px, the ${sub ? 'small' : 'body'} size is ${want} px`);
      }
    }
    return out;
  });
}

/** What the cost line looks like at one width. */
export interface CostLineReading {
  violations: string[];
  /** How many text lines the cost line takes. */
  lines: number;
}

/**
 * The cost line at any width (HQ FORM-CONCEPT.md, "Cost line"): it breaks
 * between its units only. "You pay N sats" (`mint-total-price`), "($x)"
 * (`mint-total-fiat`, when it has text) and "M vB" (`mint-total-vsize`) each
 * stay on one line, read with a Range on their text; every unit stays inside
 * the line's box; the size ends on the line's right edge; the page does not
 * scroll sideways.
 */
export async function costLineReading(line: Locator): Promise<CostLineReading> {
  return line.evaluate((root) => {
    const out: string[] = [];
    const range = document.createRange();
    const lineBox = root.getBoundingClientRect();
    const textRects = (el: Element) => {
      range.selectNodeContents(el);
      return [...range.getClientRects()].filter((r) => r.width > 0);
    };
    const tops = new Set<number>();
    for (const id of ['mint-total-price', 'mint-total-fiat', 'mint-total-vsize']) {
      const el = root.querySelector(`[data-testid="${id}"]`);
      if (!el) { out.push(`${id} is missing`); continue; }
      const rects = textRects(el);
      if (rects.length === 0) continue;
      const half = parseFloat(getComputedStyle(el).lineHeight) / 2;
      const top = Math.min(...rects.map((r) => r.top));
      const bottom = Math.max(...rects.map((r) => r.top));
      if (bottom - top > half) out.push(`${id} breaks inside itself`);
      rects.forEach((r) => tops.add(Math.round(r.top)));
      const left = Math.min(...rects.map((r) => r.left));
      const right = Math.max(...rects.map((r) => r.right));
      if (left < lineBox.left - 0.5 || right > lineBox.right + 0.5) out.push(`${id} runs out of the cost line`);
      if (id === 'mint-total-vsize' && Math.abs(lineBox.right - right) > 0.5) out.push(`the size ends ${(lineBox.right - right).toFixed(1)} px before the line's right edge`);
    }
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    if (overflow > 0) out.push(`the page scrolls ${overflow} px sideways`);
    // Glyphs of one line differ by a pixel or two; lines are a line height apart.
    const sorted = [...tops].sort((a, b) => a - b);
    let lines = sorted.length ? 1 : 0;
    for (let i = 1; i < sorted.length; i++) if (sorted[i] - sorted[i - 1] > 4) lines++;
    return { violations: out, lines };
  });
}

/** What the ledger looks like with its fiat amounts, at one width. */
export interface LedgerFitReading {
  violations: string[];
  /** Labels on more than one line. */
  wrapped: number;
  /** Fiat amounts standing under their sat amount, right-aligned and smaller (below 576 px). */
  stacked: number;
}

/**
 * The ledger with a rate (HQ FORM-CONCEPT.md, "Cost line"): every amount stays
 * whole, a sat amount on its label's first line, nothing runs past the column
 * or scrolls the page sideways; below 576 px each fiat amount stands under its
 * sat amount in the same cell, ends on its right edge and is set smaller, and
 * from 576 px it stands in its own column on its label's first line.
 * Lines are read off the text (a Range), not the cell: a grid cell stretches to
 * its row, so beside a two-line label every cell is two lines tall while its
 * text is on one. "Paid from" (`.ledger-wide`) wraps by its own rule and is
 * read on its own (form-kit's `paidFromReading`).
 */
export async function ledgerFitReading(ledger: Locator): Promise<LedgerFitReading> {
  return ledger.evaluate((root) => {
    const out: string[] = [];
    const cells = [...root.querySelectorAll<HTMLElement>('.ledger-label, .ledger-value')].filter((cell) => !cell.closest('.ledger-wide'));
    const range = document.createRange();
    const textLines = (cell: Element): number[] => {
      range.selectNodeContents(cell);
      const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top));
      return [...new Set(tops)].sort((a, b) => a - b);
    };
    let wrapped = 0;
    let stacked = 0;
    for (const cell of cells) {
      const name = cell.getAttribute('data-testid') ?? (cell.textContent ?? '').trim();
      if (cell.getBoundingClientRect().width === 0) continue;
      if (cell.scrollWidth > cell.clientWidth + 0.5) out.push(`${name} is ${cell.scrollWidth} px in a ${cell.clientWidth} px cell`);
      const lines = textLines(cell);
      // Glyphs of two sizes on one line (the outpoint beside "Change") sit a
      // few px apart; a second line is a line height down.
      const half = parseFloat(getComputedStyle(cell).lineHeight) / 2;
      if (cell.classList.contains('ledger-label')) {
        if (lines.length > 1 && lines[lines.length - 1] - lines[0] > half) wrapped++;
        continue;
      }
      if (lines.length === 0) continue;
      if (lines[lines.length - 1] - lines[0] > half) out.push(`${name} breaks onto a second line`);
      // The fiat amount stands under its sat amount in the same cell,
      // right-aligned with it.
      // Below 576 px `.ledger-amount` has a box of its own and holds the sat
      // and fiat amounts stacked; from 576 px it takes no box and the fiat
      // amount is a cell of its own column, read like any other amount.
      const amount = cell.closest('.ledger-amount');
      const stackedCell = amount !== null && getComputedStyle(amount).display !== 'contents';
      if (cell.classList.contains('ledger-fiat') && amount && stackedCell) {
        const sat = amount.querySelector('.ledger-value:not(.ledger-fiat)');
        const satLines = sat ? textLines(sat) : [];
        if (!sat || satLines.length === 0 || !(lines[0] - satLines[satLines.length - 1] > half)) {
          out.push(`${name} does not stand under its sat amount`);
        } else {
          range.selectNodeContents(sat);
          const satRight = Math.max(...[...range.getClientRects()].map((r) => r.right));
          range.selectNodeContents(cell);
          const fiatRight = Math.max(...[...range.getClientRects()].map((r) => r.right));
          const size = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
          if (Math.abs(satRight - fiatRight) > 0.5) out.push(`${name} ends ${(satRight - fiatRight).toFixed(1)} px off its sat amount's right edge`);
          else if (!(size(cell) < size(sat)) && !sat.classList.contains('ledger-sub')) out.push(`${name} is ${size(cell)} px, not smaller than its sat amount`);
          else stacked++;
        }
        continue;
      }
      // On its label's first line: the nearest label before its cell in the row.
      let label = (amount ?? cell).previousElementSibling;
      while (label && !label.classList.contains('ledger-label')) label = label.previousElementSibling;
      const labelTop = label ? textLines(label)[0] : undefined;
      if (labelTop === undefined || Math.abs(labelTop - lines[0]) > half) out.push(`${name} does not stand on its label's first line`);
    }
    if (root.scrollWidth > root.clientWidth + 0.5) out.push(`the ledger is ${root.scrollWidth - root.clientWidth} px wider than the column`);
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    if (overflow > 0) out.push(`the page scrolls ${overflow} px sideways`);
    return { violations: out, wrapped, stacked };
  });
}
