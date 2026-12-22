import { Transaction } from '@scure/btc-signer';
import { base64, hex } from '@scure/base';
import { decodePastedPsbt } from 'ordpool-sdk';

/** "psbt" and 0xff: how every binary PSBT file starts (BIP-174). */
const PSBT_MAGIC = [0x70, 0x73, 0x62, 0x74, 0xff];

/** Far above what a signed payment takes; a larger file is not one and is not read into memory. */
export const MAX_PSBT_FILE_BYTES = 4_000_000;

/** PSBT text without the line breaks a file or a mail puts into it, which `decodePastedPsbt` does not read. */
export const withoutWhitespace = (text: string): string => text.replace(/\s+/g, '');

/**
 * The text a PSBT file stands for in the signed-PSBT field. Wallets save the
 * signed PSBT as binary or as base64 or hex text. `null` when the file holds
 * none of these, a cut-off one included.
 */
export function psbtFileText(bytes: Uint8Array): string | null {
  const binary = PSBT_MAGIC.every((byte, i) => bytes[i] === byte);
  const text = binary ? base64.encode(bytes) : withoutWhitespace(new TextDecoder().decode(bytes));
  return psbtOf(text) ? text : null;
}

/**
 * What keeps the text in the signed-PSBT field from being the signed version
 * of `exported` (base64); `null` when it is, and for an empty field. The
 * unsigned transactions have to be the same byte for byte: version, inputs with
 * their sequences, outputs, locktime, each in the same order. One signature is enough:
 * the payment is exported without any, so a signature on it is the reader's.
 */
export function signedPsbtProblem(text: string, exported: string): SignedPsbtProblem | null {
  if (!text.trim()) return null;
  const psbt = psbtOf(text);
  if (!psbt) return 'not-a-psbt';
  if (hex.encode(psbt.unsignedTx) !== hex.encode(Transaction.fromPSBT(base64.decode(exported)).unsignedTx)) return 'different-transaction';
  for (let i = 0; i < psbt.inputsLength; i++) {
    const input = psbt.getInput(i);
    if (input.partialSig?.length || input.tapKeySig || input.tapScriptSig?.length
      || input.finalScriptWitness?.length || input.finalScriptSig?.length) return null;
  }
  return 'unsigned';
}

export type SignedPsbtProblem = 'not-a-psbt' | 'different-transaction' | 'unsigned';

function psbtOf(text: string): Transaction | null {
  try {
    return Transaction.fromPSBT(decodePastedPsbt(withoutWhitespace(text)), { allowUnknownInputs: true, allowUnknownOutputs: true });
  } catch {
    // Not readable as a PSBT is the answer here; the caller words it.
    return null;
  }
}
