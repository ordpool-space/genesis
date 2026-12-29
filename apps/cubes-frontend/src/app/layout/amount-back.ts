import { Component, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  AmountBackError, amountBackToLine, Cat21Service, COST_LINE_LABELS, describeTxFailure, errorMessage, feeRateInputError, formatFeeRateInput, formatSatsWithUsd,
  GET_AMOUNT_BACK, LEDGER_LABELS, parseFeeRateInput,
} from 'ordpool-sdk';
import { catchError, from, of } from 'rxjs';

import { OpenSendsService } from '../services/open-sends.service';
import { rxResourceFixed } from '../shared/utils/rx-resource-fixed';
import { liveBtcUsd } from '../start/live-btc-usd';
import { SentenceCounts } from '../start/sentence-counts';
import { ShortId } from './short-id';

/** While the coin cannot be read, the page asks again after this long. */
export const READ_AGAIN_MS = 30_000;

/**
 * Gets the sats back that an inscription set aside and can never use
 * (ordpool-sdk docs/wallet-history.md, "Getting an amount back"). It needs no
 * wallet: the browser holds the key of exactly this amount. The SDK reads what
 * is on the amount, decides the address and words everything; nothing is sent
 * that the reader does not see here first.
 */
@Component({
  selector: 'app-amount-back',
  imports: [SentenceCounts, ShortId],
  host: { class: 'form-section', 'data-testid': 'amount-back' },
  template: `
    <label class="form-label" [for]="'amount-back-fee-' + sendId()">Fee rate</label>
    <div class="input-group form-field">
      <input [id]="'amount-back-fee-' + sendId()" data-testid="amount-back-fee-rate" type="text" inputmode="decimal" autocomplete="off" class="form-control"
             [value]="feeText()" [disabled]="sending()" (input)="feeText.set($any($event.target).value)"
             [attr.aria-invalid]="feeError() !== null" [attr.aria-describedby]="feeError() ? 'amount-back-fee-error-' + sendId() : null" />
      <span class="input-group-text">sat/vB</span>
    </div>
    @if (feeError(); as message) {
      <p class="form-error" role="alert" [id]="'amount-back-fee-error-' + sendId()" data-testid="amount-back-fee-error">{{ message }}</p>
    }
    @if (preview(); as p) {
      @if (p.blocked !== null) {
        <p role="alert" data-testid="amount-back-blocked">{{ p.blocked }}</p>
      } @else {
        <p data-testid="amount-back-receive">{{ receiveLabel }} <strong>{{ money(p.amountSats) }}</strong></p>
        <p data-testid="amount-back-network-fee">{{ feeLabel }} {{ money(p.feeSats) }}</p>
        @let to = toLine(p.address);
        <p data-testid="amount-back-address">{{ to.label }} <app-short-id [value]="to.full" /></p>
        @if (p.assetConsentRequest; as request) {
          <div class="form-check form-consent" data-testid="amount-back-consent">
            @for (statement of request.statementDetails; track $index) {
              <label class="form-check-label d-block form-statement" [for]="'amount-back-consent-' + sendId()">{{ statement.text }}</label>
              <app-sentence-counts [counts]="statement.counts" />
            }
            <input #box type="checkbox" class="form-check-input" [id]="'amount-back-consent-' + sendId()" data-testid="amount-back-consent-input"
                   [checked]="confirmed()" [disabled]="sending()" (change)="confirmed.set(box.checked)" />
          </div>
        }
      }
    }
    @if (failure(); as message) {
      <p role="alert" data-testid="amount-back-error">{{ message }}</p>
    }
    <p><button type="button" class="btn btn-sm btn-primary" data-testid="amount-back-get" [disabled]="!ready()" [attr.aria-busy]="sending()" (click)="get()">{{ buttonLabel }}</button></p>
  `,
})
export class AmountBack {
  /** The entry of the page's list (`OpenSend.id`) whose amount is offered. */
  readonly sendId = input.required<string>();

  private readonly sends = inject(OpenSendsService).sends;
  private readonly btcUsd = liveBtcUsd();
  // The recommendation fills the field; without one the reader types a rate.
  private readonly fees = toSignal(inject(Cat21Service).recommendedFees$.pipe(catchError(() => of(null))), { initialValue: null });

  protected readonly buttonLabel = GET_AMOUNT_BACK;
  protected readonly receiveLabel = COST_LINE_LABELS.receive;
  protected readonly toLine = amountBackToLine;
  protected readonly feeLabel = LEDGER_LABELS.networkFee;

  /** What the field holds: the first recommendation, then what the reader makes of it. A later one never changes what is on the screen. */
  protected readonly feeText = linkedSignal<number | null, string>({
    source: () => this.fees()?.fastestFee ?? null,
    computation: (rate, before) => (before && (before.source !== null || before.value !== '') ? before.value : rate === null ? '' : formatFeeRateInput(rate)),
  });
  /** The rate to send with, null while the field holds none that can be used. */
  private readonly rate = computed(() => {
    const rate = parseFeeRateInput(this.feeText());
    return rate !== null && feeRateInputError(rate) === null ? rate : null;
  });
  protected readonly feeError = computed(() => (this.feeText() === '' ? null : feeRateInputError(parseFeeRateInput(this.feeText()))));

  private readonly previewed = rxResourceFixed({
    params: () => ({ id: this.sendId(), rate: this.rate() }),
    stream: ({ params: { id, rate } }) => (rate === null ? of(null)
      : from(this.sends.previewAmountBack(id, rate).then((shown) => shown && { ...shown, rate }))),
  });
  /** What the click would do, null while that is not known for the rate in the field. */
  protected readonly preview = computed(() => {
    const shown = this.previewed.value();
    return shown && shown.rate === this.rate() ? shown : null;
  });

  /** The tick counts for exactly the assets it was given for. */
  protected readonly confirmed = linkedSignal({ source: () => this.preview()?.assetConsentRequest?.token ?? null, computation: () => false });
  protected readonly sending = signal(false);
  protected readonly failure = signal<string | null>(null);
  protected readonly ready = computed(() => {
    const p = this.preview();
    return !this.sending() && !this.previewed.isLoading() && p !== null && p.blocked === null && (p.assetConsentRequest === null || this.confirmed());
  });

  constructor() {
    effect((onCleanup) => {
      const shown = this.preview();
      // Only that can change by itself: a fee that is too high waits for another rate, an amount that is too small for nothing.
      if (shown?.blockedBy !== 'unread') return;
      console.error('[cubes] what is on the amount could not be read:', shown.lastError);
      const again = setTimeout(() => this.previewed.reload(), READ_AGAIN_MS);
      onCleanup(() => clearTimeout(again));
    });
  }

  protected money(sats: number): string {
    return formatSatsWithUsd(sats, this.btcUsd());
  }

  protected async get(): Promise<void> {
    const p = this.preview();
    if (!this.ready() || !p || p.blocked !== null) return;
    this.sending.set(true);
    this.failure.set(null);
    try {
      // Then the entry says that the amount is on its way, and this part goes.
      await this.sends.getAmountBack(this.sendId(), p.rate, p.assetConsentRequest ? [{ token: p.assetConsentRequest.token }] : []);
    } catch (err) {
      console.error('[cubes] the amount did not go back:', err);
      this.failure.set(err instanceof AmountBackError ? err.userMessage : describeTxFailure(errorMessage(err)).userMessage);
      this.previewed.reload();
    } finally {
      this.sending.set(false);
    }
  }
}
