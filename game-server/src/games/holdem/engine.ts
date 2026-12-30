import { missedOfflineTurn } from "../../core/seat/reconnect";
import { CASH_ROOM_TAX } from "../../core/seat/room-fee";
import { holdemSettlement } from "./settlement";
import type {
  RoomConfig,
  ReplayDetail,
  ReplayFormatTable,
  ReplayList,
  ReplayListRequest,
} from "../../../../shared/types";
import type {
  HoldemTable,
  PlayingHoldemTable,
  HoldemSeat,
  HoldemPlayer,
  HoldemHand,
  HoldemSession,
  HoldemIO,
  HoldemSend,
  HoldemActionRequest,
  HoldemInsuranceRequest,
  HoldemShowRequest,
  HoldemResult,
} from "./types";
import { debit, walletOf, walletSucceeded } from "../../wallet/index";
import { OP } from "./op";
import { cardName, makeDeck, shuffleAndCut } from "../../core/cards/deck";
import { compareRank, evaluate7 } from "./cards";
import gameConfig from "./config";
import { REPLAY_GAME_STATE } from "./replay-state";
import {
  formatHoldemReplayDetail,
  formatHoldemReplayList,
} from "../../../../shared/holdem-replay-format";

import { scoreAmount, validWager, beforeWagerDeadline } from "../../core/wager";
import { memberListSeats, publicObserver, publicSeat } from "../../core/room/member";
import { PUSH } from "../../messages";
import * as robot from "./robot";
import { seatRobotsEnabled } from "../../core/robot/policy";
import * as features from "../../core/room/features";
import * as fair from "../../core/fair/fair-code";
import * as lifecycle from "../../core/room/lifecycle";
import { bindSeatFunding } from "../../core/seat/funding-policy";
import { holdemRoomSettings, assertHoldemPlayable } from "../../../../shared/holdem-room";
import { buildPots, awardPots } from "./pots";
import { initializeCritical, nextHandRules } from "./critical";
import { pruneRoomHistory, recordRoomHistory } from "./history";
import { usesLottery } from "../../core/hundred/finance";
import {
  dealHoldemInitialHoles,
  ensureHoldemDealControllable,
  ensureHoldemReservedOrForceLose,
  hasShowdownHuman,
  holdemHumanNetWin,
} from "../../core/control/seat-late-win";
export function texasHistoryPayload(
  table: ReplayFormatTable,
  request: ReplayListRequest = {},
): ReplayList {
  pruneRoomHistory(table);
  return formatHoldemReplayList(table, request);
}
export function texasHistoryDetail(table: ReplayFormatTable, inning: unknown): ReplayDetail | null {
  pruneRoomHistory(table);
  return formatHoldemReplayDetail(table, inning);
}
// Compatibility for existing callers; all robot behavior lives in robot.js.
export const { BOT_UID, ensureBots, ensureBot, botChoose } = robot;

