/**
 * @test-kind unit (source scan)
 * Real:   every template and component source under src/app
 * Faked:  nothing
 * Proves: each place that puts a sat amount or a sentence of the SDK on a page is listed here
 *         with what shows its dollar value, or why there is none (HQ FAMILY_UX.md, "Money is").
 *         A new place is red until it is listed. The rendered checkout is read as a whole in
 *         start/funding-notice-rendered.vitest.ts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const app = dirname(fileURLToPath(import.meta.url));

/** The code without its comments, which name the same functions. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?<![:'"`])\/\/.*$/gm, '');

const sources = readdirSync(app, { recursive: true, encoding: 'utf8' })
  .filter((f) => /\.(ts|html)$/.test(f) && !/\.(vitest|spec)\.ts$/.test(f))
  .map((f) => ({ file: f.split('/').pop() ?? f, text: code(readFileSync(join(app, f), 'utf8')) }));

const places = (pattern: RegExp): string[] =>
  sources.flatMap(({ file, text }) => [...text.matchAll(pattern)].map((m) => `${file}: ${m[0]}`)).sort();

const AMOUNT = /\b(?:formatSatAmount|formatInSats|satAmountParts|sentenceInSats|formatSats|formatSatsWithUsd|formatSatsWithFiat|satsWithFiat)\([^()]*(?:\([^()]*\))?[^()]*\)/g;

it('every amount a template writes has a cell with its value', () => {
  const args = (name: 'sat' | 'fiat') => places(new RegExp(`\\{\\{\\s*${name}\\(.*?\\)\\s*\\}\\}`, 'g')).map((p) => p.replace(`${name}(`, '('));
  expect(args('sat').length).toBeGreaterThan(0);
  expect(args('fiat')).toEqual(args('sat'));
});

it('an amount is formatted only where its value is known to stand beside it', () => {
  expect(places(AMOUNT)).toEqual([
    // What comes back and its network fee, value included.
    'amount-back.ts: formatSatsWithUsd(sats, this.btcUsd())',
    // `sat()`, whose every use the test above pairs with `fiat()`.
    'start.component.ts: formatSatAmount(n)',
    // "You pay", its value in `totalSpendFiatText` right behind it.
    'start.component.ts: formatSatAmount(sats)',
    // The price before the checkout and on the Mint button, value included.
    'start.component.ts: formatSatsWithUsd(price.sats, this.btcUsd())',
    'start.component.ts: formatSatsWithUsd(sats, this.btcUsd())',
  ]);
});

it('a sentence of the SDK that can name an amount is written with its value', () => {
  expect(places(/[\w.?]*\b(?:userMessage|unavailableReason)\b(?!\s*[:=]\s*input)/g)).toEqual([
    // Why an amount did not go back: a node's refusal in the SDK's fixed words, no amount in them.
    'amount-back.ts: .userMessage',
    'amount-back.ts: err.userMessage',
    // Handed `mintUserMessage`, which is written with the value.
    'mint-error.ts: userMessage',
    // Why a transaction was not sent again: these sentences name no amount.
    'mint-history.service.ts: failure?.userMessage',
    'start.component.html: userMessage',
    // What a coin carries, counted: these sentences name no amount.
    'start.component.ts: refusal.userMessage',
    'start.component.ts: refusal.userMessage',
    // `mintUserMessage` itself: only whether there is a sentence.
    'start.component.ts: userMessage',
    'start.component.ts: userMessage',
  ]);
});

it('no template writes the unit itself, so no amount bypasses the formatters', () => {
  expect(places(/\}\}\s*(?:sats?|BTC)\b/g)).toEqual([]);
});
