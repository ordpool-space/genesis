import {
  formatDateTime,
  type HistoryAction,
  type HistoryFinding,
  historyEntryTxid,
  historySentence,
  type InscribeHistoryEntry,
  type WalletHistoryEntry,
  type WalletHistoryRefresh,
} from 'ordpool-sdk';

import type { MintTxStatus } from '../services/mint-status.service';
import type { MyCube } from '../services/past-mints.service';

/** One mint in "Your past mints". */
export interface PastMintCard {
  /** The cube's transaction, one card each. */
  revealTxId: string;
  /** The payment's transaction; null where only the cube is known. */
  commitTxId: string | null;
  /** The status in one or two words. */
  word: string;
  icon: 'waiting' | 'done' | 'attention' | 'open';
  /** `tile` in the grid, `row` where there is something to read or to do. */
  shape: 'tile' | 'row';
  /** The status asks the reader for something. */
  needsReader: boolean;
  /** The network has the payment, so the explorer can show it. */
  paymentOut: boolean;
  sentence: string | null;
  action: HistoryAction | null;
  /** "sent today 14:32", and the whole date for the tooltip. */
  time: { text: string; title: string } | null;
  /** The cube once it is in the index. */
  inscription: { id: string; number: number } | null;
  blockHeight: number | null;
  /** The cube's own HTML from the kept transaction, or the id a node serves it by. Both empty: no preview, or none yet while `reading`. */
  preview: { html: string; id: string; reading?: boolean };
}

type Look = Pick<PastMintCard, 'word' | 'icon' | 'shape' | 'needsReader' | 'paymentOut'>;

const LOOKS = {
  'waiting': { word: 'Waiting for a block', icon: 'waiting', shape: 'tile', needsReader: false, paymentOut: true },
  'confirmed': { word: 'Confirmed', icon: 'done', shape: 'tile', needsReader: false, paymentOut: true },
  'commit-only': { word: 'Waiting for a block', icon: 'waiting', shape: 'row', needsReader: false, paymentOut: true },
  'missing': { word: 'Not found', icon: 'attention', shape: 'row', needsReader: true, paymentOut: false },
  'replaced-unconfirmed': { word: 'Coin used twice', icon: 'open', shape: 'row', needsReader: false, paymentOut: false },
  'replaced-confirmed': { word: 'Cannot be confirmed', icon: 'attention', shape: 'row', needsReader: true, paymentOut: false },
  'exported': { word: 'Exported', icon: 'attention', shape: 'row', needsReader: true, paymentOut: false },
  'exported-obsolete': { word: 'Cannot be confirmed', icon: 'open', shape: 'row', needsReader: false, paymentOut: false },
  'unavailable': { word: 'Not checked', icon: 'open', shape: 'row', needsReader: false, paymentOut: false },
} as const satisfies Record<Exclude<HistoryFinding, 'not-sent'>, Look>;

/** What a stored status stands for until the node was asked. */
const FINDING_OF_STATUS: Record<WalletHistoryEntry['status'], HistoryFinding> = {
  'exported': 'exported', 'pending': 'waiting', 'commit-only': 'commit-only', 'commit-missing': 'missing',
  'missing': 'missing', 'not-sent': 'not-sent', 'confirmed': 'confirmed',
};

function timeOf(verb: string, at: Date, now: Date): PastMintCard['time'] {
  if (Number.isNaN(at.getTime())) return null;
  const { text, title } = formatDateTime(at, now);
  return { text: `${verb} ${text}`, title };
}

export interface PastMintSources {
  /** The history, already narrowed to what this reader may see. */
  entries: readonly WalletHistoryEntry[];
  checked: WalletHistoryRefresh['checked'];
  /** The connected wallet's cubes: from the index, and minted here without a history entry. */
  myCubes: readonly MyCube[];
  /** Every cube of the index by its reveal, for the number and the block. */
  indexed: ReadonlyMap<string, { inscriptionId: string; inscriptionNumber: number; blockHeight: number }>;
  /** The cube inside a kept reveal; null where there is none to show, undefined while it is read. */
  cubeIn: (revealHex: string) => string | null | undefined;
  /** Where the network has a transaction whose block or place only the node knows. */
  statusOf: (revealTxId: string) => MintTxStatus;
  now: Date;
}

/**
 * The list's cards. A mint in several sources is one card: the index knows
 * most about a cube, then the history, then the note of a mint.
 */
