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

const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_HANDS = 128;
const positiveInteger = (value: unknown): boolean =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0;

function records(table: FairTable, now = Date.now()): Map<number, FairProof> {
  table.fairCodes ||= new Map();
  for (const [inning, record] of table.fairCodes) {
    if (record.finishedAt && now - record.finishedAt > TTL_MS) table.fairCodes.delete(inning);
  }
  while (table.fairCodes.size > MAX_HANDS)
    table.fairCodes.delete(table.fairCodes.keys().next().value!);
  return table.fairCodes;
}

function notify(record: FairProof) {
  return {
    gameRoomId: record.gameRoomId,
    roomType: record.roomType,
    currentInning: record.currentInning,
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
  // Production must obtain commitments/keys from its authoritative lottery
  // provider. Local proofs are a development adapter, not an on-chain claim.
  const hand = table.hand;
  if (!hand?.deck?.length) return;
  const currentInning = Number(table.currentInning);
  const existing = records(table).get(currentInning);
  if (existing) return; // Never replace a commitment already published to players.
  const holeEnd = players.length * holeCount;
  const pokerList = hand.deck.map((card, index) => {
    const owner = index < holeEnd ? players[Math.floor(index / holeCount)] : null;
    const street = boardDeal?.[index - holeEnd];
    const pokerInfo = JSON.stringify({
      index: card,
      position: owner ? Math.floor(index / holeCount) + 1 : -1,
      action: owner ? String(owner.pos! + 1) : "",
      currentInning,
      gameRoomId: table.roomId,
      ...(table.roomType === 31 && options.cutPos !== undefined ? { cutPos: options.cutPos } : {}),
      flop: street === "flop",
      turn: street === "turn",
      river: street === "river",
    });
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
    viewers: new Set([...(table.observers || []), ...players].map((member) => Number(member.uid))),
    revealed: new Set(),
    boardCount: 0,
    pokerList,
    notarizationCode: pokerList.map((card) => card.encryptedStr).join(""),
    ...(table.roomType === 31 && options.cutPos !== undefined ? { cutPos: options.cutPos } : {}),
    ...(table.roomType === 31 ? { dealtCards: {} } : {}),
  };
  if (io.env === "prod") {
    const proof: FairPersistence = (table.fairPersistence ||= {
      pending: new Map(),
      messages: [],
      bytes: 0,
      task: null,
    });
    record.proofId = createHash("sha256")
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
    record.version = 1;
    proof.write = io.writeFairProof;
    proof.pending.set(currentInning, record);
    const start = (): void => void flushFairProof(table);
    // The IO wallet is installed by the host; only its delivery hook is used here.
    const wallet = io.wallet as { deliver?(callback: () => void): void } | undefined;
    if (wallet?.deliver) wallet.deliver(start);
    else start();
  }
  records(table).set(currentInning, record);
  records(table);
  io.broadcast(PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY, notify(record));
}

export function watchFairHand(table: FairTable, uid: unknown): void {
  const record = records(table).get(Number(table.currentInning));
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
  const record = records(table).get(Number(table.currentInning));
  return record?.viewers.has(Number(uid)) ? notify(record) : null;
}

export function finishFairHand(table: FairTable, results: readonly FairResult[]): void {
  const record = records(table).get(Number(table.currentInning));
  if (!record || record.finishedAt) return;
  record.finishedAt = Date.now();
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
    .filter((record) => record.viewers.has(Number(uid)))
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

export function fairCodeDetail(table: FairTable, uid: unknown, inning: unknown) {
  if (!positiveInteger(uid) || !positiveInteger(inning)) return null;
  const record = records(table).get(Number(inning));
  if (!record || !record.viewers.has(Number(uid))) return null;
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
        ...(record.roomType === 31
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
      cutCardIndex: 0,
      playerShowStatus: Object.fromEntries([...record.revealed].map((id) => [id, true])),
      roomConfig: { forceShowCard: false },
    }),
  };
}
