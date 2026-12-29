import { randomUUID } from "node:crypto";
import { scoreToMoney } from "../../../wallet/money-format";
import { walletOf } from "../../../wallet/index";
import type { FinanceSettlementInput } from "../../../wallet/types";
import { usesLottery } from "../../hundred/finance";
import { evaluate } from "../../../games/mahjong/hand";
import type { HuResult } from "../../../games/mahjong/hand";
import { OP } from "../../../games/mahjong/messages";
import * as tiles from "../../../games/mahjong/tiles";
import type {
  MahjongIO,
  MahjongPlayer,
  MahjongTable,
  MahjongWinContext,
} from "../../../games/mahjong/types";
import { decideLateWin } from "./decide";
import type { HumanLiability } from "./types";
import type {
  ControlCandidate,
  ControlDecision,
  ControlMode,
  PoolControlFinance,
} from "../types";

export interface MahjongWinTarget {
  winners: MahjongPlayer[];
  source: MahjongPlayer | null;
  extra: MahjongWinContext;
}

export interface MahjongWinEstimate {
  liability: HumanLiability;
  /** Robot → human transfer total (system liability). */
  humanWinFromBots: number;
  results: { p: MahjongPlayer; score: HuResult; card: number; amountFromBots: number }[];
}

export type MahjongLosePlan =
  | { kind: "cancel_self_draw" }
  | { kind: "cancel_self_draw_break"; replacementCard?: number }
  | { kind: "cancel_dianpao"; humanUids: number[] };

export interface MahjongLateWinPayload {
  plan: MahjongLosePlan | null;
}

function isHuman(player: Pick<MahjongPlayer, "bot">): boolean {
  return !player.bot;
}

function isBot(player: Pick<MahjongPlayer, "bot">): boolean {
  return Boolean(player.bot);
}

function winContext(
  table: MahjongTable,
  p: MahjongPlayer,
  source: MahjongPlayer | null,
  extra: MahjongWinContext,
) {
  const h = table.hand!;
  return {
    queType: p.queType,
    ting: p.ting,
    heavenTing: p.heavenTing,
    flowers: p.flowers,
    addFanCard: h.addFanCard,
    roots: p.roots,
    redKongs: p.redKongs,
    afterKong: !source && !!p.afterKong,
    lastCard: (h.tailIndex ?? h.deck.length) - h.index === 0,
    heaven: !source && h.discardCount === 0 && p.pos === h.bankerPos,
    earth: !source && p.pos !== h.bankerPos && p.drawCount === 1 && p.discardCount === 0,
    kongDiscard: !!source?.afterKong,
    ...extra,
    selfDraw: !source,
  };
}

function winCardsFor(
  table: MahjongTable,
  p: MahjongPlayer,
  source: MahjongPlayer | null,
  extra: MahjongWinContext,
): number[] {
  const h = table.hand!;
  if (extra.winCards?.[p.uid]?.length) return extra.winCards[p.uid]!;
  if (source) return [h.responses[p.uid]?.card ?? h.lastOut!.card];
  return [p.drawn ?? p.handCards.at(-1)!];
}

/**
 * Estimate robot→human camp payout for an imminent hu without mutating table.
 * Sums every human winner's win-from-bots (一炮多响 = camp total). Birds (csmj)
 * use already-dealt birdCards; jsmj last5 reveal is ignored for estimate.
 */
