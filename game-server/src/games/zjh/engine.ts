import { missedOfflineTurn } from "../../core/seat/reconnect";
import { roomFee } from "../../core/seat/room-fee";
import type {
  ZjhTable,
  ZjhSeat,
  ZjhPlayer,
  ZjhSession,
  ZjhIO,
  ZjhOption,
  ZjhActionRequest,
  ZjhShowRequest,
  ZjhSettlement,
  ZjhHistoryRequest,
  ZjhHistoryPayload,
  ZjhHistoryDetail,
} from "./types";
import type { GameSend } from "../../core/game-types";
import { makeDeck, shuffleAndCut } from "../../core/cards/deck";
import * as history from "./room-history";

import { scoreAmount, validWager, beforeWagerDeadline } from "../../core/wager";
import gameConfig, { roomRules } from "./config";
import { compareWithSuit as compare3, evaluate3 } from "./hand";
import { ZJH_OP as OP, ZJH_PUSH as MSG } from "./messages";
import { PUSH } from "../../messages";
import { userInfoOf, memberListSeats } from "../../core/room/member";
import * as robot from "./robot";
import * as features from "../../core/room/features";
import * as fair from "../../core/fair/fair-code";
import * as lifecycle from "../../core/room/lifecycle";
import { awardPots } from "../holdem/pots";
import { usesLottery } from "../../core/hundred/finance";
import { walletOf } from "../../wallet/index";
import {
  dealZjhInitialHoles,
  ensureZjhDealControllable,
  ensureZjhReservedOrForceLose,
  hasLiveHuman,
  humanNetWin,
} from "../../core/control/seat/zjh-control";
export const { botChoose } = robot;
const hidden = () => [-1, -1, -1];

// Partial-open games expose only the owner's initial one/two cards. The
// remaining cards stay secret until LOOK; other players still see three backs.
function ownerCards(table: ZjhTable, player: ZjhPlayer | undefined): number[] {
  if (!player) return hidden();
  const count =
    player.looked || player.publicCards
      ? 3
      : table.playMode === 2
        ? 2
        : table.playMode === 5
          ? 1
          : 0;
  return player.hole.map((card, index) => (index < count ? card : -1));
}

export function ctjhParams(table: ZjhTable) {
  const rules = roomRules(table.cfg, table);
  const gameTime: number = lifecycle.ROOM_LIFETIME_SECONDS;
  return {
    ante: table.ante,
    initialBet: table.ante,
    smallBlind: 0,
    bigBlind: 0,
    allInRepetCard: false,
    delayLook: false,
    openInsurance: false,
    openMen: false,
    forceShowCard: table.forceShowCard,
    forceShowType: table.forceShowType ?? 1,
    compareRule: 1,
    maxRounds: table.maxRounds,
    maxSingleBet: 0,
    mustMenRound: 0,
    compareRound: 0,
    compareTime: 2,
    allowCompareMen: false,
    jinHuaTime: 0,
    baoZiTime: 0,
    criticalFlag: false,
    criticalAnte: 0,
    carryMin: table.carryMin,
    carryMax: -1,
    carryDefault: table.carryMin,
    betTime: table.betTime,
    gameTime,
    gameName: table.cfg?.name || gameConfig.name,
    gameStartNum: rules.gameStartNum,
    observed: true,
    randomSit: rules.randomSit,
    openAuditCarry: false,
    banTalk: rules.banTalk,
    banEmulator: rules.banEmulator,
    taxType: rules.taxType,
    taxPercent: rules.taxPercent,
    maxTax: rules.maxTax,
    openTaxNoLimit: true,
  };
}

export function zjhConf(table: ZjhTable) {
  return {
    roomType: gameConfig.confRoomType,
    ctjhParams: ctjhParams(table),
    minPeople: roomRules(table.cfg, table).gameStartNum,
    maxPeople: roomRules(table.cfg, table).maxPeople,
    playMode: table.playMode || 3,
    allowCarryOut: true,
    hundredSwitch: false,
    gameRoomConfigId: Number(table.cfg?.game_room_config_id || 2501),
    roomClassification: table.roomClassification || 2,
  };
}

