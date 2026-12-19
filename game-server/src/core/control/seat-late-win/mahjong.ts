import { randomUUID } from "node:crypto";
import { scoreToMoney } from "../../../wallet/money-format";
import { walletOf } from "../../../wallet/index";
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
 * Estimate robot→human payout for an imminent hu without mutating table state.
 * Birds (csmj) use already-dealt birdCards; jsmj last5 reveal is ignored for estimate.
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
