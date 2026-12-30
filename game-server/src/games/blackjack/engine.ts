import type {
  BlackjackTable,
  BlackjackPlayer,
  BlackjackBetHand,
  BlackjackSession,
  BlackjackIO,
  BlackjackPlayerRow,
  BlackjackHandRow,
  BlackjackHandResult,
  BlackjackActionRow,
  BlackjackState,
  AvailableAction,
  PlayerAction,
  BlackjackSnapshot,
  BlackjackRequest,
  BlackjackBetError,
  BlackjackBankerResult,
  BlackjackSettlement,
  BlackjackHistoryRequest,
  BlackjackHistoryPayload,
} from "./types";
import type { GameSend } from "../../core/game-types";
import { shuffle, shuffleAndCut } from "../../core/cards/deck";
import * as history from "./room-history";
import { beforeWagerDeadline } from "../../core/wager";
import { SEND, PUSH, STATE, ACTION } from "./messages";
import * as cards from "./hand";
import * as robot from "./robot";
import * as casino from "./casino";
import * as banker from "./banker";
import * as features from "../../core/room/features";
import * as fair from "../../core/fair/fair-code";
import { walletOf } from "../../wallet/index";
import { usesLottery } from "../../core/hundred/finance";
import {
  blackjackItemsNeedPrepay,
  buildBlackjackPrepayItems,
  ensureBlackjackDealControllable,
  ensureBlackjackReservedOrForceLose,
  hasLiveHuman,
} from "../../core/control/seat/blackjack-control";
export const gameState = (table: BlackjackTable): BlackjackState => table.hand?.state || STATE.NONE;
const player = (table: BlackjackTable, uid: number | undefined) =>
  table.hand?.players.find((p) => p.uid === Number(uid));
const totalBet = (p: BlackjackPlayer): number => p.hands.reduce((n, h) => n + h.betAmount, 0);
const handRow = (h: BlackjackBetHand): BlackjackHandRow => ({
  ...h,
  cards: h.cards.slice(),
  cardCount: h.cards.length,
  ...cards.evaluate(h.cards, h.splitHand),
});
const handResults = (p: BlackjackPlayer): BlackjackHandResult[] =>
  p.hands.map((h) => ({ ...handRow(h), handCards: h.cards.slice(), xiaZhuData: h.betAmount }));
