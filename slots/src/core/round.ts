import type { SlotRecord } from "../rpc/types";
import { SpinError, type BaseLogic, type RandomInt } from "./baseLogic";

export interface SpinInput {
  id: string;
  cs: number;
  ml: number;
}
export interface SpinState {
  sid: string;
  psid: string;
  cs: number;
  ml: number;
  bl: number;
  blb: number;
  blab: number;
}

export interface RoundGame<R extends SpinInput, S extends SpinState> extends BaseLogic<R, S> {
  gameInfo(cents: number, previous?: S, currency?: string): S;
  complete(state: S): boolean;
  events(first: S, count: number, last: NoInfer<S>, turns: readonly Turn<NoInfer<S>>[]): number[];
  genRecord(state: S, bt: number): SlotRecord["bd"][number];
  planRound?(request: R, previous: S, cents: number, now: number, sid: () => string, random: RandomInt): Plan<S>;
  choose?(plan: Plan<S>, now: number, request?: R): Plan<S>;
  choiceValue?(request: R): number;
}

export interface Turn<S> {
  state: S;
  payout: number;
  bt: number;
}
export interface Choice<S> {
  deadline: number;
  automatic: number;
  branches: Record<number, { spins: Turn<S>[]; payout: number }>;
}

export interface Plan<S> {
  spins: Turn<S>[];
  reserve: number;
  debit: number;
  choice?: Choice<S>;
}

/** 统一校验付费资格、余额并生成首把，后续预占由各自的续转规则计算。 */
export function paidPlan<R extends SpinInput, S extends SpinState>(
  game: RoundGame<R, S>, request: R, previous: S, cents: number,
  now: number, sid: () => string, random: RandomInt,
): Plan<S> {
  const paid = game.accept(request, previous);
  if (paid.debit <= 0) throw new SpinError("INVALID_PAID_SPIN");
  if (cents < paid.debit) throw new SpinError("INSUFFICIENT_BALANCE");
  const first = paid.draw(sid(), cents - paid.debit, random);
  return { spins: [{ ...first, bt: now }], debit: paid.debit, reserve: 0 };
}

/** 一次生成普通局和所有免费加转。异常长链在扣款前拒绝，不截断已受理局。 */
export function generateRound<R extends SpinInput, S extends SpinState>(
  game: RoundGame<R, S>,
  request: R,
  previous: S,
  cents: number,
  now: number,
  sid: () => string,
  random: RandomInt,
): Plan<S> {
  if (game.planRound) return game.planRound(request, previous, cents, now, sid, random);
  const plan = paidPlan(game, request, previous, cents, now, sid, random);
  let prior = plan.spins[0].state;
  while (!game.complete(prior)) {
    if (plan.spins.length >= 2048) throw new SpinError("ROUND_TOO_LONG");
    const free = game.accept({ ...request, id: prior.sid }, prior);
    if (free.debit !== 0) throw new SpinError("INVALID_FREE_SPIN");
    const next = free.draw(sid(), Math.round(prior.bl * 100), random);
    plan.reserve += next.payout;
    plan.spins.push({ ...next, bt: now });
    prior = next.state;
  }
  return plan;
}
