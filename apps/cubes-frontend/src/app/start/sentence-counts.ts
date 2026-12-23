import { Component, computed, inject, input } from '@angular/core';
import { namedAssetLines, type CoinCardContentLine, type SentenceCount } from 'ordpool-sdk';
import { AssetLine } from './asset-line';
import { RuneEtchingService } from './rune-etching.service';

/**
 * The assets behind every count in one SDK sentence ("12 inscriptions"), one
 * button per count, directly under the sentence. Each opens its own list, in
 * the form and with the links of the coin card, so nobody confirms or reads
 * about assets they cannot look up. The counts of two sentences are never
 * merged: they can go to different places. Renders nothing for a sentence that
 * names everything. One inscription named by its shortened id needs no list:
 * its own line is the link, with the full id in the tooltip. Never placed inside a checkbox's `<label>`, where a click
 * into the list would tick the box.
 */
@Component({
  selector: 'app-sentence-counts',
  imports: [AssetLine],
  template: `
    @for (list of lists(); track $index) {
      <div data-role="sentence-count"><app-asset-line [line]="list.line" [complete]="list.complete" /></div>
    }
  `,
})
export class SentenceCounts {
  readonly counts = input.required<readonly SentenceCount[]>();

  private readonly runeEtchings = inject(RuneEtchingService);

  protected readonly lists = computed(() => this.counts().map((count): { line: CoinCardContentLine; complete: boolean } => {
    const items = namedAssetLines(count.items, { runeEtchingTxid: (name) => this.runeEtchings.etchings().get(name) ?? null });
    if (count.complete && items.length === 1) return { line: items[0], complete: true };
    return { line: { text: count.label, title: null, href: null, collapsed: true, items }, complete: count.complete };
  }));
}
