import { Component, input, signal } from '@angular/core';
import type { CoinCardContentLine } from 'ordpool-sdk';
import { AssetLineText } from './asset-line-text';

/**
 * One line of what a coin carries, on its card or in a notice, as the SDK
 * hands it over: linked where it has an `href`. A line that counts instead of
 * naming ("12 inscriptions", `collapsed`) is a button that opens the SDK's
 * full list (`items`) under it, so nobody decides about assets they cannot
 * look up. The list is built only once it is open: it can hold a thousand
 * lines. Buttons and spans only, because a coin card is a `<label>`; the click
 * is kept from it, so opening the list never picks the coin.
 */
@Component({
  selector: 'app-asset-line',
  imports: [AssetLineText],
  template: `
    @if (line().items; as items) {
      <button type="button" class="form-link" data-role="asset-count"
              [attr.data-testid]="testId()" [attr.title]="line().title" [attr.aria-expanded]="open()"
              (click)="open.set(!open()); $event.preventDefault()"><app-asset-line-text [line]="line()" /></button>
      @if (!complete()) {
        <span class="d-block" data-role="asset-items-incomplete">This coin carries more rare sats than listed here.</span>
      }
      @if (open()) {
        <span class="asset-items" role="list" data-role="asset-items">
          @for (item of items; track $index) {
            <span class="d-block" role="listitem">
              @if (item.href; as href) {
                <a [href]="href" target="_blank" rel="noopener" [attr.title]="item.title"><app-asset-line-text [line]="item" /></a>
              } @else {
                <span [attr.title]="item.title"><app-asset-line-text [line]="item" /></span>
              }
            </span>
          }
        </span>
      }
    } @else if (line().href; as href) {
      <a [href]="href" target="_blank" rel="noopener" [attr.data-testid]="testId()" [attr.title]="line().title"><app-asset-line-text [line]="line()" /></a>
    } @else {
      <span [attr.data-testid]="testId()" [attr.title]="line().title"><app-asset-line-text [line]="line()" /></span>
    }
  `,
})
export class AssetLine {
  readonly line = input.required<CoinCardContentLine>();
  /** The test id of the line's link, text or button; none by default. */
  readonly testId = input<string | null>(null);
  /**
   * False when the coin carries more than `items` lists: the line says so,
   * also while the list is closed. Only rare sats are ever listed in part (`SentenceCount.complete`).
   */
  readonly complete = input(true);

  protected readonly open = signal(false);
}