export function estimateMahjongWinLiability(
  table: MahjongTable,
  target: MahjongWinTarget,
): MahjongWinEstimate {
  const h = table.hand!;
  const r = h.rules;
  const birds = r.family === "csmj" ? h.birdCards.slice() : [];
  const results: MahjongWinEstimate["results"] = [];
  let humanWinFromBots = 0;

  for (const p of target.winners) {
    for (const card of winCardsFor(table, p, target.source, target.extra)) {
      const score = target.extra.flowerWin
        ? {
            fan: 200,
            types: [{ huType: 10, fan: 200 }],
            base: { huType: 10, fan: 200 },
            additional: [],
          }
        : evaluate(
            target.source || target.extra.winCards ? [...p.handCards, card] : p.handCards,
            p.groupCards,
            r,
            winContext(table, p, target.source, target.extra),
          );
      if (!score) continue;
      const paidBy = target.source ? [target.source] : h.players.filter((x) => x !== p);
      const anchor = target.winners.length > 1 ? h.bankerPos : p.pos;
      const birdHit = (pos: number) =>
        birds.filter((c) => (anchor + tiles.rank(c) - 1) % r.maxPeople === pos).length;
      let amountFromBots = 0;
      for (const from of paidBy) {
        const amount =
          r.diFen * score.fan * (r.family === "csmj" ? 1 + birdHit(p.pos) + birdHit(from.pos) : 1);
        if (isHuman(p) && isBot(from)) amountFromBots += amount;
      }
      humanWinFromBots += amountFromBots;
      results.push({ p, score, card, amountFromBots });
    }
  }

  const betScore = Math.max(1, humanWinFromBots);
  const payoutScore = betScore + humanWinFromBots;
  return {
    liability: { betScore, payoutScore },
    humanWinFromBots,
    results,
  };
}

/**
 * Pick an undealt wall tile that makes the human's concealed hand no longer hu.
 * Does not mutate table state; caller swaps on apply.
 */
export function findSelfDrawBreakCard(
  table: MahjongTable,
  p: MahjongPlayer,
  extra: MahjongWinContext = {},
): number | null {
  const h = table.hand;
  if (!h) return null;
  const drawn = p.drawn ?? p.handCards.at(-1);
  if (drawn == null) return null;
  const without = p.handCards.slice();
  const handIdx = without.lastIndexOf(drawn);
  if (handIdx < 0) return null;
  without.splice(handIdx, 1);
  const wallEnd = h.tailIndex ?? h.deck.length;
  const ctx = winContext(table, p, null, extra);
  for (let i = h.index; i < wallEnd; i += 1) {
    const card = h.deck[i]!;
    const trial = [...without, card];
    if (!evaluate(trial, p.groupCards, h.rules, ctx)) return card;
  }
  return null;
}

/**
 * True when this seat's drawn tile was already broadcast to its owner via DRAW.
 * A visible drawn tile must not be silently swapped — only PASS / passedHu.
 */
export function isDrawnVisibleToOwner(table: MahjongTable, p: MahjongPlayer): boolean {
  const h = table.hand;
  if (!h) return false;
  const drawn = p.drawn ?? p.handCards.at(-1);
  if (drawn == null) return false;
  return h.events.some(
    (e) =>
      e.uid === p.uid &&
      e.type === OP.DRAW &&
      (e.card === drawn || e.drawCard === drawn),
  );
}

/**
 * Swap the human's drawn tile with an undealt wall card. Updates handCards/drawn
 * and the underlying deck slots; indices stay attached to the physical seats.
 * Caller must ensure the drawn tile is not yet visible to the owner.
 */
export function applySelfDrawBreak(
  table: MahjongTable,
  p: MahjongPlayer,
  replacementCard: number,
): boolean {
  const h = table.hand;
  if (!h) return false;
  if (isDrawnVisibleToOwner(table, p)) return false;
  const drawn = p.drawn ?? p.handCards.at(-1);
  if (drawn == null) return false;
  const handIdx = p.handCards.lastIndexOf(drawn);
  if (handIdx < 0) return false;
  const drawnDeckIdx = p.indices[handIdx];
  if (drawnDeckIdx == null) return false;
  const wallEnd = h.tailIndex ?? h.deck.length;
  let wallIdx = -1;
  for (let i = h.index; i < wallEnd; i += 1) {
    if (h.deck[i] === replacementCard) {
      wallIdx = i;
      break;
    }
  }
  if (wallIdx < 0) return false;
  h.deck[wallIdx] = drawn;
  h.deck[drawnDeckIdx] = replacementCard;
  p.handCards[handIdx] = replacementCard;
  p.drawn = replacementCard;
  return true;
}

