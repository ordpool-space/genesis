import { Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { InscriptionListItemComponent } from '../layout/inscription-list-item/inscription-list-item.component';
import { CubesDataService } from '../services/cubes-data/cubes-data.service';
import { rxResourceFixed } from '../shared/utils/rx-resource-fixed';

/**
 * `/collection/:symbol`: every minted cube whose six sides all come from one
 * collection, by rarity rank. A cube's details page links here from its
 * "Collection" row.
 */
@Component({
  selector: 'app-collection',
  templateUrl: './collection.html',
  imports: [InscriptionListItemComponent, RouterLink],
})
export class Collection {
  private readonly cubesData = inject(CubesDataService);

  /** The collection's symbol, from the route (`withComponentInputBinding`). */
  readonly symbol = input.required<string>();

  protected readonly cubesResource = rxResourceFixed({
    params: () => ({ symbol: this.symbol() }),
    stream: ({ params }) => this.cubesData.getCollectionCubes(params.symbol),
  });
}
