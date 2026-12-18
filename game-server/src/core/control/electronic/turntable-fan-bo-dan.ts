import type { HundredBet } from "../../hundred/types";
import type {
  BairenAdapter,
  BairenEngineHand,
  BairenEngineIO,
  BairenEngineTable,
} from "../../hundred/bairen/types";
import type { HumanLiability } from "../hundred/baccarat-candidates";
import type { ControlCandidate } from "../types";
import type {
  ElectronicOutcomeMeta,
  ElectronicSpecialKind,
  FanBoDanAdapter,
  FanBoDanContext,
} from "./types";

const ARCADE_ROOM_TYPES = new Set([53, 54, 55, 56, 57]);
const NORMAL_AREA_MAX = 15;

export interface SplitAreaLiability {
  normal: HumanLiability;
  reverse: HumanLiability;
}

export interface TurntableFanBoDanPayload {
  hand: BairenEngineHand;
  electronicMeta?: ElectronicOutcomeMeta;
}

function sessionFor(table: BairenEngineTable, uid: number, io?: BairenEngineIO) {
  return table.playerSessions?.get(uid) || io?.sessionFor?.(uid);
}

function oddsOf(table: BairenEngineTable, hand: BairenEngineHand): Readonly<Record<number, number>> {
  return hand.areaOdds || table.rules.betAreaOdds;
}

/** Arcade turntable tables: config.id `arcade-*` or roomType 53..57. */
export function isArcadeTurntableTable(table: unknown): boolean {
  const t = table as { config?: { id?: unknown }; roomType?: unknown } | null | undefined;
  if (!t) return false;
  const id = t.config?.id;
  if (typeof id === "string" && id.startsWith("arcade-")) return true;
  return ARCADE_ROOM_TYPES.has(Number(t.roomType));
}

/**
 * Split human liability into normal (1..15) and reverse/fan-bo-dan (16..30).
 * Reuses adapter.betNet + frozen areaOdds; same reserve factor as humanLiability.
 */
export function splitAreaLiability(
  table: BairenEngineTable,
  hand: BairenEngineHand,
  adapter: Pick<BairenAdapter, "betNet">,
  io?: BairenEngineIO,
): SplitAreaLiability {
  const odds = oddsOf(table, hand);
  const factor = hand.betReserveFactor || 1;
  let normalBet = 0;
  let normalNet = 0;
  let normalStake = 0;
  let reverseBet = 0;
  let reverseNet = 0;
  let reverseStake = 0;
  for (const [uid, bets] of table.playerBets) {
    if (!bets.length) continue;
    const session = sessionFor(table, uid, io);
    if (!session || session.bot) continue;
    for (const bet of bets as readonly HundredBet[]) {
      const net = adapter.betNet(hand, bet, odds);
      if (bet.areaId >= 1 && bet.areaId <= NORMAL_AREA_MAX) {
        normalBet += bet.total;
        normalStake += bet.total * factor;
        normalNet += net;
      } else if (bet.areaId > NORMAL_AREA_MAX) {
        reverseBet += bet.total;
        reverseStake += bet.total * factor;
        reverseNet += net;
      }
    }
  }
  return {
    normal: { betScore: normalBet, payoutScore: normalStake + normalNet },
    reverse: { betScore: reverseBet, payoutScore: reverseStake + reverseNet },
  };
}

function asControlCandidates(cands: unknown[]): ControlCandidate[] {
  return cands as ControlCandidate[];
}

function payoutNumber(c: ControlCandidate): number {
  const n = Number(c.payout);
  return Number.isFinite(n) ? n : 0;
}

function ensureNaturalLoseWin(cands: ControlCandidate[]): ControlCandidate[] {
  const byId = new Map(cands.map((c) => [c.id, c]));
  const natural = byId.get("natural");
  const lose = byId.get("lose");
  const win = byId.get("win");
  const out: ControlCandidate[] = [];
  if (natural) out.push(natural);
  if (lose) out.push(lose);
  if (win) out.push(win);
  for (const c of cands) {
    if (c.id === "natural" || c.id === "lose" || c.id === "win") continue;
    out.push(c);
  }
  return out;
}

