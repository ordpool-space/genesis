import { Component, computed, input, output } from '@angular/core';
import { AssetLine } from './asset-line';
import type { CoinCardView, UtxoScanBucket } from 'ordpool-sdk';

/**
 * One card of the coin list (HQ FORM-CONCEPT.md, "The coin list"). Every
 * string on it is the SDK's `coinCardView`, rendered verbatim, the scan
 * button's label too; this component owns the layout and the radio only. A coin is unpickable
 * only when it cannot pay for the mint (`disabledReason`); a coin of unchecked
 * or unnamed content stays pickable, a deliberate pick being the way out of
 * the expert-required stop. What the coin carries is its one signal, in the
 * attention colour, and only when it carries assets.
 */
@Component({
  selector: 'app-coin-card',
  imports: [AssetLine],
  template: `
    <label class="coin-card"
           [class.coin-card-off]="view().disabledReason !== null"
           [attr.data-testid]="'mint-expert-row-' + index()"
           [attr.data-outpoint]="view().outpoint">
      <input type="radio" class="form-check-input" name="fundingCoin"
             [attr.data-testid]="'mint-expert-pick-' + index()"
             [attr.aria-label]="view().amountLabel"
             [checked]="view().picked"
             [disabled]="view().disabledReason !== null"
             (change)="pick.emit()" />
      <span class="coin-card-body">
        <span class="coin-card-head">
          <span data-role="amount" [attr.data-testid]="'mint-row-value-' + index()">{{ amount().amount }}@if (amount().value; as value) {<wbr>{{ value }}}</span>
          @if (view().badge; as badge) {
            <span class="form-small form-muted" data-role="badge" [attr.data-testid]="'mint-row-badge-' + index()">{{ badge }}</span>
          }
        </span>
        @if (view().feeLine; as fee) {
          <span class="coin-card-meta" data-role="fee" [attr.data-testid]="'mint-row-fee-' + index()">{{ fee }}</span>
        }
        <span class="coin-card-meta" data-role="outpoint" [attr.data-testid]="'mint-row-outpoint-' + index()" [title]="view().outpointTitle"><span class="form-id">{{ view().outpointLine }}</span></span>
        <span class="coin-card-meta" [attr.data-testid]="'mint-expert-assets-' + index()">
          @for (line of view().contentLines; track line.text) {
            <span data-role="content" [class.coin-card-asset]="bucket() === 'assets'">
              <app-asset-line [line]="line" />
            </span>
          }
        </span>
        @if (view().disabledReason; as reason) {
          <span class="coin-card-meta" data-role="disabled-reason" [attr.data-testid]="'mint-row-unavailable-' + index()">{{ reason }}</span>
        }
        <!-- Each status note on its own line, never joined by a glyph. -->
        @for (note of view().statusNotes; track note) {
          <span class="coin-card-meta" data-role="note">{{ note }}</span>
        }
        @if (view().scanAction; as action) {
          <!-- The one action a card has besides its radio: ask the scan
               (again) what this coin carries. -->
          <span class="coin-card-meta">
            <button type="button" class="form-link" data-role="scan" [attr.data-testid]="'mint-row-scan-' + index()"
                    (click)="scan.emit(); $event.preventDefault()">{{ action.label }}</button>
          </span>
        }
      </span>
    </label>
  `,
})
export class CoinCard {
  readonly view = input.required<CoinCardView>();
  /** The card's place in the list, for its test ids. */
  readonly index = input.required<number>();
  /** The coin's scan bucket: the content line takes the attention colour only for assets. */
  readonly bucket = input.required<UtxoScanBucket>();
  /**
   * The SDK's amount, split before the bracket with its value: the two stand on
   * one line where they fit, and a narrow card breaks there and nowhere else.
   */
  protected readonly amount = computed(() => {
    const label = this.view().amountLabel;
    const bracket = label.indexOf('(');
    return bracket < 0 ? { amount: label, value: null } : { amount: label.slice(0, bracket), value: label.slice(bracket) };
  });
  readonly pick = output<void>();
  readonly scan = output<void>();
}
