import { describe, expect, it } from 'vitest';
import { p2wpkh, Transaction } from '@scure/btc-signer';
import { base64, hex } from '@scure/base';
import { getDummyKeypair, Network, readSignedPsbt, toScureNetwork } from 'ordpool-sdk';

/** What the page shows below the field for this text. */
const signedPsbtProblem = (returned: string, exported: string) => readSignedPsbt(returned, exported).problem?.code ?? null;

const { dummyPrivateKey, dummyPublicKey } = getDummyKeypair(toScureNetwork(Network.Regtest));
const script = (byte: string) => hex.decode(`0014${byte.repeat(20)}`);
/** Locks both coins to the dummy key, so that it signs both inputs. */
const OWN = p2wpkh(dummyPublicKey).script;

interface Shape { version: number; lockTime: number; inputs: { txid: string; index: number; sequence: number }[]; outputs: { script: string; amount: bigint }[] }
const EXPORTED: Shape = {
  version: 2,
  lockTime: 21,
  inputs: [{ txid: 'a'.repeat(64), index: 0, sequence: 0xfffffffe }, { txid: 'b'.repeat(64), index: 1, sequence: 0xfffffffe }],
  outputs: [{ script: '11', amount: 5_000n }, { script: '22', amount: 9_000n }],
};

function psbt(shape: Shape, sign: boolean, psbtVersion: 0 | 2 = 0): string {
  const tx = new Transaction({ version: shape.version, lockTime: shape.lockTime });
  for (const i of shape.inputs) tx.addInput({ ...i, witnessUtxo: { script: OWN, amount: 10_000n } });
  for (const o of shape.outputs) tx.addOutput({ script: script(o.script), amount: o.amount });
  if (sign) tx.sign(dummyPrivateKey);
  return base64.encode(tx.toPSBT(psbtVersion));
}

const [firstIn, secondIn] = EXPORTED.inputs;
const [firstOut, secondOut] = EXPORTED.outputs;

describe('the signed PSBT a reader brings back', () => {
  const exported = psbt(EXPORTED, false);

  it('the exported transaction, signed: no problem; unsigned: said so', () => {
    expect(signedPsbtProblem(psbt(EXPORTED, true), exported)).toBeNull();
    expect(signedPsbtProblem(exported, exported)).toBe('signed-psbt-unsigned');
  });

  it('signed, but with a signature for other amounts: not valid, said before anything is sent', () => {
    const signed = Transaction.fromPSBT(base64.decode(psbt(EXPORTED, true)));
    const other = Transaction.fromPSBT(base64.decode(psbt({ ...EXPORTED, outputs: [{ ...firstOut, amount: 4_999n }, secondOut] }, true)));
    const mixed = Transaction.fromPSBT(base64.decode(exported));
    mixed.updateInput(0, { partialSig: other.getInput(0).partialSig }, true);
    mixed.updateInput(1, { partialSig: signed.getInput(1).partialSig }, true);
    expect(signedPsbtProblem(base64.encode(mixed.toPSBT()), exported)).toBe('signed-psbt-invalid');
  });

  // The page exports version 0 (BIP-174); a wallet may hand back version 2 (BIP-370), which spells the transaction out per field.
  it('handed back as PSBT version 2: signed, unsigned and another transaction are told apart just the same', () => {
    expect(signedPsbtProblem(psbt(EXPORTED, true, 2), exported)).toBeNull();
    expect(signedPsbtProblem(psbt(EXPORTED, false, 2), exported)).toBe('signed-psbt-unsigned');
    expect(signedPsbtProblem(psbt({ ...EXPORTED, lockTime: 0 }, true, 2), exported)).toBe('signed-psbt-different');
  });

  it.each<[string, Partial<Shape>]>([
    ['version', { version: 1 }],
    ['locktime', { lockTime: 0 }],
    ['spent coin', { inputs: [{ ...firstIn, txid: 'c'.repeat(64) }, secondIn] }],
    ['output index of the spent coin', { inputs: [{ ...firstIn, index: 3 }, secondIn] }],
    ['sequence', { inputs: [{ ...firstIn, sequence: 0xfffffffd }, secondIn] }],
    ['order of the inputs', { inputs: [secondIn, firstIn] }],
    ['number of inputs', { inputs: [firstIn] }],
    ['recipient', { outputs: [{ ...firstOut, script: '33' }, secondOut] }],
    ['amount', { outputs: [{ ...firstOut, amount: 5_001n }, secondOut] }],
    ['order of the outputs', { outputs: [secondOut, firstOut] }],
    ['number of outputs', { outputs: [firstOut] }],
  ])('signed, but with another %s: a different transaction', (_what, change) => {
    expect(signedPsbtProblem(psbt({ ...EXPORTED, ...change }, true), exported)).toBe('signed-psbt-different');
  });
});