export function findMahjongLosePlan(
  table: MahjongTable,
  target: MahjongWinTarget,
  estimate?: MahjongWinEstimate,
): MahjongLosePlan | null {
  const evaled = estimate ?? estimateMahjongWinLiability(table, target);
  if (evaled.humanWinFromBots <= 0) return null;
  const humans = target.winners.filter(isHuman);
  if (!humans.length) return null;
  if (!target.source) {
    const human = humans[0]!;
    // Visible drawn: PASS only — never rewrite a card the human already saw.
    if (!isDrawnVisibleToOwner(table, human)) {
      const replacementCard = findSelfDrawBreakCard(table, human, target.extra);
      if (replacementCard != null) {
        return { kind: "cancel_self_draw_break", replacementCard };
      }
    }
    return { kind: "cancel_self_draw" };
  }
  // Keep bot winners; only cancel humans on dianpao. lastOut stays public.
  return { kind: "cancel_dianpao", humanUids: humans.map((p) => p.uid) };
}

function candidateOf(
  id: string,
  mode: ControlMode,
  liability: HumanLiability,
  plan: MahjongLosePlan | null,
): ControlCandidate {
  return {
    id,
    mode,
    betAmount: scoreToMoney(liability.betScore),
    payout: scoreToMoney(liability.payoutScore),
    payload: { plan } satisfies MahjongLateWinPayload,
  };
}

export function buildMahjongLateWinCandidates(
  table: MahjongTable,
  target: MahjongWinTarget,
): ControlCandidate[] {
  const estimate = estimateMahjongWinLiability(table, target);
  const natural = candidateOf("natural", "NATURAL", estimate.liability, null);
  if (estimate.humanWinFromBots <= 0) return [natural];
  const plan = findMahjongLosePlan(table, target, estimate);
  if (!plan) return [natural];
  // Cancelled hu → zero system payout to humans for this attempt.
  const loseLiability: HumanLiability = {
    betScore: estimate.liability.betScore,
    payoutScore: estimate.liability.betScore,
  };
  return [natural, candidateOf("lose", "PLAYER_LOSE", loseLiability, plan)];
}

export function applyMahjongLateWinDecision(
  decision: ControlDecision,
): MahjongLosePlan | null {
  if (decision.selectedCandidateId === "natural") return null;
  const payload = decision.candidate.payload as MahjongLateWinPayload | undefined;
  return payload?.plan ?? null;
}

function controlRoute(table: MahjongTable): {
  gameId: number;
  level: number;
  agent: number;
} | null {
  const gameId = Number(table.cfg?.game_number);
  const level = Number(table.cfg?.finance_level);
  const agent = Number((table as MahjongTable & { agentId?: number }).agentId);
  if (!Number.isSafeInteger(gameId) || gameId <= 0) return null;
  if (table.cfg?.finance_level == null || table.cfg.finance_level === "") return null;
  if (!Number.isInteger(level) || level < 0 || level > 0xffffffff) return null;
  if (!Number.isInteger(agent) || agent < 0 || agent > 0xffffffff) return null;
  return { gameId, level, agent };
}

function seatFinanceRound(table: MahjongTable): { inning: number } {
  const inning = Number(table.currentInning);
  const holder = table as MahjongTable & { lotteryRound?: { inning: number } };
  if (!holder.lotteryRound || holder.lotteryRound.inning !== inning) {
    holder.lotteryRound = { inning };
  }
  return holder.lotteryRound;
}