function num(row: Record<string, unknown> | null | undefined, key: string, fallback = 0) {
  const value = row?.[key];
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function positionNames(playerCount: number): number[] {
  const byCount: Partial<Record<number, number[]>> = {
    2: [1, 3],
    3: [1, 2, 3],
    4: [1, 2, 3, 10],
    5: [1, 2, 3, 5, 10],
    6: [1, 2, 3, 5, 9, 10],
    7: [1, 2, 3, 5, 6, 9, 10],
    8: [1, 2, 3, 5, 6, 8, 9, 10],
    9: [1, 2, 3, 5, 6, 7, 8, 9, 10],
    10: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  };
  return byCount[playerCount] || Array.from({ length: playerCount }, (_, index) => index + 1);
}

export function createTexasTable(roomId: number, roomType: number, cfg: RoomConfig): HoldemTable {
  assertHoldemPlayable(cfg, roomType);
  const table = lifecycle.initializeLifetime<Omit<HoldemTable, "createdAt" | "expiresAt">>({
    gameId: gameConfig.id,
    kind: gameConfig.kind,
    roomId: Number(roomId),
    roomType: Number(roomType) || gameConfig.roomTypes[0],
    cfg,
    config: gameConfig,
    currentInning: 0,
    roomState: 0,
    members: [],
    observers: [],
    history: [],
    ...holdemRoomSettings(cfg),
    criticalFlag: Number(roomType) !== 101 && holdemRoomSettings(cfg).criticalFlag,
    forceShowCard: holdemRoomSettings(cfg).forceShowCard,
    playMode: holdemPlayMode(cfg, roomType),
    roomClassification: holdemRoomSettings(cfg).roomClassification,
    dealerPos: 0,
    phase: "idle",
    startAt: 0,
    hand: null,
  });
  bindSeatFunding(table, gameConfig.seatFunding);
  features.initializeRoomStats(table);
  initializeCritical(table);
  return table;
}

export function holdemPlayMode(cfg: RoomConfig, roomType = cfg?.room_type) {
  const mode = holdemRoomSettings(cfg).playMode;
  // Cash hall selectors 0/2/8 correspond to room wire modes 1/3/9.
  return Number(roomType) !== 101 && [0, 2, 8].includes(mode) ? mode + 1 : mode;
}

export function dzpkParams(table: HoldemTable) {
  return {
    gameTime: lifecycle.ROOM_LIFETIME_SECONDS,
    smallBlind: table.smallBlind,
    bigBlind: table.bigBlind,
    aofBet: table.aofBet || 0,
    initialBet: table.initialBet ?? table.bigBlind,
    straddle: table.straddle ?? false,
    criticalFlag: Boolean(table.criticalFlag),
    criticalAnte: table.criticalAnte ?? 100,
    criticalInterval: table.criticalInterval ?? "5-8",
    delayLook: true,
    openInsurance: Number(table.roomType) === 19 && ![8, 9].includes(Number(table.playMode)),
    forceShowCard: table.forceShowCard,
    forceShowType: 1,
    gameName: table.cfg?.name || gameConfig.name,
    carryMin: table.carryMin,
    carryMax: -1,
    betTime: table.config.betTime,
    observed: true,
    ...(table.mtt || Number(table.roomType) === 101 ? { taxType: 0, taxPercent: 0 } : CASH_ROOM_TAX),
    banTalk: false,
    openAuditCarry: false,
    openTaxNoLimit: true,
  };
}

export function texasConf(table: HoldemTable) {
  const params = dzpkParams(table);
  return {
    roomType: gameConfig.confRoomType,
    minPeople: gameConfig.minPeople,
    maxPeople: gameConfig.maxPeople,
    dzpkParams: params,
    dzpk: {
      ...params,
    },
    playMode: Number(table.playMode) || 0,
    allowCarryOut: true,
    roomClassification: table.roomClassification,
    gameRoomConfigId: num(table.cfg, "game_room_config_id", 0),
    hundredSwitch: false,
  };
}

export function texasRoomInfo(table: HoldemTable) {
  return {
    roomId: table.roomId,
    roomType: table.roomType,
    currentInning: table.currentInning,
    gameTime: lifecycle.ROOM_LIFETIME_SECONDS,
    leftTime: lifecycle.remainingSeconds(table),
    maxPeople: 7,
    roomState: table.phase === "playing" ? 2 : 1,
    memberList: memberListSeats(table.members, 7),
    OBmemberList: (table.observers || []).map((item) => publicObserver(item)),
    playMode: table.playMode,
    dzpk: dzpkParams(table),
    roomStart: table.members.length >= 2,
    memberNum: table.members.length,
  };
}

function publicMember(m: HoldemSeat) {
  return publicSeat(m);
}

export function onTexasJoin(
  send: HoldemSend,
  table: HoldemTable,
  session: HoldemSession,
  body: { isOb?: unknown },
) {
  const isOb = Boolean(body?.isOb);
  if (isOb) {
    if (!table.observers.some((item) => item.uid === session.userId)) {
      table.observers.push({
        uid: session.userId!,
        name: session.name,
        point: Number(session.wallet) || 0,
      });
    }
  } else if (!table.members.some((item) => item.uid === session.userId)) {
    const used = new Set(table.members.map((item) => item.pos));
    let pos = 0;
    while (used.has(pos) && pos < 7) {
      pos += 1;
    }
    const buyIn = Math.min(
      Math.max(session.wallet!, 0),
      Math.max(table.carryMin, table.bigBlind * gameConfig.buyInBb),
    );
    if (!walletSucceeded(debit(session, buyIn))) {
      return;
    }
    table.members.push({
      uid: session.userId!,
      name: session.name,
      point: buyIn,
      pos,
      state: 1,
      lastOperation: 0,
      totalBet: 0,
      dealer: false,
    });
    send(PUSH.JOIN_ROOM, publicMember(table.members[table.members.length - 1]));
    ensureBot(table);
  }
  const report = features.ranking(table);
  send(PUSH.DZPK_PUSH_RANKINGLIST, report);
  send(PUSH.DZPK_PUSH_WATCHGAME, report.obMemberList);
  send(PUSH.ROOM_TYPE_RESULT, {
    roomId: table.roomId,
    roomType: table.roomType,
    conf: texasConf(table),
  });
  maybeQueueStart(table);
}

export function onTexasLoginRoom(send: HoldemSend, table: HoldemTable, session: HoldemSession) {
  send(PUSH.DZPK_PUSH_GAME_SETTING, { result: true, type: 0 });
  send(PUSH.ROOM_INFO, texasRoomInfo(table));
  send(PUSH.DZPK_PUSH_RANKINGLIST, features.ranking(table));
  if (table.phase === "playing" && table.hand) {
    send(PUSH.BRNN_GAME_STATE_PUSH, table.hand.street);
    pushPlayingSnapshot(send, table, session);
  }
}

export function onGtoReq(send: HoldemSend, payload: { tipsListStr?: unknown }) {
  let ops: { operation?: unknown }[] = [];
  try {
    ops = JSON.parse((payload?.tipsListStr || "[]") as string);
  } catch {
    ops = [];
  }
  const keys = ops.filter((item) => item && item.operation != null);
  const share = keys.length ? 1 / keys.length : 0;
  const res: Record<string, number> = {};
  for (const item of keys) {
    res[String(item.operation)] = share;
  }
  send(PUSH.GTO_RES, res);
}

/**
 * Same gate as admission.queueStart: humans unlimited; all-bot OK when robots on.
 */
function holdemStartReady(table: HoldemTable): boolean {
  const botsOn = seatRobotsEnabled(table);
  const ready = seated(table).filter((m) => botsOn || !m.bot);
  if (ready.length < gameConfig.minPeople) return false;
  if (botsOn) return true;
  return ready.some((m) => !m.bot) || Number(table.roomType) === 101;
}

function maybeQueueStart(table: HoldemTable) {
  if (table.phase === "idle" && holdemStartReady(table)) {
    table.phase = "starting";
    table.startAt = Date.now() + gameConfig.startDelayMs;
  }
}

function seated(table: HoldemTable) {
  return table.members.filter(
    (m) => m.point > 0 && (Number(table.playMode) !== 9 || m.point >= table.aofBet),
  );
}

export function tickTexas(io: HoldemIO, table: HoldemTable, now = Date.now()) {
  if (table.phase === "starting" && now >= table.startAt) {
    return beginHand(io, table);
  }
  return tickPlaying(io, table, now);
}

export function tickPlaying(io: HoldemIO, room: HoldemTable, now = Date.now()) {
  if (room.phase !== "playing" || !room.hand) {
    return;
  }
  if (room.hand.controlTask) return room.hand.controlTask;
  const table = room as PlayingHoldemTable;
  if (table.hand.street === "BET_TURN" && table.hand.insurance?.announced && table.hand.insurance.offers.size) {
    const insurance = table.hand.insurance;
    if (now < table.hand.deadline) return;
    for (const uid of insurance.offers.keys()) insurance.resolved.add(uid);
    return nextStreet(io, table);
  }
  if (table.hand.aof) {
    return tickAof(io, table, now);
  }
  if (table.hand.advanceStreetAfterDeparture) {
    delete table.hand.advanceStreetAfterDeparture;
    return nextStreet(io, table);
  }
  const actor = currentActor(table);
  if (!actor) {
    return;
  }
  let botAction: void | Promise<void> = undefined;
  if (
    robot.tickBot(table, actor, now, (uid, operation, data) => {
      botAction = applyAction(io, table, uid, operation, data);
    })
  )
    return botAction;
  if (now >= table.hand.deadline) {
    const canCheck = actor.streetBet >= table.hand.currentBet &&
      !missedOfflineTurn(actor, table.hand.deadline);
    return applyAction(io, table, actor.uid, canCheck ? OP.PASS : OP.ABANDON, 0);
  }
}

export function onTexasAction(
  io: HoldemIO,
  room: HoldemTable,
  session: HoldemSession,
  body: HoldemActionRequest,
) {
  if (room.phase !== "playing" || !room.hand) {
    return;
  }
  if (room.hand.controlTask) return room.hand.controlTask;
  const table = room as PlayingHoldemTable;
  if (
    table.hand.aof ||
    (table.hand.street === "BET_TURN" && table.hand.insurance?.offers.size) ||
    table.closing ||
    table.hand.settled ||
    !["BET_PERFLOP", "BET_FLOP", "BET_TURN", "BET_RIVER"].includes(table.hand.street) ||
    !beforeWagerDeadline(table.hand.deadline)
  )
    return;
  const uid = Number(session.userId);
  if (body?.uid != null && Number(body.uid) !== uid) return;
  return applyAction(io, table, uid, Number(body?.operation), body?.operationData);
}

export function onHandCardReq(send: HoldemSend, table: HoldemTable, session: HoldemSession) {
  const player = table.members.find((member) => Number(member.uid) === Number(session.userId));
  // The original client requests its own holes when its delayed turn starts.
  // Ignore any caller-supplied uid and never broadcast this response.
  send(PUSH.DZPK_HAND_CARD_RES, {
    handCard: table.hand && player?.hole?.length === 2 ? player.hole.slice() : [-1, -1],
    commonCard: table.hand?.board?.slice() || [],
  });
}

export function onShowCardReq(
  send: HoldemSend,
  table: HoldemTable,
  session: HoldemSession,
  body: HoldemShowRequest,
) {
  const player = table.members.find((member) => Number(member.uid) === Number(session.userId));
  const card = body.card;
  const valid =
    table.phase === "playing" &&
    table.hand &&
    !table.forceShowCard &&
    typeof card === "number" &&
    Number.isInteger(card) &&
    player?.hole?.includes(card) &&
    typeof body.isShow === "boolean";
  if (valid) {
    const selected = new Set(player!.selectedShowCards || []);
    if (body.isShow) selected.add(card);
    else selected.delete(card);
    player!.selectedShowCards = [...selected];
  }
  // Selection is private until settlement, matching the original card icon.
  send(PUSH.DZPK_SHOW_CARD_RES, {
    result: valid ? 0 : 1,
    card: Number.isInteger(card) ? card : -1,
    isShow: valid ? body.isShow : false,
  });
}

// Physical deal after the hole cards; each null is a burn card and never public.
const boardDeal = [null, "flop", "flop", "flop", null, "turn", null, "river"] as const;

export function beginHand(io: HoldemIO, table: HoldemTable) {
  if (lifecycle.isExpired(table)) return;
  // The same seats receive all round fields below before any wager.
  const players = seated(table) as HoldemPlayer[];
  if (players.length < 2) {
    table.phase = "idle";
    return;
  }
  const startTime = Date.now();
  const aof = Number(table.playMode) === 9;
  if (aof)
    assertHoldemPlayable(
      {
        ...table.cfg,
        play_mode: 9,
        aof_bet: table.aofBet,
        initial_bet: table.initialBet,
        carry_min: table.carryMin,
      },
      table.roomType,
    );
  const handRules = aof
    ? { aof: true, critical: false, playMode: 9, initialBet: 0, aofBet: table.aofBet }
    : nextHandRules(table, startTime);
  table.phase = "playing";
  table.roomState = 2;
  table.currentInning += 1;
  players.sort((a, b) => a.pos! - b.pos!);
  table.dealerPos = (table.dealerPos + 1) % players.length;
  const dealer = players[table.dealerPos];
  const sb = players.length === 2 ? dealer : players[(table.dealerPos + 1) % players.length];
  const bb =
    players.length === 2
      ? players[(table.dealerPos + 1) % players.length]
      : players[(table.dealerPos + 2) % players.length];
  const utg = players[(players.indexOf(bb) + 1) % players.length];
  const handPositions = positionNames(players.length);
  for (let index = 0; index < players.length; index += 1) {
    const player = players[(table.dealerPos + index) % players.length];
    player.posName = handPositions[index];
  }
  for (const m of table.members) {
    m.dealer = m.uid === dealer.uid;
    m.folded = false;
    m.allIn = false;
    m.hole = [];
    m.streetBet = 0;
    m.totalBet = 0;
    m.lastOperation = 0;
    m.openingPoint = m.point;
    m.selectedShowCards = [];
  }
  const { deck, cutCardIndex } = shuffleAndCut(makeDeck());
  table.hand = {
    ...handRules,
    startTime,
    deck,
    cutCardIndex,
    deckPos: 0,
    board: [],
    street: "BET_PERFLOP",
    pot: 0,
    currentBet: handRules.critical ? 0 : table.bigBlind,
    minRaise: table.bigBlind,
    actorUid: utg.uid,
    lastRaiseUid: bb.uid,
    acted: new Set(),
    deadline: startTime + table.config.betTime * 1000,
    smallBlindId: sb.uid,
    bigBlindId: bb.uid,
    bankerId: dealer.uid,
    underTheGunUid: utg.uid,
    replayActions: [],
    replayEvents: [],
    participants: players.slice(),
  };
  const active = table as PlayingHoldemTable;
  features.beginHandStats(table, players);
  io.broadcast(PUSH.NIUNIU_CURRENT_INNING_BEGIN_INFO, {
    currentInning: table.currentInning,
    uidList: players.map((p) => p.uid),
    startTime,
    playMode: handRules.playMode,
    smallBlind: table.smallBlind,
    bigBlind: table.bigBlind,
    initialBet: handRules.initialBet,
  });
  io.broadcast(PUSH.DZPK_ZHUANG_PUSH, {
    bankerId: dealer.uid,
    smallBlindId: sb.uid,
    bigBlindId: bb.uid,
    straddleUid: 0,
    underTheGunUid: utg.uid,
  });
  io.broadcast(PUSH.QIPAI_RESULT, cutCardIndex);
  io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, aof ? "BET_PERFLOP" : "BET_FRONT");
  if (aof) {
    table.hand.actorUid = 0;
    table.hand.currentBet = 0;
    for (const player of players) {
      if (!payTo(player, table.hand, table.hand.aofBet!))
        throw new Error("AOF fixed wager could not be funded");
      player.allIn = player.point === 0;
      player.lastOperation = player.point === 0 ? OP.ALL_IN : OP.BET;
      recordReplayAction(
        active,
        player,
        player.lastOperation,
        table.hand.aofBet!,
        REPLAY_GAME_STATE.BET_PERFLOP,
      );
      pushAction(io, table, player, player.lastOperation, table.hand.aofBet!);
    }
  } else
    for (const player of players) {
      postInitialBet(io, active, player, handRules.initialBet!);
    }
  if (!handRules.critical && !aof) {
    io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "BET_BLIND");
    postBlind(io, active, sb, table.smallBlind, OP.BLIND);
    postBlind(io, active, bb, table.bigBlind, OP.BLIND);
  }
  // Memory deal + soft multi-try BEFORE any deal animation. Must not throw or
  // stall long enough to skip DZPK_DEAL_DI_PUSH (client would see no holes).
  dealHoldemInitialHoles(active, deck);
  ensureHoldemDealControllable(io, active);
  try {
    fair.beginFairHand(io, table, players, 2, boardDeal, { persist: false });
  } catch (error) {
    (io as HoldemIO & { log?: { error?(...a: unknown[]): void } }).log?.error?.(
      "Holdem local fair begin failed; continuing hole push",
      table.roomId,
      error,
    );
  }
  io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "DEAL_PERFLOP");
  io.forEachPlayer!((session: HoldemSession) => {
    io.send!(
      session.ws,
      PUSH.DZPK_DEAL_DI_PUSH,
      players.map((p) => ({
        uid: p.uid,
        cardList: session.userId === p.uid ? p.hole : [-1, -1],
      })),
    );
    const self = players.find((p) => p.uid === session.userId);
    if (self) {
      io.send!(session.ws, PUSH.DZPK_CARDTYPE_PUSH, holeType(self.hole));
    }
  });
  table.hand.street = "BET_PERFLOP";
  if (aof) {
    table.hand.aofNextAt = startTime + 1000;
    table.hand.deadline = table.hand.aofNextAt;
    return;
  }
  if (handRules.critical) {
    return nextStreet(io, active);
  }
  io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "BET_PERFLOP");
  return promptActor(io, active);
}