export function extraRoomInfo(table: ZjhTable) {
  const rules = roomRules(table.cfg, table);
  const memberList = memberListSeats(table.members, rules.maxPeople);
  // 3260 subtracts this hand's xiaZhuData during original-client reconstruction.
  if (table.hand)
    for (const seat of memberList) {
      const player = participants(table).find((p) => p.uid === seat.uid);
      if (player) seat.point += player.totalBet;
    }
  return {
    ctjh: ctjhParams(table),
    playMode: table.playMode || 3,
    roomClassification: table.roomClassification || 2,
    delayLeftCount: 0,
    chatHistory: [],
    disusePoint: rules.disusePoint,
    memberList,
  };
}

const seated = (table: ZjhTable) => table.members.filter((m) => m.point > 0 && !m.carryDeadline);
export const participants = (table: ZjhTable) =>
  table.hand?.participants || table.hand?.statsPlayers || [];
const live = (table: ZjhTable) => participants(table).filter((m) => !m.folded);
const actorOf = (table: ZjhTable) => live(table).find((m) => m.uid === table.hand?.actorUid);
const sendUser = (io: ZjhIO, uid: number, id: number, data: unknown): void => {
  if (io.sendUser) io.sendUser(uid, id, data);
  else
    io.forEachPlayer?.((s) => {
      if (Number(s.userId) === Number(uid)) io.send!(s.ws, id, data);
    });
};

export function beginHand(io: ZjhIO, table: ZjhTable): void {
  if (table.hand || lifecycle.isExpired(table)) return;
  const seats = seated(table).sort((a, b) => a.pos - b.pos);
  if (seats.length < roomRules(table.cfg, table).gameStartNum) {
    table.phase = "idle";
    return;
  }
  const dealer = seats.find((p) => p.pos > table.dealerPos) || seats[0];
  table.dealerPos = dealer.pos;
  const first = seats.find((p) => p.pos > dealer.pos) || seats[0];
  table.phase = "playing";
  table.roomState = 2;
  table.currentInning += 1;
  const players: ZjhPlayer[] = seats.map((p) =>
    Object.assign(p, {
      dealer: p === dealer,
      folded: false,
      looked: false,
      hole: [] as number[],
      streetBet: 0,
      totalBet: 0,
      lastOperation: 0,
      openingPoint: p.point,
      selectedShow: [] as number[],
      followAlways: false,
      preFold: false,
      blindBet: 0,
      seenBet: 0,
      publicCards: false,
    }),
  );
  table.hand = {
    participants: players,
    ...shuffleAndCut(makeDeck()),
    deckPos: 0,
    pot: 0,
    currentBet: table.ante,
    round: 1,
    actorUid: first.uid,
    acted: new Set(),
    bankerId: dealer.uid,
    firstUid: first.uid,
    events: [],
    viewers: new Set([...players, ...(table.observers || [])].map((p) => Number(p.uid))),
  };
  features.beginHandStats(table, players);
  io.broadcast(PUSH.NIUNIU_CURRENT_INNING_BEGIN_INFO, {
    currentInning: table.currentInning,
    uidList: players.map((p) => p.uid),
    playMode: table.playMode,
    initialBet: table.ante,
    smallBlind: 0,
    bigBlind: 0,
  });
  // Fair commit is deferred until settle: PrePay may upgrade unrevealed bots.
  io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "BET_FRONT");
  for (const p of players) pay(io, table, p, OP.ANTE, Math.min(p.point, table.ante), 0);
  io.broadcast(MSG.ZHUANG, {
    bankerId: dealer.uid,
    bankerPos: dealer.pos,
    smallBlindId: 0,
    bigBlindId: 0,
    straddleUid: 0,
    underTheGunUid: first.uid,
  });
  io.broadcast(PUSH.QIPAI_RESULT, table.hand.cutCardIndex);
  io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "DEAL_PERFLOP");
  dealZjhInitialHoles(table, table.hand.deck);
  ensureZjhDealControllable(io, table);
  if (table.playMode === 2 || table.playMode === 5) {
    // A single broadcast would leak the owner's partially visible hand to
    // opponents and observers. Send exactly one recipient-specific deal.
    for (const uid of table.hand.viewers)
      sendUser(
        io,
        uid,
        MSG.DEAL_DI,
        players.map((p) => ({
          uid: p.uid,
          cardList: p.uid === uid ? ownerCards(table, p) : hidden(),
        })),
      );
  } else
    io.broadcast(
      MSG.DEAL_DI,
      players.map((p) => ({ uid: p.uid, cardList: hidden() })),
    );
  io.broadcast(MSG.ROUND_INFO, 1);
  io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "BET_PERFLOP");
  if (players.every((p) => p.point <= 0)) {
    // The opening wallet transaction still has to commit the antes. The next
    // managed tick sees no actor and owns the entire showdown.
    table.hand.actorUid = 0;
    return;
  }
  prompt(io, table);
}

