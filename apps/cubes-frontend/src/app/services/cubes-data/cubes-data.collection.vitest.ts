/**
 * @test-kind unit
 * Real:   CubesDataService with Angular's HttpClient (the collection filter and its order)
 * Faked:  the network -> HttpTestingController; cubes.json and rarity.json rows hand-written
 *         in the public index's row shapes (no capture)
 * Proves: a collection page lists exactly the cubes whose six sides all come from that
 *         collection, by rarity rank, and a failed rarity index fails the list instead of
 *         showing an empty collection
 */
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { CubesDataService } from './cubes-data.service';

const id = (n: number) => `${n.toString(16).padStart(64, '0')}i0`;

/** One cube row in the shape the public index serves. */
function cube(n: number) {
  return { inscriptionId: id(n), inscriptionNumber: n, blockHeight: 800_000 + n, title: `Cube ${n}`, sides: [] };
}

/** One rarity row: the cube's one collection (or null when its sides mix), its collections, its rank. */
function row(n: number, collection: string | null, collections: string[], rank: number | null) {
  return {
    inscriptionId: id(n), position: n, status: 'scored', cursed: [], blackSides: [], reusedSides: [],
    collection, collections, validOrdinal: n, tier: 1, tierBonus: 0, popularity: 0, popularityPoints: 0,
    score: rank === null ? null : 100 - rank, rank,
  };
}

function setup() {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting()],
  });
  return { service: TestBed.inject(CubesDataService), http: TestBed.inject(HttpTestingController) };
}

describe('CubesDataService collection cubes', () => {
  it('lists the cubes made entirely from the collection, by rarity rank', async () => {
    const { service, http } = setup();
    const result = firstValueFrom(service.getCollectionCubes('omb'));
    http.match((r) => r.url.includes('cubes.json'))[0].flush([1, 2, 3, 4, 5].map(cube));
    http.match((r) => r.url.includes('rarity.json'))[0].flush({
      totalCubes: 5, scoredCubes: 5, cursedCubes: 0, afterCloseCubes: 0, collections: [],
      cubes: [
        row(1, 'omb', ['omb'], 4),
        row(2, 'opium', ['opium'], 1),
        // Sides from omb and another collection: not an omb cube.
        row(3, null, ['omb', 'opium'], 2),
        row(4, 'omb', ['omb'], 3),
        // A cube the index has not ranked yet still belongs to its collection.
        row(5, 'omb', ['omb'], null),
      ],
    });
    const omb = await result;
    expect(omb.symbol).toBe('omb');
    expect(omb.inscriptions.map((c) => c.inscriptionId)).toEqual([id(4), id(1), id(5)]);
    expect(omb.rarity.get(id(4))?.rank).toBe(3);
  });

  it('fails when the rarity index cannot be loaded', async () => {
    const { service, http } = setup();
    const result = firstValueFrom(service.getCollectionCubes('omb'));
    http.match((r) => r.url.includes('cubes.json'))[0].flush([1, 2].map(cube));
    http.match((r) => r.url.includes('rarity.json'))[0].flush('boom', { status: 500, statusText: 'Server Error' });
    await expect(result).rejects.toBeTruthy();
  });
});
