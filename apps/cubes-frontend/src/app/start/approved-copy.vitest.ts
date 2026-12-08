/**
 * Real:   the start page's template file, as shipped.
 * Proves: the texts the maintainer approved stand word for word: the intro,
 *         the story paragraph, and the sentence under the suggestion. Any edit
 *         to their words turns this red; changing them needs his approval
 *         first, then this spec changes with them.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const template = readFileSync(resolve(__dirname, 'start.component.html'), 'utf8');

/** The words of the element carrying `data-testid`, tags and comments dropped, whitespace collapsed. */
function wordsOf(testId: string): string {
  const start = template.indexOf(`data-testid="${testId}"`);
  if (start < 0) throw new Error(`no element with data-testid="${testId}"`);
  const open = template.indexOf('>', start) + 1;
  const close = template.indexOf('</p>', open);
  return template.slice(open, close)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('the approved texts of the start page', () => {
  it('the intro', () => {
    expect(wordsOf('page-intro')).toBe(
      "The world's smallest onchain gallery, visualized as a 3D cube. Permissionless. Immutable. Forever existing. " +
      'Choose six inscribed images from the Bitcoin blockchain and claim them with your own cube!',
    );
  });

  it('the story', () => {
    expect(wordsOf('page-story')).toBe(
      'An OG ordinals experiment from the early days. Live since block 795579, 23 June 2023 at 13:33 UTC. ' +
      "{{ yearsOnChain }} years on-chain and counting: no server to shut off, no way to take it back. " +
      "Cubes are legacy now. Still minting. You're never too late (until cube 10,000)!",
    );
  });

  it('the sentence under the suggestion', () => {
    expect(wordsOf('suggestion-description')).toBe(
      "We've pieced together a recommendation for you, highlighting the art from the " +
      '{{ suggestion.collectionName }} collection. ' +
      "If it catches your eye, mint it! If not, let's craft a new cube " +
      'from this collection or from another collection.',
    );
  });
});