export function callAmount(table: ZjhTable, player: ZjhPlayer): number {
  return table.hand!.currentBet * (player.looked ? 2 : 1);
}

export function actionOptions(table: ZjhTable, player: ZjhPlayer): ZjhOption[] {
  const score = callAmount(table, player);
  const rules = ctjhParams(table);
  const compareCost = score * rules.compareTime;
  const item = (operation: number, amount = 0, isEnable = true): ZjhOption => ({
    operation,
    data: { score: amount, isEnable },
  });
  const opts = [
    item(OP.FOLD),
    item(OP.CALL, score, player.point >= score),
    item(OP.RAISE, score * 2, player.point >= score * 2),
  ];
  if (!player.looked && table.hand!.round > rules.mustMenRound) opts.push(item(OP.LOOK));
  opts.push(
    item(
      OP.COMPARE,
      compareCost,
      player.looked &&
        validWager(compareCost, player.point) &&
        live(table).length > 1,
    ),
  );
  if (player.point < score) opts.push(item(OP.ALL_IN, player.point, player.point > 0));
  else opts.push(item(OP.FOLLOW_ALWAYS, score));
  return opts;
}

function turnPayload(table: ZjhTable) {
  return {
    uid: table.hand!.actorUid,
    leftTime: Math.max(0, (table.hand!.deadline! - Date.now()) / 1000),
    buyDelayCount: 0,
    delayLeftCount: 0,
    isByDelay: false,
  };
}

function preOptions(table: ZjhTable, p: ZjhPlayer | undefined): ZjhOption[] | null {
  // 3780 opens the waiting-player panel in the original client. Sending it
  // after 3726 to the actor overlays that panel on the actual action buttons.
  if (!p || p.uid === table.hand?.actorUid || p.folded || p.point <= 0) return null;
  return [
    { operation: OP.FOLLOW_ALWAYS, data: { score: 0, isEnable: Boolean(p.followAlways) } },
    { operation: OP.FOLD, data: { score: 0, isEnable: Boolean(p.preFold) } },
  ];
}

function pushPre(io: ZjhIO, table: ZjhTable, p: ZjhPlayer): void {
  const options = preOptions(table, p);
  if (options) sendUser(io, p.uid, MSG.PRE_OPERATION, options);
}

function prompt(io: ZjhIO, table: ZjhTable, resetClock = true): void | Promise<void> {
  const actor = actorOf(table);
  if (!actor || live(table).length < 2) return settle(io, table);
  if (actor.point <= 0) return nextActor(io, table, actor);
  if (resetClock) table.hand!.deadline = Date.now() + table.betTime * 1000;
  robot.scheduleTurn(table, actor);
  io.broadcast(MSG.OPERATION_PLAYER, turnPayload(table));
  sendUser(io, actor.uid, MSG.OPERATION, actionOptions(table, actor));
  for (const p of live(table)) pushPre(io, table, p);
}