const current = (table: BlackjackTable) => table.hand?.players[table.hand.turn];
function spend(
  io: BlackjackIO,
  table: BlackjackTable,
  p: BlackjackPlayer,
  amount: number,
): boolean {
  if (
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    !Number.isSafeInteger(casino.availablePoint(p.member)) ||
    amount > casino.availablePoint(p.member) ||
    !Number.isSafeInteger(p.member.totalBet! + amount)
  )
    return false;
  const shortfall = Math.max(0, amount - p.member.point);
  if (shortfall > 0) {
    if (!casino.isCasino(table) || !casino.fundWager(io, table, p.member, shortfall)) return false;
    p.member.point += shortfall;
    features.recordCarryIn(table, p.member, shortfall);
  }
  p.member.point -= amount;
  p.member.totalBet! += amount;
  return true;
}
function draw(table: BlackjackTable, assignment?: { playerId: number; seatPos: number }): number {
  const h = table.hand!,
    index = h.cursor++;
  if (index >= h.deck.length) throw new Error("Blackjack shoe exhausted");
  table.shoe!.cursor++;
  h.dealtIndices.push(index);
  if (casino.isCasino(table) && assignment) {
    // Fair commit is deferred until PrePay settles; cache ownership until then.
    (h.pendingDealtCards ||= {})[index] = { ...assignment };
    fair.assignFairCard(table, index, assignment);
  }
  return h.deck[index];
}
function newHand(list: number[], bet: number, splitHand = false): BlackjackBetHand {
  const e = cards.evaluate(list, splitHand);
  return {
    handIndex: 0,
    cards: list,
    betAmount: bet,
    splitHand,
    doubled: false,
    stood: e.pointValue >= 21 || list.length >= 5,
    score: 0,
  };
}
function newPlayer(
  m: BlackjackTable["members"][number],
  actionOrder: number,
  now: number,
): BlackjackPlayer {
  m.state = 4;
  m.totalBet = 0;
  return {
    uid: m.uid,
    pos: m.pos,
    bot: m.bot,
    member: m,
    name: m.name,
    icon: m.icon,
    actionOrder,
    openingPoint: casino.availablePoint(m),
    hole: [],
    hands: [],
    currentHandIndex: 0,
    mainBet: 0,
    insuranceOperated: false,
    insuranceAmount: 0,
    insuranceProfit: 0,
    actAt: now + robot.thinkTime(),
  };
}
function actions(table: BlackjackTable, p: BlackjackPlayer): AvailableAction[] {
  const h = table.hand!,
    active = p.hands[p.currentHandIndex];
  if (h.state === STATE.INSURANCE && p.hands.length && !p.insuranceOperated)
    return [
      ...(Math.floor(p.mainBet / 2) > 0 &&
      casino.availablePoint(p.member) >= Math.floor(p.mainBet / 2)
        ? ["INSURANCE_BUY" as const]
        : []),
      "INSURANCE_SKIP",
    ];
  if (h.state !== STATE.PLAYER || current(table) !== p || !active || active.stood) return [];
  return [
    "HIT",
    "STAND",
    ...(active.cards.length === 2 && casino.availablePoint(p.member) >= active.betAmount
      ? ["DOUBLE" as const]
      : []),
    ...(p.hands.length === 1 &&
    active.cards.length === 2 &&
    casino.availablePoint(p.member) >= active.betAmount &&
    cards.cardValue(active.cards[0]) === cards.cardValue(active.cards[1])
      ? ["SPLIT" as const]
      : []),
  ];
}
function row(table: BlackjackTable, p: BlackjackPlayer): BlackjackPlayerRow {
  return {
    uid: p.uid,
    pos: p.pos,
    point: casino.availablePoint(p.member),
    betAmount: totalBet(p),
    mainBet: p.mainBet,
    pairBet: 0,
    notPairBet: 0,
    insuranceOperated: p.insuranceOperated,
    insuranceAmount: p.insuranceAmount,
    insuranceProfit: p.insuranceProfit,
    stood: p.hands.length > 0 && p.hands.every((h) => h.stood),
    actionOrder: p.actionOrder,
    currentHandIndex: p.currentHandIndex,
    availableActions: actions(table, p),
    hands: p.hands.map(handRow),
  };
}
function actionRow(
  table: BlackjackTable,
  p: BlackjackPlayer | null,
  actionType: number,
  amount = 0,
): BlackjackActionRow {
  const h = table.hand!;
  const result: BlackjackActionRow = {
    ...(h.newShoe && actionType === ACTION.DEAL ? { cutCardIndex: h.cutCardIndex } : {}),
    round: h.actionList.length + 1,
    gameState: h.state,
    uid: p?.uid || 0,
    banker: !p,
    pos: p?.pos ?? -1,
    displaySeat: p?.pos ?? -1,
    actionOrder: p?.actionOrder ?? -1,
    handIndex: p?.currentHandIndex || 0,
    actionType,
    amount,
    insuranceAmount: p?.insuranceAmount || 0,
    insuranceProfit: p?.insuranceProfit || 0,
    point: casino.availablePoint(p?.member),
    handEndType: p?.hands[p.currentHandIndex]?.stood ? 2 : 0,
    hands: p ? p.hands.map(handRow) : [],
    handResults: p
      ? handResults(p)
      : [
          {
            handIndex: 0,
            handCards: h.dealer.slice(),
            ...cards.evaluate(h.dealer),
            xiaZhuData: 0,
            doubled: false,
            stood: false,
            splitHand: false,
            score: 0,
          },
        ],
  };
  h.actionList.push(result);
  return result;
}
export function snapshot(table: BlackjackTable, uid = 0, now = Date.now()): BlackjackSnapshot {
  // END clears the native desk after settlement. Sending the settled hand here
  // would restore cards that the client has already collected. Keep the live
  // hand intact until cleanup, but expose no finished-hand data on the wire.
  const h = table.hand?.state === STATE.END ? null : table.hand;
  const reveal = h !== null && h !== undefined && h.state >= STATE.DEALER,
    self = h?.players.find((p) => p.uid === Number(uid));
  const dealer = h ? (reveal ? h.dealer.slice() : h.dealer.length ? [h.dealer[0], -1] : []) : [];
  const e = cards.evaluate(dealer.filter((c) => c >= 0));
  const active = h?.state === STATE.PLAYER ? current(table) : null;
  return casino.nativeState(
    table,
    {
      currentInning: table.currentInning,
      gameState: gameState(table),
      serverNow: now,
      stateDeadline: h?.deadline || 0,
      currentActionPlayerId: active?.uid || 0,
      currentActionHandIndex: active?.currentHandIndex || 0,
      currentActionAvailableActions: active ? actions(table, active) : [],
      selfAvailableActions: self ? actions(table, self) : [],
      players: h?.players.map((p) => row(table, p)) || [],
      // Only new action events are sent on 4554. Reconnect restores the full log.
      actionList: h?.actionList || [],
      dealerCards: dealer,
      dealerPointValue: e.pointValue,
      dealerPointValues: e.pointValues,
      insuranceCollect: h !== null && h !== undefined && h.state >= STATE.CHECK,
      cutDeck: Boolean(h?.newShoe),
      cutCardIndex: h?.cutCardIndex,
      cutCardReached: (table.shoe?.cursor || 0) >= (table.shoe?.cutIndex || 262),
      shoeDeckColor: table.shoe?.color || 0,
      shoeDealCount: table.shoe?.cursor || 0,
      ...(h?.settled ? { settleList: h.results } : {}),
    },
    uid,
  );
}
function emit(
  io: BlackjackIO,
  table: BlackjackTable,
  id: number,
  payload: BlackjackSnapshot,
): void {
  if (casino.isCasino(table) && io.forEachPlayer && io.sendUser) {
    io.forEachPlayer((session: BlackjackSession) => {
      const self = table.hand?.players.find((p) => p.uid === Number(session.userId));
      const state: BlackjackSnapshot = casino.nativeState(table, payload, session.userId);
      state.selfAvailableActions =
        table.hand?.state === STATE.END ? [] : self ? actions(table, self) : [];
      io.sendUser!(session.userId!, id, state);
    });
  } else io.broadcast(id, payload);
}
function broadcast(
  io: BlackjackIO,
  table: BlackjackTable,
  id = PUSH.STATE,
  action?: BlackjackActionRow,
): void {
  // All player cards are face up in blackjack; the dealer hole card is masked.
  const state = snapshot(table);
  state.actionList = action ? [action] : [];
  emit(io, table, id, state);
}
export function pushSnapshot(
  send: GameSend,
  table: BlackjackTable,
  session: BlackjackSession,
): void {
  if (table.hand) table.hand.viewers.add(Number(session.userId));
  fair.watchFairHand(table, session.userId);
  send(PUSH.SNAPSHOT, snapshot(table, session.userId));
}
export function begin(
  io: BlackjackIO,
  table: BlackjackTable,
  now = Date.now(),
  deckOverride?: number[],
): boolean {
  if (table.hand) return false;
  const members = table.members.filter(
    (m) =>
      casino.availablePoint(m) >= table.ante &&
      !m.carryDeadline &&
      !m.pendingDeparture &&
      !banker.isActive(table, m.uid),
  );
  if (!members.length) {
    table.phase = "idle";
    return false;
  }
  const newShoe =
    !table.shoe ||
    table.shoe.cursor >= table.shoe.cutIndex ||
    table.shoe.cards.length - table.shoe.cursor < 40;
  if (deckOverride || newShoe) {
    const { deck, cutCardIndex } = deckOverride
      ? { deck: deckOverride.slice(), cutCardIndex: 0 }
      : shuffleAndCut(cards.makeShoe());
    table.shoe = {
      cards: deck,
      cutCardIndex,
      cursor: 0,
      cutIndex: 262,
      color: table.shoe ? 1 - table.shoe.color : 0,
    };
  }
  table.currentInning++;
  table.phase = "playing";
  table.hand = {
    rules: structuredClone(table.roomRules),
    state: STATE.BET,
    deadline: now + table.roomRules.betTime * 1000,
    stateStart: now,
    newShoe,
    cutCardIndex: table.shoe!.cutCardIndex,
    deck: table.shoe!.cards.slice(table.shoe!.cursor),
    cursor: 0,
    dealtIndices: [],
    dealer: [],
    players: [],
    turn: 0,
    settled: false,
    actionList: [],
    viewers: new Set(
      [...(table.observers || []), ...members].filter((m) => !m.bot).map((m) => m.uid),
    ),
  };
  table.hand.players = members.sort((a, b) => a.pos - b.pos).map((m, i) => newPlayer(m, i, now));
  banker.freeze(table);
  banker.registerFinance(io, table);
  features.beginHandStats(table, table.hand.players);
  // Fair commit is deferred until enterDealer: PrePay may rewrite undealt hole/hits.
  broadcast(io, table);
  return true;
}
export function joinBettingHand(
  io: BlackjackIO,
  table: BlackjackTable,
  uid: number | undefined,
  now = Date.now(),
  funded = false,
): boolean {
  const h = table.hand;
  if (!casino.isCasino(table) || !h || h.settled || h.state !== STATE.BET || now >= h.deadline)
    return false;
  if (player(table, uid)) return false;
  const m = table.members.find((m) => m.uid === Number(uid));
  if (
    !m ||
    m.carryDeadline ||
    m.pendingDeparture ||
    banker.isActive(table, uid) ||
    (!funded && casino.availablePoint(m) < h.rules.ante)
  )
    return false;
  h.players.push(newPlayer(m, h.players.length, now));
  h.players
    .sort((a, b) => a.pos - b.pos)
    .forEach((p, i) => {
      p.actionOrder = i;
    });
  features.beginHandStats(table, h.players);
  if (!m.bot) h.viewers.add(m.uid);
  // The committed shoe has no preassigned holes. Adding a bettor before any
  // deal leaves the published commitment and original betting deadline intact.
  fair.watchFairHand(table, m.uid);
  broadcast(io, table);
  return true;
}
export function casinoBetError(
  table: BlackjackTable,
  uid: number | undefined,
  body: BlackjackRequest = {},
  now = Date.now(),
  automatic = false,
  session?: BlackjackSession,
): BlackjackBetError | null {
  const wager = casinoWager(table, uid, body, now, automatic, session);
  return typeof wager === "string" ? wager : null;
}
function casinoWager(
  table: BlackjackTable,
  uid: number | undefined,
  body: BlackjackRequest,
  now: number,
  automatic: boolean,
  session?: BlackjackSession,
) {
  const h = table.hand;
  if (
    !h ||
    table.phase !== "playing" ||
    table.closing ||
    h.settled ||
    h.state !== STATE.BET ||
    (!automatic && !beforeWagerDeadline(h.deadline, now))
  )
    return "ILLEGAL_OPERATION" as const;
  const p = player(table, uid),
    m = table.members.find((m) => m.uid === Number(uid));
  const bettor = m ? m.casinoWalletSession : session;
  const observer = !m && table.observers?.some((o) => o.uid === uid && !o.bot);
  const amounts = casino.betAmounts(body);
  const own = m && (body.targetPos === undefined || body.targetPos === casino.displaySeat(m.pos));
  const target = own
    ? p
    : h.players.find((seat) => casino.displaySeat(seat.pos) === body.targetPos);
  if (
    banker.isActive(table, uid) ||
    (!m && (!observer || bettor?.userId !== uid || bettor?.bot)) ||
    m?.carryDeadline ||
    (!automatic && m?.pendingDeparture) ||
    (p && p.member !== m) ||
    !amounts ||
    (!own && !target)
  )
    return "BET_FAILED" as const;
  const main = own ? amounts.ante : 0;
  const side = { ...amounts, ante: own ? 0 : amounts.ante };
  const sideTotal = casino.sideTotal(side);
  const previous = target && h.sideWagers?.get(Number(uid))?.seats.get(target);
  if (
    !(main || sideTotal) ||
    (!automatic && Object.values(amounts).some((amount) => amount % 100 !== 0)) ||
    (main > 0 && !Number.isSafeInteger((m?.totalBet || 0) + main)) ||
    (main > 0 && !p?.mainBet && main < h.rules.ante) ||
    (sideTotal > 0 && (!bettor || bettor.bot || m?.bot || (!target?.mainBet && !main))) ||
    (side.ante > 0 && side.ante < h.rules.ante && !previous?.ante) ||
    (side.pair > 0 && side.pair < h.rules.pairMinBet && !previous?.pair) ||
    (side.notPair > 0 && side.notPair < h.rules.notPairMinBet && !previous?.notPair)
  )
    return "BET_FAILED" as const;
  if (
    (p?.mainBet || 0) + main > h.rules.maxBet ||
    (previous?.ante || 0) + side.ante > h.rules.maxBet ||
    (previous?.pair || 0) + side.pair > h.rules.pairMaxBet ||
    (previous?.notPair || 0) + side.notPair > h.rules.notPairMaxBet
  )
    return "BET_OVER_MAX_LIMIT" as const;
  const walletAmount = Math.max(0, main - (m?.point || 0)) + sideTotal;
  if (walletAmount > (bettor?.availableBalance ?? bettor?.wallet ?? 0))
    return "CLUB_USER_POINT_NOT_ENOUGH" as const;
  return { h, p, m, bettor, main, side, sideTotal, target, previous, walletAmount };
}
function setPhase(
  io: BlackjackIO,
  table: BlackjackTable,
  state: BlackjackState,
  now: number,
  duration: number,
): void {
  table.hand!.state = state;
  table.hand!.deadline = now + duration;
  table.hand!.stateStart = now;
  broadcast(io, table);
}
/** Draw the opening dealer + player holes from the live shoe. */
function dealOpeningCards(table: BlackjackTable, now: number): void {
  const h = table.hand!;
  h.dealer = casino.isCasino(table)
    ? [draw(table, { playerId: 0, seatPos: -1 }), draw(table, { playerId: 0, seatPos: -1 })]
    : [draw(table), draw(table)];
  h.state = STATE.DEAL;
  h.stateStart = now;
  for (const p of h.players) {
    p.hands[0] = newHand(
      casino.isCasino(table)
        ? [
            draw(table, { playerId: p.uid, seatPos: p.pos }),
            draw(table, { playerId: p.uid, seatPos: p.pos }),
          ]
        : [draw(table), draw(table)],
      p.mainBet,
    );
    p.hole = p.hands[0].cards.slice();
    p.currentHandIndex = 0;
    actionRow(table, p, ACTION.DEAL);
  }
  h.deadline = now + h.rules.dealTime;
}

