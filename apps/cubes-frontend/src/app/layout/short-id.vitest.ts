import { describe, expect, it } from 'vitest';

import { ShortIdPipe } from './short-id.pipe';

describe('ShortIdPipe', () => {
  const pipe = new ShortIdPipe();

  it('shortens a txid in the middle, eight characters each side', () => {
    expect(pipe.transform(`${'ab'.repeat(16)}${'cd'.repeat(16)}`)).toBe('abababab…cdcdcdcd');
  });

  it('leaves a short value whole and renders nothing for a missing one', () => {
    expect(pipe.transform('abc123')).toBe('abc123');
    expect(pipe.transform(null)).toBe('');
    expect(pipe.transform(undefined)).toBe('');
  });
});