/**
 * Product (麻将，与牛牛/德州不同):
 * - 不做开局发牌前可控多试。
 * - 只在可胡/自摸/点炮等赢点：够赔则锁池并允许胡；不够赔走原临胜
 *   （cancel 真人胡、forceRobotWinSoon，不改已见牌）。
 * 资金:
 * 1. 可胡：子 round 短 PrePay；失败则摘 HU。
 * 2. 过胡：VOID 当前子局。
 * 3. 确认胡：子局进 active 并 renew 到终局；GetPoolControlDecision 仍可判 lose。
 * 4. 血流再胡：新子局；终局 VOID active → SEAT_NET settleNet。
 */
export type MahjongHuOfferFinance = NonNullable<
  NonNullable<MahjongTable["hand"]>["mahjongHuOffer"]
>;

function huOfferHand(table: MahjongTable) {
  return table.hand as
    | (NonNullable<MahjongTable["hand"]> & {
        seatReserveOutcome?: unknown;
        seatRejectedPrepayOutcome?: unknown;
        mahjongHuOffer?: MahjongHuOfferFinance | null;
        mahjongHuOffersActive?: MahjongHuOfferFinance[];
      })
    | null
    | undefined;
}

/** Drop current-window local markers only (no RPC). */
export function clearMahjongHuOfferFinance(table: MahjongTable): void {
  const hand = huOfferHand(table);
  if (!hand) return;
  delete hand.seatReserveOutcome;
  delete hand.seatRejectedPrepayOutcome;
  hand.mahjongHuOffer = null;
}

/** Rounds that must keep renewing while the mahjong hand is live. */
export function mahjongActiveFinanceRounds(table: MahjongTable): object[] {
  const hand = huOfferHand(table);
  if (!hand) return [];
  const rounds: object[] = [];
  if (hand.mahjongHuOffer?.round) rounds.push(hand.mahjongHuOffer.round);
  for (const offer of hand.mahjongHuOffersActive || []) {
    if (offer?.round) rounds.push(offer.round);
  }
  // Main seat-net hand object (carry registration / final settleNet).
  rounds.push(hand);
  return rounds;
}

/**
 * Confirm-hu: keep the current child reserve locked until hand end.
 * Does not VOID; subsequent renewLottery keeps expiresAt alive.
 */
export function commitMahjongHuOffer(table: MahjongTable): void {
  const hand = huOfferHand(table);
  const offer = hand?.mahjongHuOffer;
  if (!hand || !offer) return;
  const active = (hand.mahjongHuOffersActive ||= []);
  if (!active.some((row) => row.offerKey === offer.offerKey)) active.push(offer);
  hand.mahjongHuOffer = null;
}

/** Collect human seats that currently have a HU button in `offers`. */
export function humanHuTargetFromOffers(
  table: MahjongTable,
  offers: Record<string, { type: number; card?: number }[]>,
): MahjongWinTarget | null {
  const h = table.hand;
  if (!h) return null;
  const winners: MahjongPlayer[] = [];
  const source = h.lastOut
    ? h.players.find((p) => p.uid === h.lastOut!.uid) || null
    : null;
  for (const [uid, list] of Object.entries(offers)) {
    if (!list.some((o) => o.type === OP.HU)) continue;
    const p = h.players.find((player) => String(player.uid) === uid);
    if (!p || !isHuman(p)) continue;
    winners.push(p);
  }
  if (!winners.length) return null;
  return { winners, source, extra: {} };
}

/** Self-draw / turn HU target for the acting human. */
export function selfDrawHuTarget(
  table: MahjongTable,
  actor: MahjongPlayer,
): MahjongWinTarget | null {
  if (!isHuman(actor) || actor.passedHu) return null;
  const score = evaluate(actor.handCards, actor.groupCards, table.hand!.rules, {
    selfDraw: true,
    queType: actor.queType,
    ting: actor.ting,
  });
  if (!score) return null;
  return { winners: [actor], source: null, extra: {} };
}