function pushBet(
  io: ZjhIO,
  table: ZjhTable,
  p: ZjhPlayer,
  operation: number,
  amount: number,
  round = table.hand!.round,
): void {
  p.lastOperation = operation;
  const data = {
    uid: p.uid,
    currentBetScore: amount,
    totalBetScore: p.totalBet,
    totalBetScoreMen: p.blindBet || 0,
    totalBetScoreNotMen: p.seenBet || 0,
    operation,
    point: p.point,
    pot: table.hand!.pot,
  };
  io.broadcast(MSG.ACTION_BET, data);
  table.hand!.events ||= [];
  table.hand!.events.push({
    ...data,
    operationType: operation,
    currentRounds: round,
    gameState: round === 0 ? 1 : 4,
    bet: amount,
    roundBetScore: amount,
  });
}

function pay(
  io: ZjhIO,
  table: ZjhTable,
  p: ZjhPlayer,
  op: number,
  amount: number,
  round?: number,
): boolean {
  if (
    !validWager(amount, p.point) ||
    !Number.isSafeInteger(p.totalBet + amount) ||
    !Number.isSafeInteger(table.hand!.pot + amount)
  )
    return false;
  p.point -= amount;
  p.totalBet += amount;
  p.streetBet = amount;
  table.hand!.pot += amount;
  if (p.looked) p.seenBet = (p.seenBet || 0) + amount;
  else p.blindBet = (p.blindBet || 0) + amount;
  pushBet(io, table, p, op, amount, round);
  if (op === OP.ALL_IN && table.forceShowCard && ctjhParams(table).forceShowType === 2)
    revealCards(io, p);
  return true;
}

function revealCards(io: ZjhIO, player: ZjhPlayer): void {
  if (player.publicCards) return;
  player.publicCards = true;
  io.broadcast(MSG.SHOWCARD, {
    uid: player.uid,
    pos: player.pos,
    holeCardList: player.hole.slice(),
    cardTypeInfo: evaluate3(player.hole),
  });
}

function discard(io: ZjhIO, table: ZjhTable, player: ZjhPlayer, operation: number): void {
  player.folded = true;
  pushBet(io, table, player, operation, 0);
  if (table.forceShowCard && ctjhParams(table).forceShowType === 1) revealCards(io, player);
}

export function onZjhAction(
  io: ZjhIO,
  table: ZjhTable,
  session: ZjhSession,
  body: ZjhActionRequest,
): boolean | void | Promise<void> {
  if (
    table.closing ||
    table.hand?.settled ||
    table.hand?.controlTask ||
    table.hand?.advanceAfterDeparture !== undefined ||
    !beforeWagerDeadline(table.hand?.deadline)
  )
    return false;
  const uid = Number(session.userId);
  if (body.uid != null && Number(body.uid) !== uid) return;
  return applyAction(io, table, uid, Number(body.operation), body.operationData, body.targetUid);
}

