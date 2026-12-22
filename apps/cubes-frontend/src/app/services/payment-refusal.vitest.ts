/**
 * @test-kind unit
 * Real:   refusedPaymentMayBeOut with the SDK's reading of a node's reasons
 * Faked:  nothing
 * Proves: a refused payment counts as possibly on the network for every reason but the listed ones
 *         about the transaction itself; an unknown reason and none count as possibly out
 */
import { describe, expect, it } from 'vitest';

import { refusedPaymentMayBeOut } from './payment-refusal';

/** Bitcoin Core's own words (src/validation.cpp, src/policy, v30.2) and whether the payment may be out. */
const REASONS: readonly [string | null | undefined, boolean][] = [
  ['txn-already-in-mempool', true],
  ['txn-already-known', true],
  ['txn-same-nonwitness-data-in-mempool', true],
  ['bad-txns-inputs-missingorspent', true],
  ['missing-inputs', true],
  ['txn-mempool-conflict', true],
  ['bip125-replacement-disallowed', true],
  ['insufficient fee', true],
  ['a reason nobody has listed', true],
  ['', true],
  [null, true],
  [undefined, true],
  ['min relay fee not met', false],
  ['mempool min fee not met', false],
  ['max-fee-exceeded', false],
  ['dust', false],
  ['bad-txns-nonstandard-inputs', false],
  ['mandatory-script-verify-flag-failed (Invalid Schnorr signature)', false],
  ['too-long-mempool-chain', false],
];

describe('a payment the node refused', () => {
  for (const [reason, mayBeOut] of REASONS) {
    it(`${reason === '' ? 'an empty reason' : String(reason)}: ${mayBeOut ? 'may be out' : 'is certainly not out'}`, () => {
      expect(refusedPaymentMayBeOut(reason)).toBe(mayBeOut);
    });
  }
});
