import type { Group, Report } from "./report";
import { PlayerError, type Wire } from "./wire";

export type Limits = { maxSingle: number; maxTotal: number; maxLoss: number };
export type RoomRun = {
  group: Group;
  roomType: number;
  uid: number;
  wire: Wire;
  report: Report;
  limits: Limits;
  rng: () => number;
  rounds: number;
  timeout: number;
  wallet: number;
  carry: readonly number[];
  stopped: () => boolean;
  state: { stage: string; inning?: number; msgid?: number };
};

export function remaining(run: RoomRun) {
  const total = run.report.accountTotal(run.group);
  return Math.max(
    0,
    Math.min(
      run.limits.maxTotal - total.exposure - total.reserved,
      run.limits.maxLoss + Math.min(0, total.net) - total.reserved,
    ),
  );
}

export function reserve(run: RoomRun, amount: number) {
  if (amount <= 0 || amount > remaining(run))
    throw new PlayerError("超出累计投入或亏损上限", "blocked");
  const total = run.report.accountTotal(run.group);
  const ledger = run.report.forGroup(run.group);
  ledger.exposure += amount;
  total.reserved += amount;
  return (spent: number) => {
    total.reserved -= amount;
    ledger.exposure -= amount;
    total.exposure += spent;
  };
}
