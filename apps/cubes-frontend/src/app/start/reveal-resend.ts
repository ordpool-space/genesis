import { Component, input, output } from '@angular/core';

import { ShortIdPipe } from '../layout/short-id.pipe';
import type { RevealToSend } from '../services/signed-reveals.service';

/**
 * The commit is out and paid for, the reveal is not, and only this signed
 * reveal creates the cube that commit paid for. Minting again builds a fresh
 * commit and abandons this one, so the resend is the only action that does not
 * cost a second commit.
 */
@Component({
  selector: 'app-reveal-resend',
  imports: [ShortIdPipe],
  template: `
    <div class="alert alert-warning form-notice" role="alert" data-testid="mint-reveal-resend">
      @if (state() === 'sent') {
        <p data-testid="mint-reveal-resend-sent">
          ✅ The inscription transaction is on its way. It shows up under
          <strong>My cubes</strong> once a miner picks it up.
        </p>
      } @else {
        <p>
          Your payment
          <a [href]="'https://ordpool.space/tx/' + reveal().commitTxId" target="_blank" rel="noopener"
             data-testid="mint-reveal-resend-commit" [title]="reveal().commitTxId">{{ reveal().commitTxId | shortId }}</a>
          went out, the inscription transaction did not. Send it
          again: it is already signed, so this costs nothing more.
        </p>
        <p>
          <button type="button" class="btn btn-sm btn-primary"
                  data-testid="mint-reveal-resend-btn"
                  [disabled]="state() === 'sending'"
                  (click)="resend.emit()">
            {{ state() === 'sending' ? 'Sending…' : 'Send the inscription again' }}
          </button>
        </p>
        @if (failed()) {
          <p data-testid="mint-reveal-resend-error">
            {{ kept() ? 'The Bitcoin node did not take it. This browser keeps it, so you can try again later.' : 'The Bitcoin node did not take it. Keep this page open and try again.' }}
          </p>
        }
      }
    </div>
  `,
})
export class RevealResend {
  readonly reveal = input.required<RevealToSend>();
  readonly state = input.required<'idle' | 'sending' | 'sent' | 'failed'>();
  readonly failed = input.required<boolean>();
  /** The reveal is stored in this browser, so closing the page does not lose it. */
  readonly kept = input.required<boolean>();
  readonly resend = output<void>();
}