function applyAction(
  io: ZjhIO,
  table: ZjhTable,
  uid: number,
  op: number,
  data?: unknown,
  targetUid?: unknown,
): boolean | void | Promise<void> {
  if (table.phase !== "playing" || !table.hand || table.hand.controlTask) return false;
  if (table.hand.comparisonPause) return false;
  const p = live(table).find((m) => m.uid === uid);
  if (!p || p.point <= 0) return false;
  if (op === OP.FOLLOW_ALWAYS) {
    p.followAlways = !p.followAlways;
    p.preFold = false;
    pushPre(io, table, p);
    return true;
  }
  if (op === OP.FOLD && uid !== table.hand.actorUid) {
    p.preFold = !p.preFold;
    p.followAlways = false;
    pushPre(io, table, p);
    return true;
  }
  if (op === OP.LOOK) {
    if (p.looked || table.hand.round <= ctjhParams(table).mustMenRound) return false;
    p.looked = true;
    pushBet(io, table, p, OP.LOOK, 0);
    sendUser(io, p.uid, MSG.SEE_CARD, {
      uid: p.uid,
      holeCardList: p.hole.slice(),
      cardTypeInfo: evaluate3(p.hole),
    });
    const looked = prompt(io, table, false);
    return looked ?? true;
  }
  if (uid !== table.hand.actorUid) return false;
  const option = actionOptions(table, p).find((o) => o.operation === op && o.data.isEnable);
  if (!option) return false;
  if ([OP.CALL, OP.RAISE, OP.COMPARE, OP.ALL_IN].includes(op)) {
    if (!validWager(option.data.score, p.point)) return false;
    if (
      data != null &&
      (!Number.isSafeInteger(scoreAmount(data, 100)) || scoreAmount(data, 100) > p.point)
    )
      return false;
  }
  if (op === OP.CALL || op === OP.RAISE) {
    if (
      data != null &&
      (!Number.isFinite(Number(data)) ||
        Math.abs(Number(data) * 100 - option.data.score) > 0.000001)
    )
      return false;
  }
  if (op === OP.FOLD) discard(io, table, p, op);
  else if (op === OP.COMPARE) {
    const target = live(table).find((m) => m.uid === Number(targetUid) && m !== p);
    if (!target) return false;
    if (!pay(io, table, p, op, option.data.score)) return false;
    // compareRule=1 resolves equal ranks by suit, as named in the original client.
    const winner = compare3(evaluate3(p.hole), evaluate3(target.hole)) > 0 ? p : target;
    const loser = winner === p ? target : p;
    loser.folded = true;
    const comparison = {
      uid,
      target: target.uid,
      winner: winner.uid,
      isLast: live(table).length === 1,
    };
    Object.assign(table.hand.events.at(-1)!, {
      targetUid: target.uid,
      winUid: winner.uid,
      ...comparison,
    });
    io.broadcast(MSG.BIPAI_RESULT, comparison);
    discard(io, table, loser, OP.DISUSE);
    // The native comparison panel owns three seconds of animation callbacks.
    // A new comparison/settlement before it closes destroys their target nodes.
    // Keep the comparison pause on the active hand.
    table.hand.comparisonPause = {
      fromUid: p.uid,
      until: Date.now() + gameConfig.compareAnimationMs,
    };
    return true;
  } else {
    if (!pay(io, table, p, op, option.data.score)) return false;
    if (op === OP.RAISE) table.hand.currentBet *= 2;
  }
  const advanced = nextActor(io, table, p);
  return advanced ?? true;
}

function nextActor(io: ZjhIO, table: ZjhTable, from: ZjhPlayer): void | Promise<void> {
  if (live(table).length < 2) return settle(io, table);
  const active = live(table).filter((p) => p.point > 0);
  if (!active.length) return settle(io, table);
  const hand = table.hand!;
  hand.acted ||= new Set();
  hand.acted.add(from.uid);
  if (active.every((p) => hand.acted.has(p.uid))) {
    if (hand.round >= table.maxRounds || active.length < 2) return settle(io, table);
    hand.round += 1;
    hand.acted.clear();
    io.broadcast(MSG.ROUND_INFO, hand.round);
  }
  const order = active.slice().sort((a, b) => a.pos - b.pos);
  const next = order.find((p) => p.pos > from.pos) || order[0];
  hand.actorUid = next.uid;
  return prompt(io, table);
}