/**
 * Undo an unpublished opening deal, reshuffle only the remaining shoe cards,
 * and redraw. Consumed shoe prefix stays intact (continuous shoe rule).
 */
function redealOpeningCards(table: BlackjackTable, now: number, rng: () => number): void {
  const h = table.hand!;
  const drawn = h.cursor;
  if (drawn > 0) {
    table.shoe!.cursor -= drawn;
    h.cursor = 0;
  }
  h.dealtIndices = [];
  h.dealer = [];
  h.pendingDealtCards = undefined;
  h.actionList = h.actionList.filter((a) => a.actionType !== ACTION.DEAL);
  const shoe = table.shoe!;
  const tail = shuffle(shoe.cards.slice(shoe.cursor), rng, shoe.cursor === 0 ? shoe.cutCardIndex : 0);
  shoe.cards = shoe.cards.slice(0, shoe.cursor).concat(tail);
  h.deck = shoe.cards.slice(shoe.cursor);
  for (const p of h.players) {
    p.hands = [newHand([], p.mainBet)];
    p.hole = [];
  }
  dealOpeningCards(table, now);
}

function deal(io: BlackjackIO, table: BlackjackTable, now: number): void {
  const h = table.hand!;
  // A seated funded player defaults to the minimum bet at the deadline.
  for (const p of h.players)
    if (!p.mainBet) act(io, table, p.uid, SEND.BET, { betAmount: h.rules.ante }, now, true);
  banker.lock(io, table);
  dealOpeningCards(table, now);
  // Before any public deal broadcast: multi-try remaining-shoe reshuffle + redeal.
  ensureBlackjackDealControllable(io, table, (rng) => redealOpeningCards(table, now, rng));
  // Local fair record for fairCodeDetail while hole stays masked; flush later.
  fair.beginFairHand(io, table, h.players, 0, undefined, {
    persist: false,
    ...(casino.isCasino(table)
      ? { cutPos: table.shoe!.cutIndex - (table.shoe!.cursor - h.cursor) }
      : {}),
  });
  // Initial deal contains the player actions but never the dealer's hole.
  const state = snapshot(table);
  state.actionList = h.actionList.filter((a) => a.actionType === ACTION.DEAL);
  emit(io, table, PUSH.STATE, state);
}
function commitFinalFairHand(io: BlackjackIO, table: BlackjackTable): void {
  const h = table.hand;
  if (!h) return;
  // Replace local deal-time record after PrePay/forceLose with the final shoe.
  fair.beginFairHand(io, table, h.players, 0, undefined, {
    replace: true,
    ...(casino.isCasino(table)
      ? { cutPos: table.shoe!.cutIndex - (table.shoe!.cursor - h.cursor) }
      : {}),
  });
  // Backfill ownership recorded while fair was not yet created / was replaced.
  if (casino.isCasino(table) && h.pendingDealtCards) {
    for (const [deckIndex, assignment] of Object.entries(h.pendingDealtCards)) {
      fair.assignFairCard(table, Number(deckIndex), assignment);
    }
  }
}

