/**
 * @test-kind unit
 * Real:   every source file the app ships (src/, specs excluded), read from disk
 * Faked:  nothing
 * Proves: no shipped file names `ownAddresses`. The SDK's inscribe orchestrator
 *         fills it from the wallet connection (`wallet.ordinalsAddress`), and each
 *         address in it turns a confirmation into information, so the page never
 *         sets it: not from a form, a URL, storage or a constant.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const isSpec = (f: string) => /\.(vitest|spec|test)\.ts$/.test(f);

function shippedSources(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.(ts|html)$/.test(f) && !isSpec(f))
    .map((f) => join(SRC, f));
}

describe('ownAddresses comes from the wallet connection only', () => {
  it('reads a real set of app sources, the start page among them', () => {
    const files = shippedSources();
    expect(files.some((f) => f.endsWith(join('app', 'start', 'start.component.ts')))).toBe(true);
    expect(files.some((f) => f.endsWith(join('app', 'start', 'start.component.html')))).toBe(true);
  });

  it('no shipped file sets or names ownAddresses', () => {
    const hits = shippedSources().filter((f) => readFileSync(f, 'utf8').includes('ownAddresses'));
    expect(hits).toEqual([]);
  });
});
