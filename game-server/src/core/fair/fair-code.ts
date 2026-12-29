import { publicRoundFields } from "../../../../shared/public-round";
import type {
  FairTable,
  FairProof,
  FairPokerInfo,
  FairHandOptions,
  FairPlayer,
  FairIO,
  FairResult,
  FairPersistence,
  StoredFairProof,
  FairSocket,
} from "./types";
import { createCipheriv, randomBytes, createHash } from "node:crypto";

import { PUSH } from "../../messages";
import { roundEndTime } from "../../../../shared/round-time";

const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_HANDS = 128;
const positiveInteger = (value: unknown): boolean =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0;
const fairInning = (table: FairTable) => Number(table.currentInning ?? table.inning);
const cardShoeProof = (roomType?: number) => roomType === 58 || roomType === 59;
const bairenProofTypes = new Set([50, 51, 52, 60, 62]);
export const publicHundredProof = (roomType?: number) =>
  roomType !== undefined && (bairenProofTypes.has(roomType) || cardShoeProof(roomType));

function records(table: FairTable, now = Date.now()): Map<number, FairProof> {
  table.fairCodes ||= new Map();
  const shoe = publicHundredProof(table.roomType);
  for (const [inning, record] of table.fairCodes) {
    if (!shoe && record.finishedAt && now - record.finishedAt > TTL_MS) table.fairCodes.delete(inning);
  }
  const limit = shoe ? 101 : MAX_HANDS;
  while (table.fairCodes.size > limit)
    table.fairCodes.delete(table.fairCodes.keys().next().value!);
  return table.fairCodes;
}

function notify(record: FairProof) {
  return {
    gameRoomId: record.gameRoomId,
    roomType: record.roomType,
    currentInning: record.currentInning,
    ...(record.finishedAt ? { endedAt: record.finishedAt } : {}),
    ...publicRoundFields(record),
    notarizationCode: record.notarizationCode,
  };
}