/** Build offer key so re-entry with the same window is idempotent. */
export function mahjongHuOfferKey(
  table: MahjongTable,
  target: MahjongWinTarget,
): string {
  const cards = target.winners
    .map((p) => `${p.uid}:${winCardsFor(table, p, target.source, target.extra).join(",")}`)
    .sort()
    .join("|");
  return `${table.currentInning}:${target.source?.uid || 0}:${cards}`;
}

/**
 * Short PrePay on an independent child round for the 可胡 window.
 * timeoutSeconds should cover response/op window (+small buffer).
 */
export async function reserveMahjongHuOffer(
  io: MahjongIO & {
    wallet?: unknown;
    log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
    sessionFor?(userId: number): { userId?: number; currency?: string; bot?: boolean };
  },
  table: MahjongTable,
  target: MahjongWinTarget,
  timeoutSeconds: number,
): Promise<boolean> {
  const hand = huOfferHand(table);
  if (!hand || !target.winners.some(isHuman)) return true;
  const estimate = estimateMahjongWinLiability(table, target);
  if (estimate.humanWinFromBots <= 0) return true;

  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return true;
  const controller = wallet.lotteryFor?.(table as never);
  if (!controller?.reserve || !controller.bet) return true;

  const offerKey = mahjongHuOfferKey(table, target);
  if (hand.mahjongHuOffer?.offerKey === offerKey) return true;

  // Replace any stale offer window first.
  if (hand.mahjongHuOffer) await voidMahjongHuOffer(io, table);

  const items: FinanceSettlementInput[] = [];
  for (const p of target.winners.filter(isHuman)) {
    const book = hand.lotterySeatBooks?.get(Number(p.uid)) as
      | { session?: FinanceSettlementInput["session"] }
      | undefined;
    const session =
      book?.session ||
      io.sessionFor?.(p.uid) ||
      ({ userId: p.uid, currency: "CNY", bot: false } as FinanceSettlementInput["session"]);
    // Split liability across human winners by their bot-paid amount when available.
    const row = estimate.results.filter((r) => r.p.uid === p.uid);
    const payout = row.reduce((n, r) => n + r.amountFromBots, 0) || estimate.humanWinFromBots;
    items.push({ session, payout: Math.max(0, payout) });
  }
  if (!items.length || !items.some((i) => i.payout > 0)) return true;

  const childRound = {
    kind: "mahjong-hu-offer",
    roomId: table.roomId,
    inning: table.currentInning,
    offerKey,
  };
  const outcome = {
    kind: "mahjong-hu-offer",
    roomId: table.roomId,
    inning: table.currentInning,
    offerKey,
    payouts: items
      .map((i) => ({ uid: Number(i.session.userId), payout: Number(i.payout) }))
      .sort((a, b) => a.uid - b.uid),
  };

  controller.identity(table as never, childRound);
  for (const item of items) {
    await controller.bet(
      table as never,
      childRound,
      item.session,
      [{ areaId: "mahjong-hu-offer", amount: 0 }],
      { offerKey, uid: item.session.userId },
    );
  }
  if (wallet.awaitReserveLottery) {
    await wallet.awaitReserveLottery(table as never, childRound as never, items, outcome, {
      timeoutSeconds: Math.max(5, Math.floor(timeoutSeconds)),
    });
  } else {
    await controller.reserve(table as never, childRound, items, outcome, {
      adoptIfUncertain: false,
      retryUncertain: false,
      timeoutSeconds: Math.max(5, Math.floor(timeoutSeconds)),
    });
  }
  hand.mahjongHuOffer = { round: childRound, outcome, items, offerKey };
  return true;
}

