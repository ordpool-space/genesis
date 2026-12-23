import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const src = __dirname;
const parts = resolve(src, '../node_modules/bootstrap/scss');
const sheet = readFileSync(join(src, '_include-bootstrap.scss'), 'utf8');
const imported = new Set([...sheet.matchAll(/^@import "bootstrap\/scss\/([\w-]+)"/gm)].map((m) => m[1]));

/** ng-bootstrap directives that draw with one of Bootstrap's parts, next to the classes a template names itself. */
const DIRECTIVES: Record<string, RegExp> = {
  popover: /\bngbPopover\b/, tooltip: /\bngbTooltip\b/, dropdown: /\bngbDropdown\b/, toasts: /\bngb-toast\b/,
  carousel: /\bngb-carousel\b/, progress: /\bngb-progressbar\b/, pagination: /\bngb-pagination\b/, accordion: /\bngbAccordion\b/,
  nav: /\bngbNav\b/, offcanvas: /\bNgbOffcanvas\b/, modal: /\bNgbModal\b/,
};

/** The classes a part's own rules start with. */
const classesOf = (part: string) => [...readFileSync(join(parts, `_${part}.scss`), 'utf8').matchAll(/^\.([a-z][\w-]*)/gm)].map((m) => m[1]);

const app = readdirSync(join(src, 'app'), { recursive: true, encoding: 'utf8' })
  .filter((f) => /\.(html|ts)$/.test(f) && !/\.(vitest|spec)\.ts$/.test(f))
  .map((f) => ({ f, text: readFileSync(join(src, 'app', f), 'utf8') }));

describe("Bootstrap's parts are imported one by one", () => {
  it('finds the parts the app draws with, so the check below has something to look at', () => {
    const drawn = Object.keys(DIRECTIVES).filter((part) => app.some(({ text }) => DIRECTIVES[part].test(text)));
    expect(drawn.sort()).toEqual(['modal', 'pagination', 'popover']);
    expect(imported.size).toBeGreaterThan(20);
  });

  it('no template uses a part whose styles are missing, which would leave it without a box or under the page', () => {
    const all = readdirSync(parts).filter((f) => /^_[\w-]+\.scss$/.test(f)).map((f) => f.slice(1, -'.scss'.length));
    // `.btn .badge` sits in the badge part, and `btn` is still drawn by the buttons part.
    const drawn = new Set(all.filter((part) => imported.has(part)).flatMap(classesOf));
    const missing: string[] = [];
    for (const part of all.filter((p) => !imported.has(p))) {
      const own = new Set(classesOf(part).filter((c) => !drawn.has(c)));
      for (const { f, text } of app) {
        const named = [...text.matchAll(/\bclass="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)).filter((c) => own.has(c));
        if (named.length > 0 || DIRECTIVES[part]?.test(text)) missing.push(`${part}: ${f} ${named.join(' ')}`.trim());
      }
    }
    expect(missing).toEqual([]);
  });
});
