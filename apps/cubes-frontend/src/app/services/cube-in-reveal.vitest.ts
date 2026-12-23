/**
 * @test-kind unit
 * Real:   cubesInReveals with ordpool-parser, on reveals from the chain (testing/real-cubes.fixture.ts)
 * Faked:  nothing; a reveal that is no cube of ours is built here around a real envelope
 * Proves: the cube read from a signed reveal is byte for byte what the node serves later, for every
 *         renderer version; anything that is not exactly such a cube gives no preview
 */
import { hex, utf8 } from '@scure/base';
import { Script, Transaction } from '@scure/btc-signer';
import { describe, expect, it } from 'vitest';

import { cubesInReveals } from './cube-in-reveal';
import { REAL_CUBES } from './testing/real-cubes.fixture';

const cubeIn = async (revealHex: string) => (await cubesInReveals([revealHex])).get(revealHex);
const V3 = REAL_CUBES[2];

/** A signed reveal that inscribes `body`. */
function revealOf(body: string, { type = 'text/html;charset=utf-8', encoding = '', twice = false } = {}): string {
  const push = (bytes: Uint8Array) => Array.from({ length: Math.ceil(bytes.length / 520) }, (_, i) => bytes.slice(i * 520, (i + 1) * 520));
  const envelope = ['OP_0', 'IF', utf8.decode('ord'), Uint8Array.of(1), utf8.decode(type),
    ...(encoding ? [Uint8Array.of(9), utf8.decode(encoding)] : []), 'OP_0', ...push(utf8.decode(body)), 'ENDIF'] as never[];
  const leaf = Script.encode([new Uint8Array(32).fill(2), 'CHECKSIG' as never, ...envelope, ...(twice ? envelope : [])]);
  const tx = new Transaction({ allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });
  tx.addOutput({ script: hex.decode(`5120${'11'.repeat(32)}`), amount: 546n });
  tx.addInput({ txid: '1'.repeat(64), index: 0, witnessUtxo: { script: hex.decode(`5120${'22'.repeat(32)}`), amount: 2_000n },
    finalScriptWitness: [new Uint8Array(64).fill(1), leaf, new Uint8Array(33).fill(0xc0)] });
  return hex.encode(tx.extract());
}

describe('the cube inside a signed reveal', () => {
  for (const { version, txid, revealHex, content } of REAL_CUBES) {
    it(`${version}, ${txid.slice(0, 8)}: what the node serves as its content`, async () => {
      expect(await cubeIn(revealHex)).toBe(content);
    });
  }

  it('a reveal built here around the same cube is read too, so the refusals below are about the content', async () => {
    expect(await cubeIn(revealOf(V3.content))).toBe(V3.content);
  });

  const SCRIPT = '<script>parent.document.title=localStorage.length</script>';
  for (const [what, revealHex] of [
    ['a page of somebody else', () => revealOf(`<html><body>${SCRIPT}</body></html>`)],
    ['a cube with a script after it', () => revealOf(V3.content + SCRIPT)],
    ['a cube whose data ends its own script', () => revealOf(V3.content.replace("t='", "t='</script><img src=x onerror=alert(1)><script>"))],
    ['a cube whose data holds more than ids, numbers and colours', () => revealOf(V3.content.replace("t='", "t='\\u0041|"))],
    ['a cube drawn by an unknown renderer', () => revealOf(V3.content.replace(/content\/[0-9a-f]{8}/, 'content/00000000'))],
    ['an SVG', () => revealOf(V3.content, { type: 'image/svg+xml' })],
    ['compressed content', () => revealOf(V3.content, { encoding: 'br' })],
    ['two inscriptions', () => revealOf(V3.content, { twice: true })],
    ['more than a cube can be', () => `${V3.revealHex}${'00'.repeat(20_000)}`],
    ['a transaction cut short', () => V3.revealHex.slice(0, 300)],
    ['no transaction', () => 'beef'],
    ['no hex', () => 'zz'],
  ] as const) {
    it(`${what}: no preview`, async () => {
      expect(await cubeIn(revealHex())).toBeNull();
    });
  }
});