function tickAof(io: HoldemIO, table: PlayingHoldemTable, now: number) {
  const hand = table.hand;
  if (now < hand.aofNextAt!) return;
  if (hand.board.length === 5) {
    return settle(io, table, live(table));
  }
  const count = hand.board.length === 0 ? 3 : 1;
  hand.deckPos++;
  for (let i = 0; i < count; i++) hand.board.push(hand.deck[hand.deckPos++]);
  const stage = hand.board.length === 3 ? "FLOP" : hand.board.length === 4 ? "TURN" : "RIVER";
  recordReplayDeal(hand, REPLAY_GAME_STATE[`DEAL_${stage}`]);
  io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "DEAL_" + stage);
  io.broadcast(
    stage === "FLOP"
      ? PUSH.DZPK_DEAL_FAN_PUSH
      : stage === "TURN"
        ? PUSH.DZPK_DEAL_ZHUANG_PUSH
        : PUSH.DZPK_DEAL_HE_PUSH,
    { cardList: stage === "FLOP" ? hand.board.slice() : [hand.board.at(-1)] },
  );
  hand.street = stage === "FLOP" ? "BET_FLOP" : stage === "TURN" ? "BET_TURN" : "BET_RIVER";
  io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, hand.street);
  io.broadcast(
    PUSH.DZPK_BIANCHI_PUSH,
    buildPots(hand.participants!).map((pot) => pot.amount),
  );
  hand.aofNextAt = now + 1000;
  hand.deadline = hand.aofNextAt;
}

