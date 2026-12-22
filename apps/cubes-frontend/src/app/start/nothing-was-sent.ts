import { InscribeInputError, type PackageAcceptResult, type PackageSubmitOutcome } from 'ordpool-sdk';

import { refusedPaymentMayBeOut } from '../services/payment-refusal';

/**
 * Whether a mint that failed after signing certainly sent nothing, so another
 * click cannot pay twice. Anything not listed here counts as "may be out".
 */
export function nothingWasSent(err: unknown): boolean {
  if (!(err instanceof InscribeInputError)) return false;
  switch (err.code) {
    // The check did not answer, so the page sent nothing.
    case 'package-check-unavailable':
      return true;
    case 'package-rejected': {
      const [payment] = (err.details['checks'] ?? []) as readonly PackageAcceptResult[];
      // Taken on its own, so the refusal is about the second transaction.
      return payment?.allowed === true || !refusedPaymentMayBeOut(payment?.['reject-reason']);
    }
    // Every node answered and refused the payment.
    case 'package-not-accepted': {
      const outcomes = (err.details['outcomes'] ?? []) as readonly PackageSubmitOutcome[];
      const reasons = outcomes.map((o) => o.kind === 'result'
        ? Object.values(o.result['tx-results']).find((r) => r.txid === err.signedPair?.commit.txid)?.error : null);
      return reasons.length > 0 && !reasons.some(refusedPaymentMayBeOut);
    }
    default:
      return false;
  }
}
