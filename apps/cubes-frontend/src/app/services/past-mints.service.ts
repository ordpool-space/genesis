import { computed, effect, inject, Injectable, Signal, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { WalletService } from 'ordpool-sdk';
import { catchError, map, of, retry } from 'rxjs';

import { CubesDataService } from './cubes-data/cubes-data.service';
import { InscriptionExtended } from './cubes-data/types';
import { getLocalStore, setLocalStore } from './local-storage';

const STORAGE_KEY = 'cube_past';

export interface PastMint {
  commitTxId: string;
  revealTxId: string;
  createdAt: string;
  /** Ordinals-recipient address of the mint. Filters fromLocal to
   *  the currently-connected wallet; empty string on pre-fix entries
   *  (treated as wildcard for backward compat). */
  ordinalsAddress: string;
  /** Six inscription IDs the user picked for this cube. Read by
   *  CubeSuggestionService to bar just-minted IDs from re-suggestion
   *  before ord + the hourly index catch up (~70 min lag). */
  inscriptionIds: string[];
}

/**
 * Unified item shape rendered by "My cubes". Two sources merged:
 *
 * - `index`: the cube already appears in the public cubes.json index
 *   and its firstOwner matches the connected wallet.
 * - `local`: the cube was minted this session (or by this browser in
 *   the past) and either isn't in the index yet OR is in the index
 *   with firstOwner still null (esplora backfill pending).
 */
export type MyCube =
  | {
      source: 'index';
      inscriptionId: string;
      inscriptionNumber: number;
      blockHeight: number;
      revealTxId: string;
      firstOwner: string | null;
    }
  | {
      source: 'local';
      revealTxId: string;
      commitTxId: string;
      createdAt: string;
    };

function readInitial(): PastMint[] {
  try {
    const raw = getLocalStore(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((m: Partial<PastMint>) => ({
      commitTxId: m.commitTxId ?? '',
      revealTxId: m.revealTxId ?? '',
      createdAt: m.createdAt ?? '',
      ordinalsAddress: typeof m.ordinalsAddress === 'string' ? m.ordinalsAddress : '',
      inscriptionIds: Array.isArray(m.inscriptionIds) ? m.inscriptionIds : [],
    }));
  } catch {
    return [];
  }
}

function normalizeAddr(addr: string | null | undefined): string {
  return typeof addr === 'string' ? addr.trim().toLowerCase() : '';
}

function revealTxidFromInscriptionId(inscriptionId: string): string {
  const m = inscriptionId.match(/^([0-9a-f]{64})i\d+$/i);
  return m ? m[1].toLowerCase() : '';
}

/**
 * User's cube history.
 *
 * - `pastMints`: volatile per-browser buffer of just-minted cubes,
 *   persisted to localStorage under `cube_past`. Populated by
 *   `record(...)` after a successful mint.
 * - `myCubes`: derived signal: index cubes owned by the connected
 *   wallet, unioned with local entries not yet resolved in the index.
 *   Local entries self-purge as soon as the index has a non-null
 *   firstOwner for them, keeping localStorage small.
 */
@Injectable({ providedIn: 'root' })
export class PastMintsService {
  readonly pastMints = signal<PastMint[]>(readInitial());

  private readonly walletService = inject(WalletService);
  private readonly cubesData = inject(CubesDataService);

  private readonly wallet = toSignal(this.walletService.connectedWallet$, { initialValue: null });

  // Wrap emissions so the template can distinguish "index still
  // loading" from "index loaded, wallet owns zero cubes": critical
  // for the empty-state message that would otherwise mislead a user
  // whose mints are already in cubes.json.
  //
  // `retry` recovers a transient cubes.json blip: on error it re-subscribes
  // to the shared `all$`, whose `resetOnError` share re-triggers a fresh
  // fetch. Only once the retries exhaust does `catchError` fall back to an
  // empty index (UI then reads "loaded, empty"). Without the retry, the first
  // error completes this subscription and caches an empty owned-cubes index
  // for the whole session: a user's index-owned cubes stay hidden until a
  // full page reload.
  private readonly allCubesSource = toSignal(
    this.cubesData.getAllCubes().pipe(
      map((cubes) => ({ loaded: true, cubes })),
      retry({ count: 3, delay: 2_000 }),
      catchError(() => of({ loaded: true, cubes: [] as InscriptionExtended[] })),
    ),
    { initialValue: { loaded: false, cubes: [] as InscriptionExtended[] } },
  );
  private readonly allCubes: Signal<InscriptionExtended[]> = computed(() => this.allCubesSource().cubes);
  readonly indexReady = computed(() => this.allCubesSource().loaded);

  /** Every cube of the index by its reveal txid. */
  readonly indexedByReveal = computed<ReadonlyMap<string, InscriptionExtended>>(
    () => new Map(this.allCubes().map((c) => [revealTxidFromInscriptionId(c.inscriptionId), c])),
  );

  /** Reveal-txids in the index WITH a resolved firstOwner. Local
   *  entries only self-purge once their reveal shows up here: if
   *  the index has the cube but firstOwner is still null (esplora
   *  backfill pending), we keep the local entry visible so the cube
   *  never disappears mid-flight. */
  private readonly resolvedIndexRevealTxids = computed<Set<string>>(
    () => new Set(
      this.allCubes()
        .filter((c) => c.firstOwner !== null && c.firstOwner !== undefined)
        .map((c) => revealTxidFromInscriptionId(c.inscriptionId)),
    ),
  );

  readonly myCubes: Signal<MyCube[]> = computed<MyCube[]>(() => {
    const addr = normalizeAddr(this.wallet()?.ordinalsAddress);
    if (!addr) return [];

    const fromIndex: MyCube[] = this.allCubes()
      .filter((c) => normalizeAddr(c.firstOwner) === addr)
      .map((c) => ({
        source: 'index',
        inscriptionId: c.inscriptionId,
        inscriptionNumber: c.inscriptionNumber,
        blockHeight: c.blockHeight,
        revealTxId: revealTxidFromInscriptionId(c.inscriptionId),
        firstOwner: c.firstOwner ?? null,
      }));

    const resolved = this.resolvedIndexRevealTxids();
    const fromLocal: MyCube[] = this.pastMints()
      .filter((m) => {
        if (!m.revealTxId) return false;
        if (resolved.has(m.revealTxId.toLowerCase())) return false;
        // Wallet scoping: empty ordinalsAddress = pre-fix entry,
        // treat as wildcard for backward compat.
        const mAddr = normalizeAddr(m.ordinalsAddress);
        return !mAddr || mAddr === addr;
      })
      .map((m) => ({
        source: 'local',
        revealTxId: m.revealTxId,
        commitTxId: m.commitTxId,
        createdAt: m.createdAt,
      }));

    return [...fromLocal, ...fromIndex];
  });

  constructor() {
    // Persist pastMints → localStorage. Skip first tick (rehydrate echo).
    let firstRun = true;
    effect(() => {
      const list = this.pastMints();
      if (firstRun) {
        firstRun = false;
        return;
      }
      setLocalStore(STORAGE_KEY, JSON.stringify(list));
    });

    // Self-cleanup: drop localStorage entries once the index has a
    // resolved firstOwner for them. Waits for firstOwner!=null so a
    // still-backfilling index entry doesn't make the cube vanish.
    effect(() => {
      const resolved = this.resolvedIndexRevealTxids();
      if (resolved.size === 0) return;
      const current = untracked(() => this.pastMints());
      const filtered = current.filter((m) => m.revealTxId && !resolved.has(m.revealTxId.toLowerCase()));
      if (filtered.length !== current.length) {
        this.pastMints.set(filtered);
      }
    });
  }

  /** Lists a mint for the wallet that began it: another one may be connected by the time it went out. */
  record(mint: { commitTxId: string; revealTxId: string; ordinalsAddress: string; inscriptionIds: string[] }): void {
    const { commitTxId, revealTxId, inscriptionIds } = mint;
    const ordinalsAddress = normalizeAddr(mint.ordinalsAddress);
    this.pastMints.update((list) => [
      { commitTxId, revealTxId, createdAt: new Date().toISOString(), ordinalsAddress, inscriptionIds },
      ...list,
    ]);
  }

  /** Moves the mints whose payment was replaced to the pair that counts now. `insteadOf` names it by the earlier payment. */
  moveReplaced(insteadOf: (commitTxId: string) => { commitTxId: string; revealTxId: string } | null): void {
    const list = this.pastMints();
    const moved = list.map((mint) => {
      const instead = insteadOf(mint.commitTxId);
      return instead ? { ...mint, ...instead } : mint;
    });
    if (moved.some((mint, i) => mint !== list[i])) this.pastMints.set(moved);
  }
}