function postInitialBet(
  io: HoldemIO,
  table: PlayingHoldemTable,
  player: HoldemPlayer,
  amount: number,
) {
  const pay = Math.min(player.point, amount);
  if (!Number.isSafeInteger(player.point) || player.point < 0)
    throw new Error("Invalid holdem bankroll");
  if (
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    !Number.isSafeInteger(pay) ||
    pay < 0 ||
    pay > player.point ||
    !Number.isSafeInteger(player.totalBet + pay) ||
    !Number.isSafeInteger(table.hand.pot + pay)
  )
    throw new Error("Invalid forced holdem wager");
  player.point -= pay;
  player.totalBet += pay;
  player.lastOperation = OP.PER;
  if (player.point === 0) {
    player.allIn = true;
  }
  table.hand.pot += pay;
  recordReplayAction(table, player, OP.PER, pay, REPLAY_GAME_STATE.BET_FRONT);
  pushAction(io, table, player, OP.PER, pay);
}

function postBlind(
  io: HoldemIO,
  table: PlayingHoldemTable,
  player: HoldemPlayer,
  amount: number,
  operation: number,
) {
  const pay = Math.min(player.point, amount);
  if (!Number.isSafeInteger(player.point) || player.point < 0)
    throw new Error("Invalid holdem bankroll");
  if (
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    !Number.isSafeInteger(pay) ||
    pay < 0 ||
    pay > player.point ||
    !Number.isSafeInteger(player.totalBet + pay) ||
    !Number.isSafeInteger(table.hand.pot + pay)
  )
    throw new Error("Invalid holdem blind");
  player.point -= pay;
  player.streetBet += pay;
  player.totalBet += pay;
  player.lastOperation = operation;
  if (player.point === 0) {
    player.allIn = true;
  }
  table.hand.pot += pay;
  recordReplayAction(table, player, operation, pay, REPLAY_GAME_STATE.BET_BLIND);
  pushAction(io, table, player, operation, pay);
}

function holeType(hole: number[]) {
  const pair = rankPair(hole);
  return {
    pokerEnumList: hole.map(cardName),
    handCardList: hole,
    cardTypeId: pair ? 2 : 1,
  };
}

function rankPair(hole: number[]) {
  return hole[0] % 13 === hole[1] % 13;
}

function currentActor(table: PlayingHoldemTable) {
  return table.members.find((m) => m.uid === table.hand.actorUid) || null;
}

function live(table: PlayingHoldemTable) {
  return table.members.filter((m) => !m.folded && m.hole?.length);
}

function canAct(m: HoldemPlayer) {
  return !m.folded && !m.allIn && m.point > 0;
}

function announceInsurance(io: HoldemIO, table: PlayingHoldemTable): void {
  const hand = table.hand;
  if (
    hand.insurance?.announced ||
    Number(table.roomType) !== 19 ||
    [8, 9].includes(Number(table.playMode)) ||
    hand.street !== "BET_TURN" ||
    hand.board.length !== 4
  )
    return;
  const players = live(table);
  if (players.length < 2) return;
  const known = new Set<number>(hand.board);
  for (const player of players) for (const card of player.hole) known.add(card);
  const remaining = Array.from({ length: 52 }, (_, card) => card).filter(
    (card) => !known.has(card),
  );
  const offers = new Map<
    number,
    { outs: number[]; odds: number; fullPool: number; baoBen: number }
  >();
  for (const player of players) {
    // Insurance is a player decision. Robots do not have a client panel and
    // must never hold the street open until the insurance timeout.
    if (player.bot) continue;
    const current = evaluate7([...player.hole, ...hand.board]);
    if (!current) continue;
    const opponents = players.filter((other) => other.uid !== player.uid);
    const ahead = opponents.some((other) => {
      const rank = evaluate7([...other.hole, ...hand.board]);
      return rank && compareRank(rank, current) > 0;
    });
    if (!ahead) continue;
    const outs = remaining.filter((card) => {
      const own = evaluate7([...player.hole, ...hand.board, card]);
      return Boolean(
        own &&
        opponents.every((other) => {
          const rank = evaluate7([...other.hole, ...hand.board, card]);
          return rank && compareRank(own, rank) > 0;
        }),
      );
    });
    if (!outs.length) continue;
    const odds = (remaining.length - outs.length) / outs.length;
    const fullPool = Math.max(1, Math.ceil(hand.pot / odds));
    offers.set(player.uid, {
      outs,
      odds,
      fullPool,
      baoBen: Math.max(1, Math.ceil(player.totalBet / odds)),
    });
  }
  hand.insurance = { offers, purchases: new Map(), resolved: new Set(), announced: true };
  if (!offers.size) return;
  hand.deadline = Date.now() + 25_000;
  io.broadcast(PUSH.DZPK_PUSH_INSURANCE_HIT_POOL_MSG, { pools: {}, state: 0 });
  for (const player of players) {
    const offer = offers.get(player.uid);
    if (!offer || !io.sendUser) continue;
    sendInsuranceOffer((id, body) => io.sendUser!(player.uid, id, body), table, player);
  }
}

function sendInsuranceOffer(send: HoldemSend, table: PlayingHoldemTable, player: HoldemPlayer) {
  const hand = table.hand;
  const offer = hand.insurance?.offers.get(player.uid);
  if (!offer || hand.insurance?.resolved.has(player.uid) || hand.deadline <= Date.now()) return;
  const players = live(table);
  const known = new Set([...hand.board, ...players.flatMap((m) => m.hole)]);
  const remaining = Array.from({ length: 52 }, (_, card) => card).filter((card) => !known.has(card));
  send(PUSH.DZPK_PUSH_INSURANCE_TIPS_MSG, {
    uid: player.uid,
    outs: offer.outs.length,
    commonPokerList: [...hand.board, -1],
    poolTipsList: [
      {
        outCardsList: offer.outs,
        odds: Math.round(offer.odds * 100),
        pot: hand.pot,
        totalPot: hand.pot,
        bet: player.totalBet,
        baoBen: offer.baoBen,
        fullPool: offer.fullPool,
        minInsurance: 0,
        index: 1,
        insurePot: offer.fullPool,
        riverMinAmount: 0,
        forceAmount: 0,
        handCard: players.map((item) => ({
          uid: item.uid,
          nickName: String(item.name || item.uid),
          outsLen: remaining.filter((card) => {
            const own = evaluate7([...item.hole, ...hand.board, card]);
            return Boolean(
              own &&
              players
                .filter((other) => other.uid !== item.uid)
                .every((other) => {
                  const rank = evaluate7([...other.hole, ...hand.board, card]);
                  return rank && compareRank(own, rank) > 0;
                }),
            );
          }).length,
          handCard: item.uid === player.uid ? item.hole : [-1, -1],
        })),
      },
    ],
    opTime: 25,
    leftTime: Math.max(0, Math.ceil((hand.deadline - Date.now()) / 1000)),
    leftCardNum: remaining.length,
    stage: 1,
    switchOn: false,
    ratio: 0,
  });
}