function revealDealer(io: BlackjackIO, table: BlackjackTable, now: number): void {
  const h = table.hand!;
  commitFinalFairHand(io, table);
  h.state = STATE.DEALER;
  h.deadline = now + 2000;
  h.stateStart = now;
  const a = actionRow(table, null, ACTION.DEALER_HOLE);
  broadcast(io, table, PUSH.ACTION, a);
}

/**
 * After open-reveal PrePay: proceed only when reserved, or forceLose removed the
 * pool need. Unfunded natural wins keep the hand before dealer reveal.
 */
function blackjackLotteryMayReveal(table: BlackjackTable, io: BlackjackIO): boolean {
  const hand = table.hand;
  if (!hand) return false;
  if (hand.seatReserveOutcome != null) return true;
  if (!hand.seatRejectedPrepayOutcome) return true;
  try {
    const items = buildBlackjackPrepayItems(table, io);
    return !blackjackItemsNeedPrepay(items);
  } catch {
    return false;
  }
}

/** Enter DEALER after PrePay; hole must stay private until revealDealer. */
function enterDealer(
  io: BlackjackIO,
  table: BlackjackTable,
  now: number,
): void | Promise<void> {
  const h = table.hand!;
  if (h.controlTask) return h.controlTask;
  const wallet = walletOf(io);
  if (usesLottery(wallet, table as never) && hasLiveHuman(table)) {
    // Product sequence: PrePay natural → on fail rewrite undealt dealer → commit fair → reveal.
    const task = (async () => {
      try {
        await ensureBlackjackReservedOrForceLose(io, table);
      } catch (error) {
        io.log?.error?.("Blackjack seat PrePay path failed; holding hand without dealer reveal", error);
        if (table.hand) table.hand.controlTask = null;
        throw error;
      }
      try {
        if (!table.hand || table.hand.state >= STATE.DEALER) return;
        if (!blackjackLotteryMayReveal(table, io)) {
          io.log?.error?.(
            "Blackjack PrePay refused and forceLose failed; keeping hand (no duplicate PrePay, no next hand)",
            table.roomId,
            table.currentInning,
          );
          throw Object.assign(new Error("INSUFFICIENT_POOL"), {
            code: "INSUFFICIENT_POOL",
            reason: "INSUFFICIENT_POOL",
          });
        }
        revealDealer(io, table, now);
      } finally {
        if (table.hand) table.hand.controlTask = null;
      }
    })();
    h.controlTask = task;
    return task;
  }
  revealDealer(io, table, now);
}