export function tickPlaying(io: ZjhIO, table: ZjhTable, now = Date.now()): void | Promise<void> {
  if (table.phase !== "playing" || !table.hand) return;
  if (table.hand.controlTask) return table.hand.controlTask;
  const departure = table.hand.advanceAfterDeparture;
  if (departure !== undefined) {
    delete table.hand.advanceAfterDeparture;
    const from = participants(table).find((p) => p.uid === departure);
    return from ? nextActor(io, table, from) : settle(io, table);
  }
  const pause = table.hand.comparisonPause;
  if (pause) {
    if (now < pause.until) return;
    const from = participants(table).find((p) => p.uid === pause.fromUid)!;
    delete table.hand.comparisonPause;
    return nextActor(io, table, from);
  }
  const p = actorOf(table);
  if (!p) {
    const settled = settle(io, table);
    if (settled && typeof settled === "object") return settled;
    return;
  }
  const asTick = (result: boolean | void | Promise<void>): void | Promise<void> => {
    if (result && typeof result === "object") return result;
  };
  if (p.preFold) {
    return asTick(applyAction(io, table, p.uid, OP.FOLD));
  }
  if (p.followAlways && !missedOfflineTurn(p, table.hand.deadline!)) {
    const op = p.point >= callAmount(table, p) ? OP.CALL : OP.ALL_IN;
    return asTick(applyAction(io, table, p.uid, op));
  }
  let botAction: boolean | void | Promise<void> = undefined;
  if (
    robot.tickBot(table, p, now, (uid, op, data, target) => {
      botAction = applyAction(io, table, uid, op, data, target);
    })
  )
    return asTick(botAction);
  if (table.hand.deadline !== undefined && now >= table.hand.deadline)
    return asTick(applyAction(io, table, p.uid, OP.FOLD));
}

/** Sync live holes into deck, then commit fair proof once (final cards only). */
function commitFinalFairHand(io: ZjhIO, table: ZjhTable): void {
  const hand = table.hand;
  if (!hand) return;
  const players = participants(table);
  for (let i = 0; i < players.length; i += 1) {
    const hole = players[i]!.hole;
    for (let j = 0; j < hole.length; j += 1) hand.deck[i * 3 + j] = hole[j]!;
  }
  fair.beginFairHand(io, table, players, 3);
}

function finishSettle(io: ZjhIO, table: ZjhTable): void {
  const hand = table.hand;
  if (!hand || hand.settled) return;
  // Sequence: cards final → commit fair → settle/broadcast (PrePay already done).
  commitFinalFairHand(io, table);
  hand.settled = true;
  const players = participants(table);
  const ranked = live(table)
    .map((p) => ({ member: p, eval: evaluate3(p.hole) }))
    .sort((a, b) => compare3(b.eval, a.eval));
  const payouts = new Map<number, number>(players.map((p) => [p.uid, 0]));
  if (players.some((p) => !p.folded && p.point === 0) && ranked.length > 1) {
    const result = awardPots(players, ranked, hand.bankerId, compare3);
    for (const [uid, amount] of result.payout) payouts.set(uid, amount);
  } else {
    const winners = ranked.filter((r) => compare3(r.eval, ranked[0].eval) === 0);
    const capacity = roomRules(table.cfg, table).maxPeople;
    const order = winners.sort(
      (a, b) =>
        ((a.member.pos - table.dealerPos + capacity - 1) % capacity) -
        ((b.member.pos - table.dealerPos + capacity - 1) % capacity),
    );
    order.forEach((r, i) =>
      payouts.set(
        r.member.uid,
        Math.floor(hand.pot / order.length) + (i < hand.pot % order.length ? 1 : 0),
      ),
    );
  }
  io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "SETTLE");
  const results = players.map((p): ZjhSettlement => {
    const won = payouts.get(p.uid) || 0;
    const tax = roomFee(won - p.totalBet);
    p.point += won - tax;
    const publicCards = p.publicCards || table.forceShowCard || (ranked.length > 1 && !p.folded);
    const cards = publicCards
      ? p.hole.slice()
      : p.hole.map((card) => (p.selectedShow?.includes(card) ? card : -1));
    const visible = cards.every((c) => c >= 0);
    const user = userInfoOf(p);
    if (visible) revealCards(io, p);
    return {
      uid: p.uid,
      name: user.name,
      icon: user.icon,
      pos: p.pos,
      banker: p.dealer,
      xiaZhuData: p.totalBet,
      score: won - p.totalBet - tax,
      tax,
      point: p.point,
      isWin: won > 0,
      handPais: visible ? cards.slice() : [],
      showCards: cards,
      cardTypeId: visible ? evaluate3(cards).cardTypeId : -1,
      playerStatus: p.folded ? 2 : 0,
      secondCardTypeId: 0,
      insuranceBet: 0,
      insuranceProfit: 0,
      winInsurance: 0,
      raiseMultiple: 0,
      multipleAnte: 0,
      totalScore: 0,
      finallyScore: 0,
      take: tax,
    };
  });
  features.finishHandStats(table, results);
  fair.finishFairHand(table, results);
  history.recordHand(table, hand, results, zjhConf(table));
  io.broadcast(MSG.INNING_RESULT, results);
  features.pushRanking({ table, io });
  table.hand = null;
  table.roomState = 1;
  table.phase = seated(table).length >= 2 ? "starting" : "idle";
  table.startAt = Date.now() + gameConfig.nextHandDelayMs;
}

