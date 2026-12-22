import { describeTxFailure, InscribeInputError, type PackageAcceptResult } from 'ordpool-sdk';

/** What the node says about a payment it already has, or whose coin is spent, possibly by that same payment. */
const PAYMENT_MAY_BE_OUT: readonly string[] = ['already-sent', 'inputs-missing-or-spent'];

/**
 * Whether a mint that failed after signing certainly sent nothing, so another
 * click cannot pay twice. Anything not listed here counts as "may be out".
 *
 * A refused check is only certain when the refusal is about something else
 * than the payment's coin: a watch-only reader can send the signed payment
 * from their own wallet, and once it is mined the node refuses it here as
 * known or as spending a missing coin.
 */
export function nothingWasSent(err: unknown): boolean {
  if (!(err instanceof InscribeInputError)) return false;
  switch (err.code) {
    // The check did not answer, or every node answered and refused the payment.
    case 'package-check-unavailable':
    case 'package-not-accepted':
      return true;
    case 'package-rejected': {
      const [payment] = (err.details['checks'] ?? []) as readonly PackageAcceptResult[];
      return !PAYMENT_MAY_BE_OUT.includes(describeTxFailure(payment?.['reject-reason'] ?? '').code);
    }
    default:
      return false;
  }
}