function nextTurn(
  io: BlackjackIO,
  table: BlackjackTable,
  now: number,
): void | Promise<void> {
  const h = table.hand!;
  for (; h.turn < h.players.length; h.turn++) {
    const p = current(table)!;
    const index = p.hands.findIndex((hand) => !hand.stood);
    if (index < 0) continue;
    p.currentHandIndex = index;
    p.actAt = now + robot.thinkTime();
    setPhase(io, table, STATE.PLAYER, now, h.rules.operateTime * 1000);
    return;
  }
  return enterDealer(io, table, now);
}
function checkDealer(io: BlackjackIO, table: BlackjackTable, now: number): void {
  const h = table.hand!;
  setPhase(io, table, STATE.CHECK, now, 1400);
  for (const p of h.players) {
    p.insuranceProfit =
      cards.evaluate(h.dealer).handType === 5 ? p.insuranceAmount * 2 : -p.insuranceAmount;
  }
}
export function act(
  io: BlackjackIO,
  table: BlackjackTable,
  uid: number | undefined,
  id: number,
  body: BlackjackRequest = {},
  now = Date.now(),
  automatic = false,
  session?: BlackjackSession,
): boolean | Promise<boolean> {
  const h = table.hand;
  if (id === SEND.BET && casino.isCasino(table)) {
    const wager = casinoWager(
      table,
      uid,
      body,
      now,
      automatic,
      session || io.sessionFor?.(Number(uid)),
    );
    if (typeof wager === "string") return false;
    const { h, m, bettor, main, side, sideTotal, previous, walletAmount } = wager;
    // An entire 4501 batch is one debit. An invalid side area cannot leave a
    // valid main stake accepted, nor can a rejected debit change the ledger.
    if (walletAmount) {
      const seat = casino.displaySeat(wager.target?.pos ?? m?.pos);
      if (
        !bettor ||
        !casino.fundAccount(
          io,
          table,
          bettor,
          walletAmount,
          [
            { areaId: "casino-seat", amount: walletAmount - sideTotal },
            { areaId: `casino-follow:${seat}`, amount: side.ante },
            { areaId: `casino-pair:${seat}`, amount: side.pair },
            { areaId: `casino-not-pair:${seat}`, amount: side.notPair },
          ].filter((bet) => bet.amount > 0),
        )
      )
        return false;
    }
    let p = wager.p;
    if (main && !p) {
      // Joining before publishing a snapshot keeps the target fixed for the hand.
      joinBettingHand(io, table, uid, now, true);
      p = player(table, uid)!;
    }
    if (main) {
      const funded = walletAmount - sideTotal;
      if (funded) features.recordCarryIn(table, m!, funded);
      m!.point += funded - main;
      m!.totalBet = (m!.totalBet || 0) + main;
      p!.mainBet += main;
      p!.hands = [newHand([], p!.mainBet)];
    }
    if (sideTotal) {
      const ledger = (h.sideWagers ||= new Map());
      const account = ledger.get(uid!) || { session: bettor!, seats: new Map() };
      account.session = bettor!;
      account.seats.set(wager.target || p!, {
        ante: (previous?.ante || 0) + side.ante,
        pair: (previous?.pair || 0) + side.pair,
        notPair: (previous?.notPair || 0) + side.notPair,
      });
      ledger.set(uid!, account);
      h.viewers.add(uid!);
    }
    if (main) {
      const autoAction = automatic && (!p!.bot || now >= h.deadline || p!.member.pendingDeparture);
      broadcast(
        io,
        table,
        PUSH.ACTION,
        actionRow(table, p!, autoAction ? ACTION.AUTO_BET : ACTION.BET, main),
      );
    }
    casino.betResponse(io, table, uid, body, 200, bettor?.wallet);
    casino.seatBetUpdate(io, table, snapshot(table));
    return true;
  }
  if (casino.isCasino(table) && banker.isActive(table, uid)) return false;
  const p = player(table, uid);
  if (
    !h ||
    table.phase !== "playing" ||
    table.closing ||
    h.settled ||
    !p ||
    (!automatic && (p.member.pendingDeparture || !beforeWagerDeadline(h.deadline, now)))
  )
    return false;
  const autoAction = automatic && (!p.bot || now >= h.deadline || p.member.pendingDeparture);
  if (id === SEND.BET) {
    const amount = body.betAmount;
    if (
      h.state !== STATE.BET ||
      p.mainBet ||
      typeof amount !== "number" ||
      !Number.isSafeInteger(amount) ||
      amount < h.rules.ante ||
      p.mainBet + amount > h.rules.maxBet ||
      amount > casino.availablePoint(p.member)
    )
      return false;
    if (!spend(io, table, p, amount)) return false;
    p.mainBet += amount;
    p.hands = [newHand([], p.mainBet)];
    const a = actionRow(table, p, autoAction ? ACTION.AUTO_BET : ACTION.BET, amount);
    broadcast(io, table, PUSH.ACTION, a);
    return true;
  }
  if (id === SEND.INSURANCE) {
    if (
      h.state !== STATE.INSURANCE ||
      p.insuranceOperated ||
      typeof body.buyInsurance !== "boolean"
    )
      return false;
    const amount = body.buyInsurance ? Math.floor(p.mainBet / 2) : 0;
    if (amount > casino.availablePoint(p.member) || (body.buyInsurance && amount <= 0))
      return false;
    if (!spend(io, table, p, amount)) return false;
    p.insuranceAmount = amount;
    p.insuranceOperated = true;
    const a = actionRow(
      table,
      p,
      body.buyInsurance
        ? ACTION.INSURANCE_BUY
        : autoAction
          ? ACTION.AUTO_INSURANCE_SKIP
          : ACTION.INSURANCE_SKIP,
      amount,
    );
    broadcast(io, table, PUSH.ACTION, a);
    return true;
  }
  const actionNames: Partial<Record<number, PlayerAction>> = {
    [SEND.HIT]: "HIT",
    [SEND.STAND]: "STAND",
    [SEND.DOUBLE]: "DOUBLE",
    [SEND.SPLIT]: "SPLIT",
  };
  const name = actionNames[id];
  if (name === undefined || !actions(table, p).includes(name)) return false;
  const active = p.hands[p.currentHandIndex];
  let type = ACTION[name],
    amount = 0;
  if (name === "STAND") {
    active.stood = true;
    if (autoAction) type = ACTION.AUTO_STAND;
  }
  if (name === "HIT" || name === "DOUBLE") {
    if (name === "DOUBLE") {
      amount = active.betAmount;
      if (!spend(io, table, p, amount)) return false;
      active.betAmount += amount;
      active.doubled = true;
    }
    active.cards.push(
      casino.isCasino(table) ? draw(table, { playerId: p.uid, seatPos: p.pos }) : draw(table),
    );
    active.stood =
      name === "DOUBLE" ||
      cards.evaluate(active.cards, active.splitHand).pointValue >= 21 ||
      active.cards.length >= 5;
  }
  if (name === "SPLIT") {
    amount = active.betAmount;
    if (!spend(io, table, p, amount)) return false;
    p.hands = active.cards.map((card, index) => ({
      ...newHand(
        [
          card,
          casino.isCasino(table) ? draw(table, { playerId: p.uid, seatPos: p.pos }) : draw(table),
        ],
        active.betAmount,
        true,
      ),
      handIndex: index,
    }));
  }
  const a = actionRow(table, p, type, amount);
  p.actAt = now + robot.thinkTime();
  // Advance only after publishing the cards for the hand that just acted.
  h.deadline = now + h.rules.operateTime * 1000;
  broadcast(io, table, PUSH.ACTION, a);
  const advancing = nextTurn(io, table, now);
  if (advancing && typeof advancing.then === "function") return advancing.then(() => true);
  return true;
}
export function settle(io: BlackjackIO, table: BlackjackTable, now = Date.now()): boolean {
  const h = table.hand;
  if (!h || h.settled || h.state !== STATE.DEALER) return false;
  h.settled = true;
  h.state = STATE.SETTLE;
  h.deadline = now + h.rules.settleTime;
  h.stateStart = now;
  const hands = h.players.map((p) => {
    for (const hand of p.hands) hand.score = cards.profit(hand, h.dealer);
    return { uid: p.uid, gameScore: p.hands.reduce((n, hand) => n + hand.score, 0) };
  });
  casino.settleSideWagers(h, hands);
  const results = h.players.map((p, index): BlackjackSettlement => {
    const gameScore = hands[index].gameScore;
    const gross = gameScore + p.insuranceProfit;
    const side = casino.sideReview(h, p.uid)?.totalProfit || 0;
    const { mainTax: tax } = casino.splitFee(gross, side);
    const score = gross - tax;
    p.member.point += totalBet(p) + p.insuranceAmount + score;
    p.member.state = 2;
    p.member.winStreak = score > 0 ? (p.member.winStreak || 0) + 1 : 0;
    table.houseNetScore = (table.houseNetScore || 0) - score;
    return {
      ...row(table, p),
      score,
      tax,
      gameScore,
      xiaZhuData: totalBet(p) + p.insuranceAmount,
      handResults: handResults(p),
      cards: p.hands.flatMap((h) => h.cards),
      ...cards.evaluate(p.hands[0].cards, p.hands[0].splitHand),
      winStreak: p.member.winStreak,
      publicDeckIndices: h.dealtIndices.slice(),
    };
  });
  h.results = results;
  h.pot = results.reduce((n, r) => n + r.xiaZhuData, 0);
  for (const p of h.players) actionRow(table, p, ACTION.SETTLE);
  // The original client starts its player animation before banker overlays.
  // Banker accounting is appended below after 4551, using the same hand.
  const bankerResults: BlackjackBankerResult[] = banker.settle(table, results);
  const combined = casino.settleFinance(io, table, results, bankerResults);
  if (bankerResults.length) h.statsPlayers!.push(...bankerResults);
  features.finishHandStats(table, [...combined, ...bankerResults]);
  fair.finishFairHand(table, results);
  history.record(table, h, results);
  // State 8 starts the original chip-collection/award animation; keep it alive
  // through the configured interval before resetting any seat or card model.
  broadcast(io, table);
  emit(io, table, PUSH.SETTLE, {
    ...snapshot(table),
    actionList: h.actionList.filter((a) => a.actionType === ACTION.SETTLE),
    settleList: results,
  });
  for (const r of bankerResults)
    io.sendUser?.(r.uid, 4562, { score: r.score, take: r.take, areas: r.areas });
  if (h.bankers?.length) io.broadcast(4561, banker.list(table, h.bankerTotals));
  features.pushRanking({ table, io });
  return true;
}
export function tick(io: BlackjackIO, table: BlackjackTable, now: number): void | Promise<unknown> {
  const h = table.hand;
  if (!h) return;
  if (h.controlTask) return h.controlTask;
  if (h.settled) {
    if (now >= h.deadline) {
      h.state = STATE.END;
      broadcast(io, table);
      // The settlement interval already includes animation and the round gap.
      // Start on the next eligible tick after common admission/lifecycle checks.
      table.hand = null;
      table.phase = "starting";
      table.startAt = now;
    }
    return;
  }
  if (h.state === STATE.BET) {
    for (const p of h.players)
      if (!p.mainBet && (p.bot || p.member.pendingDeparture) && now >= p.actAt)
        act(
          io,
          table,
          p.uid,
          SEND.BET,
          { betAmount: robot.betAmount(p.member.point, h.rules.ante, h.rules.maxBet) },
          now,
          true,
        );
    if (now >= h.deadline) deal(io, table, now);
  } else if (h.state === STATE.DEAL && now >= h.deadline) {
    if (cards.cardValue(h.dealer[0]) === 1) {
      for (const p of h.players) p.actAt = now + robot.thinkTime();
      setPhase(io, table, STATE.INSURANCE, now, h.rules.insuranceTime * 1000);
    } else checkDealer(io, table, now);
  } else if (h.state === STATE.INSURANCE) {
    for (const p of h.players)
      if (
        !p.insuranceOperated &&
        (now >= h.deadline || ((p.bot || p.member.pendingDeparture) && now >= p.actAt))
      )
        act(
          io,
          table,
          p.uid,
          SEND.INSURANCE,
          {
            buyInsurance:
              p.bot === true &&
              now < h.deadline &&
              actions(table, p).includes("INSURANCE_BUY") &&
              robot.buyInsurance(robot.decisionContext(table, p)),
          },
          now,
          true,
        );
    if (h.players.every((p) => p.insuranceOperated)) checkDealer(io, table, now);
  } else if (h.state === STATE.CHECK && now >= h.deadline) {
    if (cards.evaluate(h.dealer).handType === 5) {
      for (const p of h.players) for (const hand of p.hands) hand.stood = true;
    }
    return nextTurn(io, table, now);
  } else if (h.state === STATE.PLAYER) {
    const p = current(table)!;
    if (now >= h.deadline || ((p.bot || p.member.pendingDeparture) && now >= p.actAt)) {
      const decision =
        now >= h.deadline || p.member.pendingDeparture
          ? "STAND"
          : robot.choose(
              p.hands[p.currentHandIndex].cards,
              h.dealer[0],
              actions(table, p),
              robot.decisionContext(table, p),
            );
      if (
        decision === "HIT" ||
        decision === "STAND" ||
        decision === "DOUBLE" ||
        decision === "SPLIT"
      ) {
        const acted = act(io, table, p.uid, SEND[decision], {}, now, true);
        if (acted && typeof acted === "object") return acted;
      }
    }
  } else if (h.state === STATE.DEALER && now >= h.deadline) {
    if (cards.evaluate(h.dealer).pointValue <= 16 && h.dealer.length < 5) {
      h.dealer.push(
        casino.isCasino(table) ? draw(table, { playerId: 0, seatPos: -1 }) : draw(table),
      );
      h.deadline = now + 1500;
      broadcast(io, table, PUSH.ACTION, actionRow(table, null, ACTION.HIT));
    } else settle(io, table, now);
  }
}
export function historyPayload(
  table: BlackjackTable,
  body: BlackjackHistoryRequest,
  uid: number | undefined,
): BlackjackHistoryPayload {
  return history.query(table, body, uid);
}