function zjhLotteryMayFinish(table: ZjhTable): boolean {
  const hand = table.hand;
  if (!hand) return false;
  if (humanNetWin(table) <= 0) return true;
  return hand.seatReserveOutcome != null;
}

export function settle(io: ZjhIO, table: ZjhTable): void | Promise<void> {
  const hand = table.hand;
  if (!hand || hand.settled) return;
  if (hand.controlTask) return hand.controlTask;

  const wallet = walletOf(io);
  if (usesLottery(wallet, table as never) && hasLiveHuman(table)) {
    // Product sequence: PrePay natural → on fail upgrade unrevealed bots → commit fair → broadcast.
    const task = (async () => {
      try {
        await ensureZjhReservedOrForceLose(io, table);
      } catch (error) {
        io.log?.error?.("ZJH seat PrePay path failed; holding hand without settle", error);
        if (table.hand) table.hand.controlTask = null;
        throw error;
      }
      try {
        if (!table.hand || table.hand.settled) return;
        if (!zjhLotteryMayFinish(table)) {
          io.log?.error?.(
            "ZJH PrePay refused and forceLose failed; keeping hand (no duplicate PrePay, no next hand)",
            table.roomId,
            table.currentInning,
          );
          throw Object.assign(new Error("INSUFFICIENT_POOL"), {
            code: "INSUFFICIENT_POOL",
            reason: "INSUFFICIENT_POOL",
          });
        }
        finishSettle(io, table);
      } finally {
        if (table.hand) table.hand.controlTask = null;
      }
    })();
    hand.controlTask = task;
    return task;
  }
  finishSettle(io, table);
}

export function foldIfPlaying(io: ZjhIO, table: ZjhTable, uid: number, deferAdvance = false): void | Promise<void> {
  const p = live(table).find((m) => m.uid === uid);
  if (!p || !table.hand || table.hand.controlTask) return;
  // Leaving cannot undo the winner of a completed comparison and erase its pot.
  if (table.hand.comparisonPause && live(table).length === 1) return;
  discard(io, table, p, OP.FOLD);
  if (table.hand.comparisonPause) return;
  if (
    deferAdvance &&
    (live(table).length < 2 || table.hand.actorUid === uid) &&
    usesLottery(walletOf(io), table as never) &&
    hasLiveHuman(table)
  ) {
    // Shared seat departure is synchronous. The carry remains bound to this
    // hand; only the next managed tick may start its asynchronous settlement.
    table.hand.advanceAfterDeparture ??= uid;
    table.hand.actorUid = 0;
    return;
  }
  if (live(table).length < 2) return settle(io, table);
  if (table.hand.actorUid === uid) return nextActor(io, table, p);
}

export function onHandCardReq(
  send: (messageId: number, payload: { handCard: number[]; commonCard: number[] }) => void,
  table: ZjhTable,
  session: ZjhSession,
): void {
  const p = participants(table).find((p) => p.uid === Number(session.userId));
  send(PUSH.DZPK_HAND_CARD_RES, { handCard: ownerCards(table, p), commonCard: [] });
}