export function pastMintCards(sources: PastMintSources): PastMintCard[] {
  const cards = new Map<string, PastMintCard>();
  for (const cube of sources.myCubes) {
    if (cube.source === 'index') cards.set(cube.revealTxId, indexCard(cube.revealTxId, null, cube));
  }
  for (const entry of sources.entries) {
    if (entry.kind !== 'inscribe' || cards.has(entry.reveal.txid)) continue;
    const card = historyCard(entry, sources);
    if (card) cards.set(entry.reveal.txid, card);
  }
  for (const cube of sources.myCubes) {
    if (cube.source === 'local' && !cards.has(cube.revealTxId)) cards.set(cube.revealTxId, notedCard(cube, sources));
  }
  return allUncheckedAsTiles([...cards.values()]);
}

function indexCard(
  revealTxId: string, commitTxId: string | null, cube: { inscriptionId: string; inscriptionNumber: number; blockHeight: number },
): PastMintCard {
  return {
    ...LOOKS.confirmed, revealTxId, commitTxId, sentence: null, action: null, time: null,
    inscription: { id: cube.inscriptionId, number: cube.inscriptionNumber }, blockHeight: cube.blockHeight,
    preview: { html: '', id: cube.inscriptionId },
  };
}

/** Null for a mint no node took: nothing went out, and the page said so when it happened. */
function historyCard(entry: InscribeHistoryEntry, { checked, indexed, cubeIn, statusOf, now }: PastMintSources): PastMintCard | null {
  const { commit, reveal } = entry;
  const asked = checked[historyEntryTxid(entry)]?.finding;
  const finding = entry.status === 'confirmed' ? 'confirmed' : asked ?? FINDING_OF_STATUS[entry.status];
  if (finding === 'not-sent') return null;
  const known = indexed.get(reveal.txid);
  if (finding === 'confirmed' && known) return indexCard(reveal.txid, commit.txid, known);
  const told = historySentence(entry, asked);
  return {
    ...LOOKS[finding], revealTxId: reveal.txid, commitTxId: commit.txid,
    sentence: LOOKS[finding].shape === 'row' ? told.sentence : null, action: told.action,
    time: finding === 'confirmed' ? null : timeOf(entry.status === 'exported' ? 'exported' : 'sent', new Date(entry.createdAt), now),
    inscription: null,
    blockHeight: finding === 'confirmed' ? statusOf(reveal.txid).blockHeight ?? null : null,
    preview: reveal.hex === null ? { html: '', id: `${reveal.txid}i0` }
      : { html: cubeIn(reveal.hex) ?? '', id: '', reading: cubeIn(reveal.hex) === undefined },
  };
}

/** A mint of which only the ids were noted: the node says where it is, and there is nothing to send again. */
function notedCard(cube: Extract<MyCube, { source: 'local' }>, { statusOf, now }: PastMintSources): PastMintCard {
  const status = statusOf(cube.revealTxId);
  const look = { unknown: LOOKS.unavailable, mempool: LOOKS.waiting, confirmed: LOOKS.confirmed }[status.state];
  return {
    ...look, shape: 'tile', revealTxId: cube.revealTxId, commitTxId: cube.commitTxId || null, sentence: null, action: null,
    time: status.state === 'confirmed' ? null : timeOf('sent', new Date(cube.createdAt), now),
    inscription: null, blockHeight: status.blockHeight ?? null,
    preview: { html: '', id: status.state === 'unknown' ? '' : `${cube.revealTxId}i0` },
  };
}

/** With no answer about any of them the sentence is told once above the grid (`uncheckedSentence`), not on every mint. */
function allUncheckedAsTiles(cards: PastMintCard[]): PastMintCard[] {
  const open = cards.filter((c) => c.word !== LOOKS.confirmed.word);
  if (open.length < 2 || open.some((c) => c.word !== LOOKS.unavailable.word)) return cards;
  return cards.map((c) => (open.includes(c) ? { ...c, shape: 'tile' } : c));
}

/** The sentence above the grid when a tile in it could not be checked. */
export function uncheckedSentence(cards: readonly PastMintCard[]): string | null {
  return cards.some((c) => c.shape === 'tile' && c.word === LOOKS.unavailable.word)
    ? historySentence({ kind: 'inscribe', status: 'pending' }, 'unavailable').sentence
    : null;
}

/** Whether a mint is shown while no wallet is connected: one that waits for the reader or for the node, and one that names no owner. */
export function shownWithoutWallet(entry: WalletHistoryEntry, checked: WalletHistoryRefresh['checked']): boolean {
  if (entry.payer === null) return true;
  const finding = checked[historyEntryTxid(entry)]?.finding ?? FINDING_OF_STATUS[entry.status];
  return entry.status !== 'confirmed' && finding !== 'not-sent' && LOOKS[finding].shape === 'row';
}
