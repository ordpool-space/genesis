import { Transaction } from '@scure/btc-signer';
import { base64 } from '@scure/base';
import { decodePastedPsbt } from 'ordpool-sdk';

/** "psbt" and 0xff: how every binary PSBT file starts (BIP-174). */
const PSBT_MAGIC = [0x70, 0x73, 0x62, 0x74, 0xff];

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
 * What keeps the text in the signed-PSBT field from being a signed PSBT;
 * `null` for a signed one and for an empty field. One signature is enough:
 * the payment is exported without any, so a signature on it is the reader's.
 */
export function signedPsbtProblem(text: string): 'not-a-psbt' | 'unsigned' | null {
  if (!text.trim()) return null;
  const psbt = psbtOf(text);
  if (!psbt) return 'not-a-psbt';
  for (let i = 0; i < psbt.inputsLength; i++) {
    const input = psbt.getInput(i);
    if (input.partialSig?.length || input.tapKeySig || input.tapScriptSig?.length
      || input.finalScriptWitness?.length || input.finalScriptSig?.length) return null;
  }
  return 'unsigned';
}

function psbtOf(text: string): Transaction | null {
  try {
    return Transaction.fromPSBT(decodePastedPsbt(withoutWhitespace(text)), { allowUnknownInputs: true, allowUnknownOutputs: true });
  } catch {
    // Not readable as a PSBT is the answer here; the caller words it.
    return null;
  }
}