export function onTexasInsurance(
  io: HoldemIO,
  room: HoldemTable,
  session: HoldemSession,
  body: HoldemInsuranceRequest,
): void {
  const table = room as PlayingHoldemTable;
  const hand = table.hand;
  const uid = Number(session.userId);
  const insurance = hand?.insurance;
  const offer = insurance?.offers.get(uid);
  const player = table.members.find((item) => item.uid === uid);
  if (
    !hand ||
    !insurance ||
    insurance.resolved.has(uid) ||
    !offer ||
    !player ||
    hand.street !== "BET_TURN" ||
    player.folded ||
    Date.now() >= hand.deadline
  )
    return;
  const cancel = body.cancel === true;
  if (cancel) {
    if (!insurance.purchases.has(uid))
      io.broadcast(PUSH.DZPK_PUSH_BUY_INSURANCE_MSG, { cancel: true, uid, amount: 0 });
    insurance.resolved.add(uid);
    if (insurance.resolved.size === insurance.offers.size) void nextStreet(io, table);
    return;
  }
  if (insurance.purchases.has(uid)) return;
  const amount = Number(body.amount);
  const mainPool = Number(body.mainPool);
  const mainIndex = Number(body.mainIndex);
  const sidePool = Number(body.sidePool || 0);
  const sideIndex = Number(body.sideIndex || 0);
  const poolAmountValid = mainPool === amount || mainPool === offer.fullPool;
  if (
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(mainPool) ||
    mainIndex !== 1 ||
    sideIndex !== 0 ||
    mainPool < 0 ||
    sidePool !== 0 ||
    !poolAmountValid ||
    amount > offer.fullPool ||
    amount > player.point
  )
    return;
  player.point -= amount;
  insurance.purchases.set(uid, { amount, odds: offer.odds, hit: false, profit: 0 });
  insurance.resolved.add(uid);
  io.broadcast(PUSH.DZPK_PUSH_BUY_INSURANCE_MSG, { cancel: false, uid, amount });
  if (insurance.resolved.size === insurance.offers.size) void nextStreet(io, table);
}

function applyAction(
  io: HoldemIO,
  table: PlayingHoldemTable,
  uid: number,
  operation: number,
  operationData: unknown,
  deferStreetAdvance = false,
): void | Promise<void> {
  if (table.hand?.controlTask) return table.hand.controlTask;
  const actor = currentActor(table);
  if (!actor || actor.uid !== uid || !canAct(actor)) {
    return;
  }
  const hand = table.hand;
  const streetBetBefore = actor.streetBet;
  const toCall = Math.max(0, hand.currentBet - actor.streetBet);
  let op = Number(operation);
  const amountOps = [
    OP.ALL_IN,
    OP.FOLLOW,
    OP.ADD,
    OP.BET,
    OP.POT_1,
    OP.POT_2,
    OP.POT_3,
    OP.POT_4,
    OP.POT_5,
    OP.CUSTOM_ADD,
  ];
  if (![OP.PASS, OP.ABANDON, ...amountOps].includes(op)) return;
  // FOLLOW/ALL_IN ignore client operationData for the debit (use toCall / stack).
  // The client still sends a display-unit follow amount (transformLmCoinTrue), which
  // is often a non-integer like 0.5 — validating it as score units silently no-ops.
  const scale = [OP.FOLLOW, OP.ALL_IN].includes(op) ? 1 : 100;
  const amount = operationData == null ? 0 : scoreAmount(operationData, scale);
  if (
    amountOps.includes(op) &&
    op !== OP.FOLLOW &&
    op !== OP.ALL_IN &&
    (!Number.isSafeInteger(amount) || amount > actor.streetBet + actor.point)
  ) {
    return;
  }
  if (op === OP.PASS && toCall > 0) {
    op = OP.POT_1;
  }
  if (op === OP.PASS) {
    actor.lastOperation = OP.PASS;
  } else if (op === OP.ABANDON) {
    actor.folded = true;
    actor.lastOperation = OP.ABANDON;
  } else if (op === OP.FOLLOW) {
    if (!payTo(actor, hand, toCall)) return;
    actor.lastOperation = actor.point === 0 ? OP.ALL_IN : OP.FOLLOW;
    if (actor.point === 0) {
      actor.allIn = true;
    }
  } else if (amountOps.includes(op) && op !== OP.FOLLOW) {
    const raiseTo =
      op === OP.ALL_IN ? actor.streetBet + actor.point : raiseAmount(table, actor, amount / 100);
    const pay = Math.min(actor.point, Math.max(0, raiseTo - actor.streetBet));
    if (!payTo(actor, hand, pay)) return;
    if (actor.streetBet > hand.currentBet) {
      hand.minRaise = actor.streetBet - hand.currentBet;
      hand.currentBet = actor.streetBet;
      hand.lastRaiseUid = actor.uid;
      hand.acted = new Set([actor.uid]);
    }
    actor.lastOperation = actor.point === 0 ? OP.ALL_IN : op;
    if (actor.point === 0) {
      actor.allIn = true;
    }
  } else {
    actor.lastOperation = op;
  }
  hand.acted.add(actor.uid);
  recordReplayAction(
    table,
    actor,
    actor.lastOperation,
    actor.streetBet - streetBetBefore,
    REPLAY_GAME_STATE[hand.street],
  );
  pushAction(io, table, actor, actor.lastOperation, actor.streetBet - streetBetBefore);
  const remaining = live(table);
  if (remaining.length === 1) {
    return settle(io, table, remaining);
  }
  if (streetClosed(table)) {
    if (deferStreetAdvance) {
      // The generic departure hook is synchronous. Let the next managed tick
      // advance the street instead of detaching a possible showdown promise.
      hand.actorUid = 0;
      hand.advanceStreetAfterDeparture = true;
      return;
    }
    return nextStreet(io, table);
  }
  hand.actorUid = nextActorUid(table, actor.uid);
  return promptActor(io, table);
}

function recordReplayAction(
  table: PlayingHoldemTable,
  player: HoldemPlayer,
  operation: number,
  bet: number,
  gameState: number,
) {
  const hand = table.hand;
  hand.replayActions ||= [];
  hand.replayEvents ||= [];
  const action = {
    replayOrder: hand.replayEvents.length,
    uid: player.uid,
    operate: operation,
    operationType: operation,
    isRaise:
      [3, 4, 5, 8, 12, 13, 14, 15].includes(operation) ||
      (operation === OP.ALL_IN &&
        player.streetBet >
          Math.max(
            0,
            ...(hand.participants || hand.statsPlayers || table.members)
              .filter((p) => p.uid !== player.uid)
              .map((p) => Number(p.streetBet) || 0),
          )),
    bet: Number(bet) || 0,
    currentBetScore: Number(bet) || 0,
    totalBetScore: Number(player.totalBet) || 0,
    pot: Number(hand.pot) || 0,
    gameState: Number(gameState) || 0,
    cards: [...(player.hole || []), ...hand.board],
  };
  hand.replayActions.push(action);
  hand.replayEvents.push(action);
}

function recordReplayDeal(hand: HoldemHand, gameState: number) {
  hand.replayEvents ||= [];
  hand.replayEvents.push({
    replayOrder: hand.replayEvents.length,
    uid: 0,
    operationType: 0,
    bet: 0,
    roundBetScore: 0,
    currentBetScore: 0,
    totalBetScore: 0,
    pot: Number(hand.pot) || 0,
    gameState,
    board: [...hand.board],
  });
}

function payTo(player: HoldemPlayer, hand: HoldemHand, amount: number) {
  if (!Number.isSafeInteger(amount) || amount < 0) return false;
  const pay = Math.min(player.point, Math.max(0, amount));
  if (pay === 0 && Number.isSafeInteger(amount) && amount >= 0) return true;
  if (!validWager(pay, player.point)) return false;
  if (
    !Number.isSafeInteger(player.totalBet + pay) ||
    !Number.isSafeInteger(player.streetBet + pay) ||
    !Number.isSafeInteger(hand.pot + pay)
  )
    return false;
  player.point -= pay;
  player.streetBet += pay;
  player.totalBet += pay;
  hand.pot += pay;
  return true;
}