export function beginFairHand(
  io: FairIO,
  table: FairTable,
  players: readonly FairPlayer[],
  holeCount: number,
  boardDeal?: readonly ("flop" | "turn" | "river" | null)[],
  options: FairHandOptions = {},
): void {
  const deck = options.shoe?.cards ?? table.hand?.deck;
  if (!deck?.length) return;
  const currentInning = fairInning(table);
  const persist = options.persist !== false;
  const existing = records(table).get(currentInning);
  let carriedViewers: Set<number> | undefined;
  if (existing) {
    const pending = table.fairPersistence?.pending.has(currentInning);
    // Local-only unfinished records may be replaced before persistence starts.
    // Once pending/written (proofId) or finished, refuse same-inning recommit —
    // especially same proofId commitment swaps that would hit data-center.
    const sealed =
      Boolean(existing.finishedAt) || Boolean(existing.proofId) || Boolean(pending);
    if (!options.replace || sealed) return;
    // Mid-hand watchers stay on the replaced commitment.
    carriedViewers = existing.viewers;
    records(table).delete(currentInning);
  }
  const holeEnd = players.length * holeCount;
  // The cut belongs to this deal or shoe. cutPos is the separate shoe stop marker.
  const cutCardIndex = table.hand?.cutCardIndex ?? table.cutCardIndex;
  const pokerList = deck.map((card, index) => {
    const owner = index < holeEnd ? players[Math.floor(index / holeCount)] : null;
    const street = boardDeal?.[index - holeEnd];
    const info = JSON.stringify({
      index: card,
      position: options.shoe ? index + 1 : owner ? Math.floor(index / holeCount) + 1 : -1,
      action: options.shoe ? options.shoe.actions[index] ?? "" : owner ? String(owner.pos! + 1) : "",
      currentInning,
      gameRoomId: table.roomId,
      ...(cutCardIndex !== undefined ? { cutCardIndex } : {}),
      ...(options.cutPos !== undefined ? { cutPos: options.cutPos } : {}),
      flop: street === "flop",
      turn: street === "turn",
      river: street === "river",
    });
    // A constant ciphertext size avoids leaking Baccarat's third-card layout.
    const pokerInfo = options.shoe ? info.padEnd(256, " ") : info;
    // The original client links an AES-256-ECB decoder and copies these two
    // strings. Independent random keys allow selective disclosure of cards.
    const secretKey = randomBytes(24).toString("base64"); // 32 UTF-8 bytes
    const cipher = createCipheriv("aes-256-ecb", Buffer.from(secretKey, "utf8"), null);
    const encryptedStr = Buffer.concat([cipher.update(pokerInfo, "utf8"), cipher.final()]).toString(
      "base64",
    );
    return { pokerInfo, secretKey, encryptedStr, ownerUid: owner?.uid, deckIndex: index };
  });
  const record: FairProof = {
    gameRoomId: Number(table.roomId),
    roomType: Number(table.roomType),
    currentInning,
    createdAt: Date.now(),
    finishedAt: 0,
    holeCount,
    playerIds: players.map((member) => Number(member.uid)),
    viewers: new Set([
      ...(carriedViewers || []),
      ...(options.shoe?.viewers ??
        [...(table.observers || []), ...players].map((member) => Number(member.uid))),
    ]),
    revealed: new Set(),
    boardCount: 0,
    pokerList,
    notarizationCode: pokerList.map((card) => card.encryptedStr).join(""),
    cutCardIndex,
    ...(options.cutPos !== undefined ? { cutPos: options.cutPos } : {}),
    ...(table.roomType === 31 ? { dealtCards: {} } : {}),
  };
  if (persist && io.env === "prod") {
    const proof: FairPersistence = (table.fairPersistence ||= {
      pending: new Map(),
      messages: [],
      bytes: 0,
      task: null,
    });
    record.proofId ||= createHash("sha256")
      .update(
        [
          table.agentId,
          table.gameId,
          table.roomId,
          table.createdAt || table.userCenterCreatedAt || record.createdAt,
          currentInning,
        ].join(":"),
      )
      .digest("hex");
    record.agentId = Number(table.agentId);
    record.gameId = table.gameId;
    record.version = record.version || 1;
    proof.write = io.writeFairProof;
    proof.pending.set(currentInning, record);
    if (options.shoe && proof.openingInning !== currentInning) {
      proof.openingInning = currentInning;
      proof.messages.push(() => {
        const current = records(table).get(currentInning);
        if (current) io.broadcast(PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY, notify(current));
      });
    }
    const start = (): void => void flushFairProof(table);
    // The IO wallet is installed by the host; only its delivery hook is used here.
    const wallet = io.wallet as { deliver?(callback: () => void): void } | undefined;
    if (wallet?.deliver) wallet.deliver(start);
    else start();
  }
  records(table).set(currentInning, record);
  records(table);
  // Local-only records stay queryable via fairCodeDetail but do not notify yet.
  if (persist && (!options.shoe || io.env !== "prod"))
    io.broadcast(PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY, notify(record));
}

export function watchFairHand(table: FairTable, uid: unknown): void {
  if (!positiveInteger(uid)) return;
  const record = records(table).get(fairInning(table));
  if (record && !record.finishedAt && !record.viewers.has(Number(uid))) {
    record.viewers.add(Number(uid));
    queueFairProof(table, record);
  }
}

export function assignFairCard(
  table: FairTable,
  deckIndex: number,
  assignment: { playerId: number; seatPos: number },
): void {
  const record = records(table).get(Number(table.currentInning));
  if (!record || record.roomType !== 31 || record.finishedAt) return;
  if (!Number.isSafeInteger(deckIndex) || deckIndex < 0 || deckIndex >= record.pokerList.length)
    throw new Error("Blackjack fair-card assignment is outside the committed shoe");
  record.dealtCards ||= {};
  record.dealtCards[deckIndex] = { ...assignment };
  queueFairProof(table, record);
}

export function currentFairCode(table: FairTable, uid: unknown) {
  watchFairHand(table, uid);
  const record = records(table).get(fairInning(table));
  return record?.viewers.has(Number(uid)) ? notify(record) : null;
}

