import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, ReplaySubject, catchError, combineLatest, map, of, share, switchMap, throwError } from 'rxjs';

import { CubeSort, DEFAULT_CUBE_SORT, orderCubes, rarityById } from './cube-order';
import { RarityService } from './rarity.service';
import {
  CubeRarity,
  InscriptionExtended,
  InscriptionExtendedPaginatedResult,
  InscriptionExtendedSingleResult,
} from './types';
import { environment } from '../../../environments/environment';

const CUBES_URL = environment.cubesIndexBase ? `${environment.cubesIndexBase}/cubes.json` : '';
const CURSOR_URL = environment.cubesIndexBase ? `${environment.cubesIndexBase}/cursor.json` : '';

/** Shape of records in cubes.json: flat fields, becomes `meta`-nested for the frontend. */
interface ExternalCube {
  inscriptionId: string;
  inscriptionNumber: number;
  blockHeight: number;
  timestamp?: number;
  contentLength?: number;
  attributes: { trait_type: string; value: string }[];
  name: string;
  /** Optional: pre-schema-bump cached payloads may omit it. */
  firstOwner?: string | null;
}

/** Shape of cursor.json: how far the indexer has walked. */
export interface IndexCursor {
  lastScannedId: string;
  lastScannedNumber: number;
  lastScannedBlockHeight?: number;
  /**
   * Unix seconds: the timestamp of the block at
   * `lastScannedBlockHeight`. Optional: pre-schema-bump cached
   * responses may omit it.
   */
  lastScannedBlockTimestamp?: number;
  blessedTipAtLastRun: number;
  lastScanAt: string;
  source: string;
}

/** The cubes made from one collection, with their rarity rows. */
export interface CollectionCubes {
  symbol: string;
  inscriptions: InscriptionExtended[];
  rarity: Map<string, CubeRarity>;
}

/**
 * Direct, frontend-side fetch of the cube index. Replaces the backend
 * `/ordinals/getInscriptions/...` round-trip: same shape out, no server hop.
 */
@Injectable({ providedIn: 'root' })
export class CubesDataService {
  // `inject`, not constructor injection: it is this app's convention, and
  // constructor parameters need decorator metadata that the unit-test runner
  // does not emit, so a spec cannot construct this service otherwise.
  private readonly http = inject(HttpClient);


  // Replay-share with resetOnError so a first-load 5xx doesn't stick:
  // rxResourceFixed .reload() re-subscribes and gets a fresh HTTP call.
  // shareReplay's ShareReplayConfig doesn't expose resetOnError in
  // rxjs 7.8, so use `share` with an explicit ReplaySubject connector.
  private readonly all$ = (CUBES_URL ? this.http.get<ExternalCube[]>(CUBES_URL) : of([])).pipe(
    map((raw) => raw.map(toInscriptionExtended)),
    share({
      connector: () => new ReplaySubject<InscriptionExtended[]>(1),
      resetOnError: true,
      resetOnComplete: false,
      resetOnRefCountZero: false,
    }),
  );

  private readonly cursor$ = (CURSOR_URL ? this.http.get<IndexCursor>(CURSOR_URL) : of({ } as IndexCursor)).pipe(
    share({
      connector: () => new ReplaySubject<IndexCursor>(1),
      resetOnError: true,
      resetOnComplete: false,
      resetOnRefCountZero: false,
    }),
  );

  private readonly rarity = inject(RarityService);


  /** Every known cube, sorted by (blockHeight, inscriptionNumber). */
  getAllCubes(): Observable<InscriptionExtended[]> {
    return this.all$;
  }

  /** Where the indexer has walked to. Lets the UI show "indexed up to block N". */
  getCursor(): Observable<IndexCursor> {
    return this.cursor$;
  }

  /**
   * Paginated list, latest-first by default or by rarity rank (see
   * `orderCubes`). The rarity rows come along in either order, keyed by id:
   * a cube's rank and its badges belong to the cube, not to the order the
   * reader happens to be in.
   */
  getInscriptions(
    itemsPerPage: number,
    currentPage: number,
    sort: CubeSort = DEFAULT_CUBE_SORT,
  ): Observable<InscriptionExtendedPaginatedResult> {
    // A failed rarity fetch must not empty the gallery: the list then renders
    // without ranks and badges, in the order it can still establish.
    const rarity$ = this.rarity.getIndex().pipe(map(rarityById), catchError(() => of(null)));
    return combineLatest([this.all$, rarity$]).pipe(
      map(([all, rarity]) => {
        const ordered = orderCubes(all, sort, rarity);
        // Clamp to the last page that exists. `page` is a query parameter, so
        // any number is reachable by hand-editing the URL, by a stale bookmark
        // or by a link shared before the list shrank. Slicing past the end
        // returns nothing, and the page then reads "all N cubes" above an
        // empty grid, with the pagination widget silently showing a different
        // page from the one in the address bar.
        const lastPage = Math.max(1, Math.ceil(ordered.length / itemsPerPage));
        const page = Math.min(currentPage, lastPage);
        const start = (page - 1) * itemsPerPage;
        return {
          inscriptions: ordered.slice(start, start + itemsPerPage),
          totalInscriptions: ordered.length,
          itemsPerPage,
          currentPage: page,
          // Whether the rarity index arrived. The sort control reads its
          // pressed state from the URL, which knows nothing about that, so
          // without this the list can show "Rarity" as the applied order while
          // silently rendering newest-first, and clicking between the two
          // changes nothing visible.
          rarityAvailable: rarity !== null,
          ...(rarity ? { rarity } : {}),
        };
      }),
    );
  }

  /**
   * The cubes whose six sides all come from one collection (the rarity
   * index's `collection`, as the cube's details page names it), by rarity
   * rank. Which collection a cube shows is only known from the rarity index,
   * so a failed index fails this list.
   */
  getCollectionCubes(symbol: string): Observable<CollectionCubes> {
    return combineLatest([this.all$, this.rarity.getIndex()]).pipe(
      map(([all, index]) => {
        const rarity = rarityById(index);
        const members = all.filter((cube) => rarity.get(cube.inscriptionId)?.collection === symbol);
        return { symbol, inscriptions: orderCubes(members, 'rarity', rarity), rarity };
      }),
    );
  }

  /**
   * Look up a single cube with its previous/next neighbours in the
   * latest-first listing. Matches the old `getSingleInscription` shape.
   */
  getSingleInscription(inscriptionId: string): Observable<InscriptionExtendedSingleResult> {
    return this.all$.pipe(
      switchMap((all) => {
        const reversed = [...all].reverse();
        const idx = reversed.findIndex((c) => c.inscriptionId === inscriptionId);
        if (idx < 0) {
          return throwError(() => new Error(`Cube not found: ${inscriptionId}`));
        }
        return of({
          inscription: reversed[idx],
          previousInscriptionId: idx > 0 ? reversed[idx - 1].inscriptionId : null,
          nextInscriptionId: idx < reversed.length - 1 ? reversed[idx + 1].inscriptionId : null,
        });
      }),
    );
  }
}

// ---------------------------------------------------------------------------

function toInscriptionExtended(c: ExternalCube): InscriptionExtended {
  return {
    inscriptionId: c.inscriptionId,
    inscriptionNumber: c.inscriptionNumber,
    blockHeight: c.blockHeight,
    timestamp: c.timestamp,
    meta: { name: c.name, attributes: c.attributes },
    firstOwner: c.firstOwner ?? null,
  };
}