function raiseAmount(table: PlayingHoldemTable, actor: HoldemPlayer, operationData: number) {
  const hand = table.hand;
  const data = Number(operationData ?? 0);
  const target = Math.round(data * 100);
  return Math.min(actor.streetBet + actor.point, Math.max(hand.currentBet + hand.minRaise, target));
}

function streetClosed(table: PlayingHoldemTable) {
  const actors = live(table).filter(canAct);
  if (!actors.length) {
    return true;
  }
  return actors.every((m) => m.streetBet === table.hand.currentBet && table.hand.acted.has(m.uid));
}

function nextActorUid(table: PlayingHoldemTable, fromUid: number) {
  const order = live(table).sort((a, b) => a.pos! - b.pos!);
  const idx = order.findIndex((m) => m.uid === fromUid);
  for (let i = 1; i <= order.length; i += 1) {
    const m = order[(idx + i) % order.length];
    if (canAct(m)) {
      return m.uid;
    }
  }
  return 0;
}

function firstActorUid(table: PlayingHoldemTable) {
  const order = live(table).sort((a, b) => a.pos! - b.pos!);
  const sb = order.find((m) => m.uid === table.hand.smallBlindId) || order[0];
  const idx = order.indexOf(sb);
  for (let i = 0; i < order.length; i += 1) {
    const m = order[(idx + i) % order.length];
    if (canAct(m)) {
      return m.uid;
    }
  }
  return 0;
}

function nextStreet(io: HoldemIO, table: PlayingHoldemTable): void | Promise<void> {
  const hand = table.hand;
  if (
    hand.street === "BET_TURN" &&
    Number(table.roomType) === 19 &&
    ![8, 9].includes(Number(table.playMode)) &&
    !hand.insurance?.announced
  ) {
    announceInsurance(io, table);
    if (hand.insurance?.offers.size) return;
  }
  for (const m of table.members) {
    m.streetBet = 0;
  }
  hand.currentBet = 0;
  hand.minRaise = table.bigBlind;
  hand.acted = new Set();
  const livePlayers = live(table);
  if (livePlayers.filter(canAct).length <= 1 && livePlayers.length > 1) {
    // Remaining board cards are published only after final proof is queued.
    return settle(io, table, livePlayers);
  }
  // No mid-street remaining reshuffle: opening fair (persist:false) stays aligned
  // with the natural deck until settle forceLose + final replace.
  if (hand.street === "BET_PERFLOP") {
    hand.deckPos += 1;
    hand.board.push(
      hand.deck[hand.deckPos],
      hand.deck[hand.deckPos + 1],
      hand.deck[hand.deckPos + 2],
    );
    hand.deckPos += 3;
    hand.street = "BET_FLOP";
    recordReplayDeal(hand, REPLAY_GAME_STATE.DEAL_FLOP);
    io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "DEAL_FLOP");
    io.broadcast(PUSH.DZPK_DEAL_FAN_PUSH, { cardList: hand.board.slice(0, 3) });
    io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "BET_FLOP");
  } else if (hand.street === "BET_FLOP") {
    hand.deckPos += 1;
    hand.board.push(hand.deck[hand.deckPos]);
    hand.deckPos += 1;
    hand.street = "BET_TURN";
    recordReplayDeal(hand, REPLAY_GAME_STATE.DEAL_TURN);
    io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "DEAL_TURN");
    io.broadcast(PUSH.DZPK_DEAL_ZHUANG_PUSH, { cardList: [hand.board[3]] });
    io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "BET_TURN");
  } else if (hand.street === "BET_TURN") {
    hand.deckPos += 1;
    hand.board.push(hand.deck[hand.deckPos]);
    hand.deckPos += 1;
    hand.street = "BET_RIVER";
    recordReplayDeal(hand, REPLAY_GAME_STATE.DEAL_RIVER);
    io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "DEAL_RIVER");
    io.broadcast(PUSH.DZPK_DEAL_HE_PUSH, { cardList: [hand.board[4]] });
    io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "BET_RIVER");
  } else {
    return settle(io, table, live(table));
  }
  io.broadcast(
    PUSH.DZPK_BIANCHI_PUSH,
    buildPots(hand.participants || hand.statsPlayers || table.members).map((pot) => pot.amount),
  );
  hand.actorUid = firstActorUid(table);
  return promptActor(io, table);
}

/** Advance board to river without broadcasting (fair commit must precede reveal). */
function advanceRemainingBoard(table: PlayingHoldemTable): {
  flop?: number[];
  turn?: number;
  river?: number;
} {
  const hand = table.hand;
  // Do not reshuffle remaining here — would desync opening fair / wipe forceLose slots.
  const dealt: { flop?: number[]; turn?: number; river?: number } = {};
  if (hand.board.length < 3) {
    hand.deckPos += 1;
    while (hand.board.length < 3) {
      hand.board.push(hand.deck[hand.deckPos]!);
      hand.deckPos += 1;
    }
    recordReplayDeal(hand, REPLAY_GAME_STATE.DEAL_FLOP);
    dealt.flop = hand.board.slice(0, 3);
  }
  if (hand.board.length < 4) {
    hand.deckPos += 1;
    hand.board.push(hand.deck[hand.deckPos]!);
    hand.deckPos += 1;
    recordReplayDeal(hand, REPLAY_GAME_STATE.DEAL_TURN);
    dealt.turn = hand.board[3];
  }
  if (hand.board.length < 5) {
    hand.deckPos += 1;
    hand.board.push(hand.deck[hand.deckPos]!);
    hand.deckPos += 1;
    recordReplayDeal(hand, REPLAY_GAME_STATE.DEAL_RIVER);
    dealt.river = hand.board[4];
  }
  return dealt;
}

function broadcastRemainingBoard(
  io: HoldemIO,
  dealt: { flop?: number[]; turn?: number; river?: number },
): void {
  if (dealt.flop) {
    io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "DEAL_FLOP");
    io.broadcast(PUSH.DZPK_DEAL_FAN_PUSH, { cardList: dealt.flop });
  }
  if (dealt.turn !== undefined) {
    io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "DEAL_TURN");
    io.broadcast(PUSH.DZPK_DEAL_ZHUANG_PUSH, { cardList: [dealt.turn] });
  }
  if (dealt.river !== undefined) {
    io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "DEAL_RIVER");
    io.broadcast(PUSH.DZPK_DEAL_HE_PUSH, { cardList: [dealt.river] });
  }
}

function dealRemaining(io: HoldemIO, table: PlayingHoldemTable) {
  broadcastRemainingBoard(io, advanceRemainingBoard(table));
}

function promptActor(io: HoldemIO, table: PlayingHoldemTable): void | Promise<void> {
  const actor = currentActor(table);
  if (!actor) {
    return nextStreet(io, table);
  }
  const { betTime } = table.config;
  table.hand.deadline = Date.now() + betTime * 1000;
  robot.scheduleTurn(table, actor);
  io.broadcast(PUSH.DZPK_OPERATION_PLAYER_PUSH, {
    uid: actor.uid,
    leftTime: betTime,
    buyDelayCount: 0,
    delayLeftCount: 0,
    isByDelay: false,
  });
  const operations = actionOptions(table, actor);
  // 3426 contains private controls. It must never be broadcast to the room:
  // observers do not have a seat, so the client cannot calculate their all-in
  // amount and will render NaN. Production IO supplies sendUser; a test/dummy
  // IO without it deliberately sends nothing.
  if (typeof io.sendUser === "function") {
    io.sendUser(actor.uid, PUSH.DZPK_OPERATION_PUSH, operations);
  }
}