export function finishFairHand(table: FairTable, results: readonly FairResult[]): void {
  const record = records(table).get(fairInning(table));
  if (!record || record.finishedAt) return;
  record.finishedAt = roundEndTime(table, record.currentInning);
  record.boardCount = table.hand?.board?.length || 0;
  for (const result of results) {
    // Variable-hand games commit a neutral shoe before betting. They may
    // disclose only the physical indices actually dealt face up this hand.
    if (record.holeCount === 0 && Array.isArray(result.publicDeckIndices)) {
      record.revealedCards ||= new Set();
      for (const index of result.publicDeckIndices) {
        if (Number.isInteger(index) && index >= 0 && index < record.pokerList.length)
          record.revealedCards.add(index);
      }
    }
    if (result.showCards?.length && result.showCards.every((card) => card >= 0))
      record.revealed.add(Number(result.uid));
    record.revealedCards ||= new Set();
    for (const card of record.pokerList) {
      if (
        Number(card.ownerUid) === Number(result.uid) &&
        result.showCards?.includes((JSON.parse(card.pokerInfo) as FairPokerInfo).index)
      )
        record.revealedCards.add(card.deckIndex);
    }
  }
  queueFairProof(table, record);
}

function queueFairProof(table: FairTable, record: FairProof): void {
  if (!table.fairPersistence) return;
  record.version = (record.version || 0) + 1;
  table.fairPersistence.pending.set(record.currentInning, record);
}
function serializeProof(record: FairProof): StoredFairProof {
  return {
    ...record,
    viewers: [...record.viewers],
    revealed: [...record.revealed],
    revealedCards: [...(record.revealedCards || [])],
  };
}
// Input is the storage provider's existing proof contract, not arbitrary JSON.
export function restoreFairProof(record: StoredFairProof): FairProof {
  return {
    ...record,
    viewers: new Set(record.viewers || []),
    revealed: new Set(record.revealed || []),
    revealedCards: new Set(record.revealedCards || []),
  };
}
export async function flushFairProof(table: FairTable, at = Date.now()): Promise<void | null> {
  const p = table.fairPersistence;
  if (!p?.pending.size || p.task) return p?.task;
  if (p.retryAt !== undefined && p.retryAt > at) return;
  if (typeof p.write !== "function") return;
  const task = (async () => {
    for (const [inning, record] of p.pending) {
      const version = record.version;
      await p.write!(serializeProof(record));
      if (record.version === version) p.pending.delete(inning);
    }
    if (!p.pending.size) {
      p.failures = 0;
      delete p.openingInning;
      delete p.retryAt;
      delete p.lastError;
      if (table.hand && p.blockedAt) {
        const duration = Date.now() - p.blockedAt;
        for (const key of ["deadline", "aofNextAt"] as const) {
          const clock = table.hand[key];
          if (typeof clock === "number" && Number.isFinite(clock))
            table.hand[key] = clock + duration;
        }
      }
      if (publicHundredProof(table.roomType) && p.blockedAt && typeof table.phaseEndsAt === "number")
        table.phaseEndsAt += Date.now() - p.blockedAt;
      delete p.blockedAt;
      const messages = p.messages.splice(0);
      p.bytes = 0;
      for (const deliver of messages) deliver();
    }
  })().catch((error: unknown) => {
    p.lastError = String(
      error !== null && typeof error === "object" && "message" in error ? error.message : undefined,
    );
    p.failures = (p.failures || 0) + 1;
    p.retryAt = at + Math.min(30000, 1000 * 2 ** Math.min(5, p.failures));
  });
  p.blockedAt ||= Date.now();
  p.task = task;
  try {
    await task;
  } finally {
    if (p.task === task) p.task = null;
  }
}
export function deliverAfterFairProof(
  table: FairTable,
  ws: FairSocket,
  frame: { length: number },
  send: () => void,
): void {
  const p = table?.fairPersistence;
  if (!p?.pending.size) {
    send();
    return;
  }
  if (p.messages.length >= 2000 || p.bytes + frame.length > 4 * 1024 * 1024) {
    ws.close?.(1013, "Fair proof storage pending");
    return;
  }
  p.bytes += frame.length;
  p.messages.push(send);
}

