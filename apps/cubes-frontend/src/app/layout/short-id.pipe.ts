import { Pipe, PipeTransform } from '@angular/core';
import { shortenOutpoint } from 'ordpool-sdk';

/**
 * A txid, outpoint, inscription id or address the family's way: eight
 * characters from each end, the output number whole. The element that shows it
 * carries the full value in `title` and is a link to the page that shows it;
 * text without a link is `app-short-id`, which opens on a tap.
 *
 * Not for an address someone sends to: that one is shown whole, because the
 * hidden middle is exactly where a lookalike differs.
 */
@Pipe({ name: 'shortId' })
export class ShortIdPipe implements PipeTransform {
  transform(value: string | null | undefined): string {
    return shortenOutpoint(value ?? '');
  }
}