function actionOptions(table: PlayingHoldemTable, actor: HoldemPlayer) {
  const toCall = Math.max(0, table.hand.currentBet - actor.streetBet);
  const point = Number(actor.point);
  const playerAmount = Number.isFinite(point) ? Math.max(0, point) : 0;
  const opts: Array<{
    operation: number;
    data: number;
    playerAmount: number;
    userData?: Record<string, unknown>;
  }> = [{ operation: OP.ABANDON, data: 0, playerAmount }];
  if (toCall === 0) {
    opts.push({ operation: OP.PASS, data: 0, playerAmount });
    opts.push({ operation: OP.BET, data: table.bigBlind, playerAmount });
  } else {
    opts.push({
      operation: OP.FOLLOW,
      data: Math.min(playerAmount, toCall),
      playerAmount,
    });
    const minRaiseTo = table.hand.currentBet + table.hand.minRaise;
    if (actor.streetBet + playerAmount > minRaiseTo) {
      opts.push({
        operation: OP.ADD,
        data: minRaiseTo,
        playerAmount,
      });
    }
  }
  opts.push({ operation: OP.ALL_IN, data: 0, playerAmount });
  // The client builds its shortcut amounts from these fields when CUSTOM_ADD
  // is present: pot is the current hand pot, and followTotalBet is this
  // player's amount to call. Keep the values in protocol score units.
  opts.push({
    operation: OP.CUSTOM_ADD,
    data: 0,
    playerAmount,
    userData: {
      bigBlind: table.bigBlind,
      pot: Number(table.hand?.pot) || 0,
      followTotalBet: toCall,
    },
  });
  return opts;
}

function pushAction(
  io: HoldemIO,
  table: HoldemTable,
  player: HoldemPlayer,
  operation: number,
  currentBetScore = 0,
) {
  io.broadcast(PUSH.DZPK_ACTION_BET_PUSH, {
    uid: player.uid,
    currentBetScore: Number(currentBetScore) || 0,
    totalBetScore: Number(player.totalBet) || 0,
    operation,
    point: Number(player.point) || 0,
    pot: Number(table.hand?.pot) || 0,
  });
}

export function pushPlayingSnapshot(send: HoldemSend, room: HoldemTable, session: HoldemSession) {
  if (room.phase !== "playing" || !room.hand) {
    return;
  }
  const table = room as PlayingHoldemTable;
  sendSnapshot(send, table, session);
}

// Only the joining client needs controls. Ordinary seat list refreshes also
// call pushPlayingSnapshot and must not reopen insurance or the action panel.
export function restoreControls(send: HoldemSend, room: HoldemTable, session: HoldemSession) {
  if (room.phase !== "playing" || !room.hand) return;
  const table = room as PlayingHoldemTable;
  const hand = table.hand;
  if (hand.controlTask || hand.settled || hand.aof || hand.advanceStreetAfterDeparture) return;
  const uid = Number(session.userId);
  if (hand.street === "BET_TURN" && hand.insurance?.offers.size) {
    const player = live(table).find((m) => m.uid === uid);
    if (player) sendInsuranceOffer(send, table, player);
    return;
  }
  const actor = currentActor(table);
  if (actor && actor.uid === uid && canAct(actor) && hand.deadline > Date.now()) {
    send(PUSH.DZPK_OPERATION_PLAYER_PUSH, {
      uid, leftTime: (hand.deadline - Date.now()) / 1000,
      buyDelayCount: 0, delayLeftCount: 0, isByDelay: false,
    });
    send(PUSH.DZPK_OPERATION_PUSH, actionOptions(table, actor));
  }
}

function sendSnapshot(send: HoldemSend, table: PlayingHoldemTable, session: HoldemSession) {
  const hand = table.hand;
  send(PUSH.NIUNIU_INNING_BEGIN_INFO, {
    playMode: hand.playMode ?? 0,
    initialBet: hand.initialBet ?? table.initialBet ?? table.bigBlind,
    smallBlind: table.smallBlind,
    bigBlind: table.bigBlind,
    gameState: hand.street,
    gameStateStartTime: hand.aof ? hand.startTime :
      Math.max(hand.startTime, hand.deadline -
        (hand.street === "BET_TURN" && hand.insurance?.offers.size ? 25000 : table.config.betTime * 1000)),
    pot: hand.pot,
    uidList: live(table).map((m) => m.uid),
    currentOperatorId: hand.actorUid,
    leftTime: Math.max(0, Math.ceil((hand.deadline - Date.now()) / 1000)),
    currentInning: table.currentInning,
    flopPokerList: hand.board.slice(0, 3),
    turnPoker: hand.board[3] ?? -1,
    riverPoker: hand.board[4] ?? -1,
    roundBetMap: Object.fromEntries(table.members.map((m) => [m.uid, Number(m.streetBet) || 0])),
    sidePotList: buildPots(hand.participants || hand.statsPlayers || table.members).map(
      (pot) => pot.amount,
    ),
    memberDeskInfos: table.members.map((m) => ({
      state: m.folded ? 3 : 1,
      xiaZhuData: m.totalBet,
      banker: m.dealer,
      lastOperation: m.lastOperation,
      pos: m.pos,
      uid: m.uid,
      handPais: Number(session.userId) === Number(m.uid) ? m.hole || [] : [-1, -1],
      showCards:
        Number(session.userId) === Number(m.uid)
          ? (m.hole || []).map((card) => (m.selectedShowCards?.includes(card) ? card : -1))
          : [-1, -1],
    })),
  });
}

/** Sync live holes into deck, then replace local fair with the final commitment. */
function commitFinalFairHand(io: HoldemIO, table: PlayingHoldemTable): void {
  const hand = table.hand;
  if (!hand) return;
  const players =
    hand.participants || hand.statsPlayers || table.members.filter((m) => m.hole?.length);
  // Incomplete test/legacy hands may omit deck; never throw during settle.
  if (!Array.isArray(hand.deck)) hand.deck = [];
  const need = Math.max(52, players.length * 2 + (hand.board?.length || 0) + 8);
  while (hand.deck.length < need) hand.deck.push(-1);
  for (let i = 0; i < players.length; i += 1) {
    const hole = players[i]!.hole;
    if (!Array.isArray(hole)) continue;
    for (let j = 0; j < hole.length; j += 1) hand.deck[i * 2 + j] = hole[j]!;
  }
  fair.beginFairHand(io, table, players, 2, boardDeal, { replace: true, persist: true });
}

