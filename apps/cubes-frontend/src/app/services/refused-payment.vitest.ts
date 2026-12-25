/**
 * @test-kind unit
 * Real:   the SDK's broadcast of a signed pair and its `inscribeSentNothing`, the two the page
 *         decides on whether Mint takes another click; commit and reveal are real transactions
 * Faked:  the node (the transport's own calls), with an in-memory history
 * Proves: after a refused payment that a wallet outside the browser was given, the page never says
 *         that nothing was sent, whatever the reason; after one only this page had, it says so
 *         except where the node has the payment or its coin is gone and the node does not say why
 */
import { hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';
import {
  broadcastCommitAndReveal, type InscribeBroadcastTransport, InscribeInputError, InscribeRevealPendingError, inscribeSentNothing, KnownOrdinalWalletType,
} from 'ordpool-sdk';
import { describe, expect, it } from 'vitest';

function spend(txid: string): { txid: string; hex: string } {
  const tx = new Transaction({ allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });
  tx.addOutput({ script: hex.decode(`0014${'11'.repeat(20)}`), amount: 1_000n });
  tx.addInput({ txid, index: 0, witnessUtxo: { script: hex.decode(`5120${'22'.repeat(32)}`), amount: 2_000n }, finalScriptWitness: [new Uint8Array(64).fill(1)] });
  return { txid: tx.id, hex: hex.encode(tx.extract()) };
}
const commit = spend('1'.repeat(64));
const reveal = spend(commit.txid);

/** What the broadcast fails with when the node refuses the payment with `reason`, the reveal with `ofReveal`, and answers no lookup. */
async function failureOf(reason: string | null | undefined, walletType: KnownOrdinalWalletType, ofReveal: string | null = 'missing-inputs'): Promise<unknown> {
  let list: unknown = null;
  const transport: InscribeBroadcastTransport = {
    // Without its payment the reveal is refused too; asked about alone it passes.
    testPackage: async (hexes) => (hexes.length === 2
      ? [{ allowed: false, 'reject-reason': reason }, { allowed: false, 'reject-reason': ofReveal }] : [{ allowed: true }]) as never,
    txStatus: async () => { throw new Error('upstream down'); },
    submitPackage: async () => { throw new Error('unexpected submitPackage'); },
    sendTransaction: async () => { throw new Error('refused'); },
    history: { storage: { load: () => list, save: (v) => { list = v; }, exclusive: (work) => work() }, earlier: null },
  };
  return broadcastCommitAndReveal(transport, {
    commitTxId: commit.txid, commitHex: commit.hex, revealTxId: reveal.txid, revealHex: reveal.hex, commitAddress: 'bcrt1pcommit',
    ephemeral: { privKey: new Uint8Array(32), pubkeyXonly: new Uint8Array(32) },
    inscriptionCount: 1, recipients: ['bcrt1pord'], payer: 'bcrt1qpay', walletType,
  }).then(() => { throw new Error('the pair was sent'); }, (err: unknown) => err);
}

/** Bitcoin Core's own words (src/validation.cpp, src/policy, v30.2), and the failure each leads to. */
const REASONS: readonly [string | null | undefined, 'reveal-pending' | 'commit-outcome-unknown' | 'package-rejected'][] = [
  ['txn-already-in-mempool', 'reveal-pending'],
  ['txn-already-known', 'reveal-pending'],
  ['txn-same-nonwitness-data-in-mempool', 'reveal-pending'],
  ['bad-txns-inputs-missingorspent', 'commit-outcome-unknown'],
  ['missing-inputs', 'commit-outcome-unknown'],
  ['txn-mempool-conflict', 'package-rejected'],
  ['bip125-replacement-disallowed', 'package-rejected'],
  ['insufficient fee', 'package-rejected'],
  ['a reason nobody has listed', 'package-rejected'],
  ['min relay fee not met', 'package-rejected'],
  ['mempool min fee not met', 'package-rejected'],
  ['max-fee-exceeded', 'package-rejected'],
  ['dust', 'package-rejected'],
  ['bad-txns-nonstandard-inputs', 'package-rejected'],
  ['mandatory-script-verify-flag-failed (Invalid Schnorr signature)', 'package-rejected'],
  ['too-long-mempool-chain', 'package-rejected'],
];

describe('a payment the node refused', () => {
  for (const [reason, code] of REASONS) {
    it(`${reason === '' ? 'an empty reason' : String(reason)}: ${code}`, async () => {
      const own = await failureOf(reason, KnownOrdinalWalletType.unisat);
      expect(own).toBeInstanceOf(code === 'reveal-pending' ? InscribeRevealPendingError : InscribeInputError);
      expect((own as InscribeInputError).code).toBe(code);
      expect(inscribeSentNothing(own, false)).toBe(code === 'package-rejected');
      expect(inscribeSentNothing(await failureOf(reason, KnownOrdinalWalletType.xpub), true)).toBe(false);
    });
  }

  // Then what it says about the reveal counts: a missing coin there can mean that the payment is out.
  describe.each([['an empty reason', ''], ['null', null], ['undefined', undefined]] as const)('without a reason (%s)', (_, silent) => {
    it.each([
      ['no reason either', null, 'package-rejected'],
      ['another reason', 'dust', 'package-rejected'],
      ['a missing coin', 'missing-inputs', 'commit-outcome-unknown'],
    ] as const)('and the reveal with %s', async (__, ofReveal, code) => {
      const own = await failureOf(silent, KnownOrdinalWalletType.unisat, ofReveal);
      expect((own as InscribeInputError).code).toBe(code);
      expect(inscribeSentNothing(own, false)).toBe(code === 'package-rejected');
      expect(inscribeSentNothing(await failureOf(silent, KnownOrdinalWalletType.xpub, ofReveal), true)).toBe(false);
    });
  });
});