async function voidOneMahjongOffer(
  io: MahjongIO & {
    wallet?: unknown;
    log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
  },
  table: MahjongTable,
  offer: MahjongHuOfferFinance,
): Promise<void> {
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return;
  const voidItems = offer.items.map((item) => ({
    session: item.session as FinanceSettlementInput["session"],
    payout: 0,
  }));
  try {
    const voidFn = (wallet as { awaitVoidLottery?: Function }).awaitVoidLottery;
    if (typeof voidFn === "function") {
      await voidFn.call(wallet, table, offer.round, voidItems, offer.outcome);
    } else {
      const controller = wallet.lotteryFor?.(table as never);
      if (controller?.settle) {
        await controller.settle(table as never, offer.round, voidItems, offer.outcome, {
          mode: "VOID_REFUND",
        });
      }
    }
  } catch (error) {
    io.log?.error?.(
      "Mahjong hu-offer VOID_REFUND failed; clearing local offer marker",
      table.roomId,
      error,
    );
  }
}

/** 过胡 / 取消可胡：VOID 当前报价子局（不含已确认的 active）。 */
export async function voidMahjongHuOffer(
  io: MahjongIO & {
    wallet?: unknown;
    log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
  },
  table: MahjongTable,
): Promise<void> {
  const hand = huOfferHand(table);
  const offer = hand?.mahjongHuOffer;
  if (!hand || !offer) {
    clearMahjongHuOfferFinance(table);
    return;
  }
  await voidOneMahjongOffer(io, table, offer);
  clearMahjongHuOfferFinance(table);
}

/**
 * Hand end: VOID every confirmed-hu child reserve, then clear active list.
 * Main SEAT_NET settleNet runs separately after this (or in the same wallet tx).
 */
export async function voidMahjongActiveHuOffers(
  io: MahjongIO & {
    wallet?: unknown;
    log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
  },
  table: MahjongTable,
): Promise<void> {
  const hand = huOfferHand(table);
  if (!hand) return;
  // Pending quote window (should be rare at settle) also releases.
  if (hand.mahjongHuOffer) await voidMahjongHuOffer(io, table);
  const active = hand.mahjongHuOffersActive?.slice() || [];
  hand.mahjongHuOffersActive = [];
  for (const offer of active) await voidOneMahjongOffer(io, table, offer);
}

export async function selectMahjongLateWin(
  io: MahjongIO & {
    wallet?: unknown;
    log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
    sessionFor?(userId: number): { userId?: number; currency?: string; bot?: boolean };
  },
  table: MahjongTable,
  target: MahjongWinTarget,
): Promise<ControlDecision | null> {
  if (!target.winners.some(isHuman)) return null;
  const route = controlRoute(table);
  if (!route) {
    io.log?.warn?.(
      "Mahjong late-win control skipped: missing finance_level or game_number",
      table.roomId,
    );
    return null;
  }
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return null;
  const controller = wallet.lotteryFor?.(table as never);
  if (!controller?.getPoolControlDecision) return null;

  const candidates = buildMahjongLateWinCandidates(table, target);
  const natural = candidates.find((c) => c.id === "natural")!;
  const lose = candidates.find((c) => c.id === "lose") || null;
  if (!lose) return null;

  const human = target.winners.find(isHuman)!;
  const session = io.sessionFor?.(human.uid) || {
    userId: human.uid,
    currency: "CNY",
    bot: false,
  };
  const round = seatFinanceRound(table);
  const identity = controller.identity(table as never, round);
  // Confirm-hu decision: query only. Pool should already be locked by hu-offer child PrePay.
  const finance: PoolControlFinance = {
    finance(_method, request, agent) {
      return controller.getPoolControlDecision({
        ...request,
        agent: agent ?? request.agent,
      });
    },
  };
  return decideLateWin({
    finance,
    requestId: randomUUID(),
    roundId: identity.roundId || `gg-${table.roomId}-${table.currentInning}`,
    gameId: route.gameId,
    agent: route.agent,
    level: route.level,
    currencyType: session.currency || "CNY",
    userId: Number(session.userId) || 0,
    natural,
    lose,
    preferredMode: "NATURAL",
    roomId: table.roomId,
    roomType: table.roomType,
    tableId: table.roomId,
  });
}
