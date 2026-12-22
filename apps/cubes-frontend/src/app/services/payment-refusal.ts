import { describeTxFailure, type TxFailureCode } from 'ordpool-sdk';

/** Refusals about the transaction itself. The node does not have it, and no other transaction spends its coin. */
const NOT_ABOUT_THE_COIN: readonly TxFailureCode[] = [
  'fee-below-relay-minimum', 'fee-above-node-maximum', 'not-standard', 'unconfirmed-chain-too-long',
];

/**
 * Whether a payment the node refused may be on the network all the same. A
 * reader who signs in their own wallet can send it from there, and the node
 * then refuses it here as known, as signed differently, or as spending a coin
 * that is gone. Only a refusal that certainly has nothing to do with the coin
 * says no; a reason nobody has listed, and no reason at all, count as yes.
 */
export function refusedPaymentMayBeOut(reason: string | null | undefined): boolean {
  return !NOT_ABOUT_THE_COIN.includes(describeTxFailure(reason ?? '').code);
}