/**
 * If lose pays more than an extra (non natural/win) candidate, adopt that
 * cheaper hand into the lose slot. Never rewrite natural.
 */
function rebalanceLose(cands: ControlCandidate[]): ControlCandidate[] {
  const lose = cands.find((c) => c.id === "lose");
  if (!lose) return cands;
  let cheapest: ControlCandidate | undefined;
  for (const c of cands) {
    if (c.id === "natural" || c.id === "win" || c.id === "lose") continue;
    if (!cheapest || payoutNumber(c) < payoutNumber(cheapest)) cheapest = c;
  }
  if (!cheapest || payoutNumber(lose) <= payoutNumber(cheapest)) return cands;
  return cands.map((c) => {
    if (c.id === "lose") {
      return {
        ...c,
        payout: cheapest!.payout,
        betAmount: cheapest!.betAmount,
        payload: cheapest!.payload,
      };
    }
    if (c === cheapest) {
      return {
        ...c,
        payout: lose.payout,
        betAmount: lose.betAmount,
        payload: lose.payload,
      };
    }
    return c;
  });
}

function metaKind(
  reverseBet: number,
  reversePayout: number,
  naturalReversePayout: number,
): ElectronicSpecialKind {
  if (reverseBet <= 0) return "NONE";
  if (naturalReversePayout > 0 && reversePayout >= naturalReversePayout * 1.5) {
    return "FAN_BO_DAN";
  }
  return "NONE";
}

function tagElectronicMeta(
  cands: ControlCandidate[],
  table: BairenEngineTable,
  adapter: Pick<BairenAdapter, "betNet">,
  io: BairenEngineIO | undefined,
  naturalReversePayout: number,
  reverseBet: number,
): ControlCandidate[] {
  if (reverseBet <= 0) return cands;
  return cands.map((c) => {
    const payload = c.payload as TurntableFanBoDanPayload | undefined;
    const hand = payload?.hand;
    if (!hand) return c;
    const split = splitAreaLiability(table, hand, adapter, io);
    const kind = metaKind(reverseBet, split.reverse.payoutScore, naturalReversePayout);
    const electronicMeta: ElectronicOutcomeMeta = {
      kind,
      reversePayoutScore: split.reverse.payoutScore,
      normalPayoutScore: split.normal.payoutScore,
      payoutScore: split.normal.payoutScore + split.reverse.payoutScore,
    };
    return {
      ...c,
      payload: { ...payload, hand, electronicMeta } satisfies TurntableFanBoDanPayload,
    };
  });
}

function liabilityAdapterFromCtx(
  ctx: FanBoDanContext,
): Pick<BairenAdapter, "betNet"> | undefined {
  const adapter = ctx.adapter as Pick<BairenAdapter, "betNet"> | undefined;
  if (adapter && typeof adapter.betNet === "function") return adapter;
  return undefined;
}

export function createTurntableFanBoDanAdapter(): FanBoDanAdapter<ControlCandidate> {
  return {
    id: "turntable-fan-bo-dan",
    enabled(table) {
      return isArcadeTurntableTable(table);
    },
    transformCandidates(cands, ctx) {
      let out = ensureNaturalLoseWin(asControlCandidates(cands));
      out = rebalanceLose(out);
      const table = ctx.table as BairenEngineTable;
      const adapter = liabilityAdapterFromCtx(ctx);
      if (!adapter || !isArcadeTurntableTable(table)) return out;
      const natural = out.find((c) => c.id === "natural");
      const naturalHand = (natural?.payload as TurntableFanBoDanPayload | undefined)?.hand;
      if (!naturalHand) return out;
      const io = ctx.io as BairenEngineIO | undefined;
      const naturalSplit = splitAreaLiability(table, naturalHand, adapter, io);
      out = tagElectronicMeta(
        out,
        table,
        adapter,
        io,
        naturalSplit.reverse.payoutScore,
        naturalSplit.reverse.betScore,
      );
      return out;
    },
  };
}