export function fairCodeList(table: FairTable, uid: unknown) {
  return [...records(table).values()]
    .filter((record) => record.viewers.has(Number(uid)) &&
      !table.fairPersistence?.pending.has(record.currentInning))
    .reverse()
    .map((record) => ({
      gameRoomId: record.gameRoomId,
      roomType: record.roomType,
      currentInning: record.currentInning,
      status: record.finishedAt ? 10 : 20,
      endTime: record.finishedAt ? new Date(record.finishedAt).toISOString() : "",
      handPais: record.finishedAt
        ? record.pokerList
            .filter((card) => card.ownerUid === Number(uid))
            .map((card) => (JSON.parse(card.pokerInfo) as FairPokerInfo).index)
        : [],
      // Completed entries request op=29. Active entries only show the commitment.
      notarizationCode: record.finishedAt ? "" : record.notarizationCode,
    }));
}

export function fairCodeDetail(table: FairTable, uid: unknown, inning: unknown, publicReplay = false) {
  if (!positiveInteger(uid) || !positiveInteger(inning)) return null;
  const record = records(table).get(Number(inning));
  if (!record || table.fairPersistence?.pending.has(Number(inning))) return null;
  if (!record.viewers.has(Number(uid)) &&
      !(publicReplay && record.finishedAt && publicHundredProof(record.roomType))) return null;
  if (publicHundredProof(record.roomType) && !record.finishedAt) {
    return {
      ...notify(record),
      pokerList: [],
      roomConfig: "{}",
    };
  }
  const pokerList: {
    currentInning: number;
    position: number;
    encryptedStr: string;
    secretKey: string;
    pokerInfo: string;
  }[] = [];
  let boardSeen = 0;
  for (const card of record.pokerList) {
    const info = JSON.parse(card.pokerInfo) as FairPokerInfo;
    const blackjackAssignment = record.dealtCards?.[card.deckIndex];
    // Use the original commitment, never today's game rules, for a stored hand.
    const dealtBoard =
      card.ownerUid == null &&
      (info.flop || info.turn || info.river) &&
      ++boardSeen <= record.boardCount;
    const visible =
      record.finishedAt &&
      (card.ownerUid != null
        ? Number(card.ownerUid) === Number(uid) ||
          record.revealed.has(Number(card.ownerUid)) ||
          record.revealedCards?.has(card.deckIndex)
        : record.revealedCards?.has(card.deckIndex) || dealtBoard);
    // The server never releases the keys of undealt or unrevealed opponent
    // cards. Negative placeholders identify hidden dealt cards in the client's
    // getCardByPokerIndex without publishing their actual rank/suit.
    const publicInfo = visible
      ? info
      : {
          index: card.ownerUid != null ? -2 - card.deckIndex : -1,
          position: info.position,
          action: info.action,
          currentInning: record.currentInning,
          flop: false,
          turn: false,
          river: false,
        };
    pokerList.push({
      currentInning: record.currentInning,
      position: record.roomType === 31 ? card.deckIndex + 1 : info.position,
      encryptedStr: card.encryptedStr,
      secretKey: visible ? card.secretKey : "",
      pokerInfo: JSON.stringify({
        ...publicInfo,
        ...(record.roomType === 31 || record.roomType === 60 || cardShoeProof(record.roomType)
          ? {
              cutPos: record.cutPos,
              ...(blackjackAssignment || {}),
            }
          : {}),
      }),
    });
  }
  return {
    ...notify(record),
    pokerList,
    roomConfig: JSON.stringify({
      playerIds: record.playerIds,
      cutCardIndex: record.cutCardIndex ?? 0,
      playerShowStatus: Object.fromEntries([...record.revealed].map((id) => [id, true])),
      roomConfig: { forceShowCard: false },
    }),
  };
}