function finishSettle(io: HoldemIO, table: PlayingHoldemTable, contenders: HoldemPlayer[]) {
  const hand = table.hand;
  // All-in runout: advance board in memory first, persist fair, THEN broadcast
  // remaining streets — never reveal board before the final commitment.
  const pendingBoard =
    hand.board.length < 5 && live(table).length > 1 ? advanceRemainingBoard(table) : {};
  commitFinalFairHand(io, table);
  broadcastRemainingBoard(io, pendingBoard);
  io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "SETTLE");
  const active = contenders.filter((m) => !m.folded);
  const ranked = active.map((m) => ({
    member: m,
    eval:
      hand.board.length === 5
        ? evaluate7([...m.hole, ...hand.board])!
        : { cardTypeId: 1, key: [0], pokerEnumList: m.hole.map(cardName), best5: m.hole },
  }));
  ranked.sort((a, b) => compareRank(b.eval, a.eval));
  const participants =
    hand.participants || hand.statsPlayers || table.members.filter((m) => m.hole?.length);
  const awards = awardPots(participants, ranked, hand.bankerId, compareRank);
  io.broadcast(
    PUSH.DZPK_BIANCHI_PUSH,
    awards.pots.map((pot) => pot.amount),
  );
  const insuranceResults = new Map<number, { bet: number; profit: number; hit: boolean }>();
  const results: HoldemResult[] = participants.map((m) => {
    const row = ranked.find((r) => r.member.uid === m.uid);
    const won = awards.winners.has(m.uid);
    const payout = awards.payout.get(m.uid) || 0;
    const payment = holdemSettlement(table, m, payout, hand.insurance, hand.board[4]);
    const purchase = hand.insurance?.purchases.get(m.uid);
    if (purchase) {
      purchase.hit = payment.hit;
      purchase.profit = payment.profit;
      insuranceResults.set(m.uid, { bet: payment.bet, hit: payment.hit, profit: payment.profit });
    }
    m.point += payment.payout;
    const evals = row?.eval;
    // Uncontested pots require no showdown. Folded holes must stay private
    // through every field, including the nested cardTypeInfo fallback.
    const reveal =
      hand.aof ||
      table.forceShowCard ||
      (active.length > 1 && !m.folded) ||
      m.selectedShowCards?.length === 2;
    const shownEval =
      reveal && hand.board.length === 5 ? evals || evaluate7([...m.hole, ...hand.board]) : null;
    return {
      xiaZhuData: m.totalBet + payment.bet,
      tax: payment.tax,
      ...(shownEval
        ? {
            cardTypeInfo: {
              pokerEnumList: shownEval.pokerEnumList,
              handCardList: shownEval.best5,
              cardTypeId: shownEval.cardTypeId,
            },
          }
        : {}),
      cardTypeId: shownEval?.cardTypeId || 0,
      insuranceBet: payment.bet,
      insuranceProfit: payment.profit,
      isWin: won,
      uid: m.uid,
      score: payment.score,
      point: m.point,
      handPais: shownEval ? shownEval.best5 : [],
      showCards: reveal
        ? m.hole.slice()
        : m.selectedShowCards?.length
          ? m.hole.map((card) => (m.selectedShowCards!.includes(card) ? card : -1))
          : [],
      pos: m.pos,
    };
  });
  if (insuranceResults.size) {
    io.broadcast(PUSH.DZPK_PUSH_INSURANCE_HIT_POOL_MSG, {
      pools: Object.fromEntries(
        [...insuranceResults.entries()].map(([uid, result]) => [
          uid,
          result.hit ? [hand.board[4]] : [],
        ]),
      ),
      state: 1,
    });
    for (const [uid, result] of insuranceResults)
      io.broadcast(PUSH.DZPK_PUSH_BUY_INSURANCE_SETTLE_MSG, { uid, score: result.profit });
  }
  if (!table.mtt && Number(table.roomType) !== 101) recordRoomHistory(table, hand, results);
  const revealed = results.filter((result) => result.showCards.length === 2);
  if (revealed.length) {
    if (table.forceShowCard && !hand.aof) {
      io.broadcast(
        PUSH.DZPK_PLAYER_DIPAI_PUSH,
        revealed.map((result) => ({
          uid: result.uid,
          cardList: result.showCards,
          pos: result.pos,
        })),
      );
    } else {
      for (const result of revealed)
        io.broadcast(PUSH.DZPK_ACTION_SHOWCARD_PUSH, {
          uid: result.uid,
          cardList: result.showCards,
          pos: result.pos,
          ...(hand.aof
            ? { holeCardList: result.showCards, cardTypeInfo: result.cardTypeInfo }
            : {}),
        });
    }
  }
  features.finishHandStats(table, results);
  fair.finishFairHand(table, results);
  io.broadcast(PUSH.DZPK_INNING_RESULT_PUSH, results);
  features.pushRanking({ table, io });
  // ROOM_INFO is wired to the client's room-login handler, which stops all
  // running actions and resets the table. The result payload already carries
  // each player's new point, so do not interrupt the settlement animation.
  (table as HoldemTable).hand = null;
  // All-bot OK: keep dealing without control. Human+bots also continue.
  if (holdemStartReady(table)) {
    table.phase = "starting";
    table.startAt = Date.now() + gameConfig.nextHandDelayMs;
  } else {
    table.phase = "idle";
    table.startAt = 0;
  }
}

function holdemLotteryMayFinish(table: PlayingHoldemTable): boolean {
  const hand = table.hand;
  if (!hand) return false;
  if (holdemHumanNetWin(table) <= 0) return true;
  return hand.seatReserveOutcome != null;
}

export function settle(
  io: HoldemIO,
  table: PlayingHoldemTable,
  contenders: HoldemPlayer[],
): void | Promise<void> {
  const hand = table.hand;
  if (!hand || hand.settled) return;
  if (hand.controlTask) return hand.controlTask;

  // Uncontested pot (everyone else folded): no showdown card rewrite — settle
  // synchronously so leave/releaseCarry in the same wallet tx sees settlement.
  const liveContenders = contenders.filter((m) => !m.folded);
  const uncontested = liveContenders.length <= 1;

  const wallet = walletOf(io);
  if (!uncontested && usesLottery(wallet, table as never) && hasShowdownHuman(table)) {
    // Product: PrePay natural → on fail rewrite unrevealed holes/board → commit fair.
    // No mid-hand deck reshuffle (keeps opening fair consistent until settle replace).
    const task = (async () => {
      try {
        await ensureHoldemReservedOrForceLose(io, table);
      } catch (error) {
        (io as HoldemIO & { log?: { error?(...args: unknown[]): void } }).log?.error?.(
          "Holdem seat PrePay path failed; holding hand without settle",
          error,
        );
        if (table.hand) table.hand.controlTask = null;
        throw error;
      }
      try {
        if (!table.hand || table.hand.settled) return;
        if (!holdemLotteryMayFinish(table)) {
          (io as HoldemIO & { log?: { error?(...args: unknown[]): void } }).log?.error?.(
            "Holdem PrePay refused and forceLose failed; keeping hand (no duplicate PrePay, no next hand)",
            table.roomId,
            table.currentInning,
          );
          throw Object.assign(new Error("INSUFFICIENT_POOL"), {
            code: "INSUFFICIENT_POOL",
            reason: "INSUFFICIENT_POOL",
          });
        }
        finishSettle(io, table, contenders);
      } finally {
        if (table.hand) table.hand.controlTask = null;
      }
    })();
    hand.controlTask = task;
    return task;
  }
  finishSettle(io, table, contenders);
}

export function foldIfPlaying(io: HoldemIO, table: HoldemTable, uid: number | undefined) {
  if (table.hand?.aof) return;
  if (table.hand?.controlTask) return table.hand.controlTask;
  const member = table.members.find((m) => m.uid === uid);
  if (!member || table.phase !== "playing" || !table.hand || member.folded) {
    return;
  }
  const active = table as PlayingHoldemTable;
  if (table.hand.actorUid === uid) {
    applyAction(io, active, uid, OP.ABANDON, 0, true);
    return;
  }
  member.folded = true;
  member.lastOperation = OP.ABANDON;
  const remaining = live(active);
  if (remaining.length === 1) {
    settle(io, active, remaining);
  }
}

export function onTexasStandup(io: HoldemIO, table: HoldemTable, session: HoldemSession) {
  const uid = session.userId;
  const member = table.members.find((m) => m.uid === uid);
  if (!member) {
    return 0;
  }
  foldIfPlaying(io, table, uid);
  const cash = member.point || 0;
  table.members = table.members.filter((m) => m.uid !== uid);
  io.broadcast(PUSH.USER_STANDUP_ROOM, uid);
  io.broadcast(PUSH.USER_LEVEL_ROOM, { roomId: table.roomId, uid, type: 1 });
  io.broadcast(PUSH.ROOM_INFO, texasRoomInfo(table));
  return cash;
}
