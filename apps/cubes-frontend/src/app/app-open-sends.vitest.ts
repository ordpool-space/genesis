/**
 * @test-kind unit (source scan)
 * Real:   the template of the app's frame
 * Faked:  nothing
 * Proves: the list of open sends stands above the outlet, so every page has it. What it shows is
 *         rendered in start/funding-notice-rendered.vitest.ts, and an e2e spec opens another page
 *         (watchonly-cube-mint-roundtrip).
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('the frame of the app has the list once, before the page', () => {
  const frame = readFileSync('src/app/app.component.html', 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  expect(frame.match(/<(app-open-sends|router-outlet)\b/g)).toEqual(['<app-open-sends', '<router-outlet']);
});