export function onShowCardReq(
  send: GameSend,
  table: ZjhTable,
  session: ZjhSession,
  body: ZjhShowRequest,
): void {
  const p = participants(table).find((p) => p.uid === Number(session.userId));
  const card = body.card;
  const valid =
    p?.looked &&
    typeof card === "number" &&
    p.hole.includes(card) &&
    typeof body.isShow === "boolean";
  if (valid) {
    const cards = new Set(p.selectedShow || []);
    if (body.isShow) cards.add(card);
    else cards.delete(card);
    p.selectedShow = [...cards];
  }
  send(PUSH.DZPK_SHOW_CARD_RES, {
    result: valid ? 0 : 1,
    card: body.card,
    isShow: Boolean(body.isShow),
  });
}

export function pushPlayingSnapshot(send: GameSend, table: ZjhTable, session: ZjhSession): void {
  const hand = table.hand;
  if (!hand) return;
  hand.viewers ||= new Set(participants(table).map((p) => Number(p.uid)));
  hand.viewers.add(Number(session.userId));
  fair.watchFairHand(table, session.userId);
  send(PUSH.NIUNIU_INNING_BEGIN_INFO, {
    currentInning: table.currentInning,
    uidList: participants(table).map((p) => p.uid),
    gameState: "BET_PERFLOP",
    memberDeskInfos: participants(table).map((p) => ({
      uid: p.uid,
      pos: p.pos,
      state: 3,
      banker: p.dealer,
      xiaZhuData: p.totalBet,
      lastOperation: p.lastOperation,
      isLooked: p.looked,
      isShow: Boolean(p.publicCards),
      // The original inningInfo turns any visible handPais into a SHOWCARD
      // event. Partial private cards must use 3282 below, which restores them
      // without replaying openCard on every room/seat snapshot.
      handPais:
        p.publicCards || (p.uid === Number(session.userId) && p.looked) ? p.hole.slice() : hidden(),
      showCards: p.publicCards ? p.hole.slice() : hidden(),
    })),
    pot: hand.pot,
    roundBetMap: Object.fromEntries(participants(table).map((p) => [p.uid, p.totalBet])),
    currentOperatorId: hand.actorUid,
    leftTime: turnPayload(table).leftTime,
    buyDelayCount: 0,
    delayLeftCount: 0,
    smallBlindId: 0,
    bigBlindId: 0,
    straddleUid: 0,
    underTheGunUid: hand.firstUid || hand.actorUid,
    flopPokerList: [],
    turnPoker: -1,
    riverPoker: -1,
    finalBetPlayerId: 0,
    finalBetPlayerPoint: 0,
  });
  const self = participants(table).find((p) => p.uid === Number(session.userId));
  if (self && !self.looked && !self.publicCards && (table.playMode === 2 || table.playMode === 5)) {
    send(PUSH.DZPK_HAND_CARD_RES, { handCard: ownerCards(table, self), commonCard: [] });
  }
  send(MSG.ROUND_INFO, hand.round);
  if (hand.comparisonPause || hand.advanceAfterDeparture !== undefined || hand.controlTask ||
      hand.settled || !beforeWagerDeadline(hand.deadline)) return;
  send(MSG.OPERATION_PLAYER, turnPayload(table));
  if (Number(session.userId) === hand.actorUid)
    send(MSG.OPERATION, actionOptions(table, actorOf(table)!));
  else {
    const options = preOptions(
      table,
      participants(table).find((p) => p.uid === Number(session.userId)),
    );
    if (options) send(MSG.PRE_OPERATION, options);
  }
}

export function historyPayload(
  table: ZjhTable,
  request: ZjhHistoryRequest = {},
  uid: number | undefined,
): ZjhHistoryPayload {
  return history.historyPayload(table, request, uid);
}
export const historyDetail = (
  table: ZjhTable,
  inning: number,
  uid: number | undefined,
): ZjhHistoryDetail | null => history.historyDetail(table, inning, uid);
