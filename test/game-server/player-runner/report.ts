import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { PlayerError, type Row } from "./wire";

export type Ledger = {
  rounds: number;
  wins: number;
  losses: number;
  draws: number;
  net: number;
  stake: number;
  payout: number;
  carryIn: number;
  carryOut: number;
  missingStake: number;
  exposure: number;
  automaticHands: number;
  wallet?: number;
  tablePoints?: number;
  hallBalanceReconciled?: boolean;
};
export type Group = {
  account: string;
  currency: string;
  game: string;
  roomId: number;
  config: number;
  playMode: number;
};
export type Settlement = {
  net: number;
  stake?: number;
  actions?: number;
  wallet?: number;
  tablePoints?: number;
};
export function createReport(directory: string, seed: number) {
  mkdirSync(directory, { recursive: true });
  const run = randomUUID();
  const events = join(directory, run + ".events.jsonl");
  const summaries = join(directory, run + ".summary.jsonl");
  const ledgers = new Map<string, { group: Group; ledger: Ledger }>();
  const errors = new Map<string, { count: number; first: Row }>();
  const settled = new Set<string>();
  const areaCoverage = new Map<
    string,
    {
      group: Group;
      areas: Map<
        number,
        {
          offered: number;
          sent: number;
          accepted: number;
          settled: number;
          skipped: number;
          closed: number;
        }
      >;
    }
  >();
  const actionCounts = new Map<
    string,
    { group: Group; actions: Map<string, { offered: number; sent: number }> }
  >();
  const totals = new Map<string, { net: number; exposure: number; reserved: number }>();
  let baseline = new Map<string, Ledger>();
  const secrets = new Set<string>();
  const redact = (message: string) => {
    for (const secret of secrets) if (secret) message = message.replaceAll(secret, "[redacted]");
    return message
      .replace(/(?:https?|wss?):\/\/[^\s)]+/gi, "[URL]")
      .replace(/\b(token|userToken|param|key)=[^\s&]+/gi, "$1=[redacted]");
  };
  const event = (kind: string, data: object = {}) => {
    const line = { at: new Date().toISOString(), run, kind, ...data };
    appendFileSync(events, JSON.stringify(line) + "\n");
    return line;
  };
  event("start", { seed });
  const keyOf = (group: Group) => JSON.stringify(group);
  function forGroup(group: Group) {
    const key = keyOf(group);
    let row = ledgers.get(key);
    if (!row) {
      row = {
        group,
        ledger: {
          rounds: 0,
          wins: 0,
          losses: 0,
          draws: 0,
          net: 0,
          stake: 0,
          payout: 0,
          carryIn: 0,
          carryOut: 0,
          missingStake: 0,
          exposure: 0,
          automaticHands: 0,
        },
      };
      ledgers.set(key, row);
    }
    return row.ledger;
  }
  function accountTotal(group: Group) {
    const key = JSON.stringify([group.account, group.currency]);
    let total = totals.get(key);
    if (!total) {
      total = { net: 0, exposure: 0, reserved: 0 };
      totals.set(key, total);
    }
    return total;
  }
  function area(
    group: Group,
    id: number,
    step: "offered" | "sent" | "accepted" | "settled" | "skipped" | "closed",
  ) {
    const key = keyOf(group);
    const existing = areaCoverage.get(key) ?? { group, areas: new Map() };
    areaCoverage.set(key, existing);
    const metric = existing.areas.get(id) ?? {
      offered: 0,
      sent: 0,
      accepted: 0,
      settled: 0,
      skipped: 0,
      closed: 0,
    };
    metric[step]++;
    existing.areas.set(id, metric);
    return metric;
  }
  function action(group: Group, label: string, step: "offered" | "sent") {
    const key = keyOf(group);
    const row = actionCounts.get(key) ?? { group, actions: new Map() };
    actionCounts.set(key, row);
    const metric = row.actions.get(label) ?? { offered: 0, sent: 0 };
    metric[step]++;
    row.actions.set(label, metric);
  }
  function settle(group: Group, key: string | number, data: Settlement) {
    const id = JSON.stringify([group.account, group.currency, group.game, group.roomId, key]);
    if (settled.has(id)) return false;
    settled.add(id);
    const s = forGroup(group);
    s.rounds++;
    s.net += data.net;
    accountTotal(group).net += data.net;
    s[data.net > 0 ? "wins" : data.net < 0 ? "losses" : "draws"]++;
    if (data.stake === undefined) s.missingStake++;
    else {
      s.stake += data.stake;
      s.payout += data.stake + data.net;
    }
    if (data.actions === 0) s.automaticHands++;
    if (data.wallet !== undefined) s.wallet = data.wallet;
    if (data.tablePoints !== undefined) s.tablePoints = data.tablePoints;
    event("settlement", { ...group, key, ...data, evidence: "client" });
    return true;
  }
  function error(context: Row, cause: unknown) {
    const e = cause instanceof Error ? cause : new Error(String(cause));
    const kind = cause instanceof PlayerError ? cause.kind : "program";
    const message = redact(e.message);
    const record = {
      ...context,
      message,
      ...(cause instanceof PlayerError
        ? { msgid: cause.msgid ?? context.msgid, serverCode: cause.serverCode }
        : { stack: redact(e.stack ?? message) }),
    };
    const key = JSON.stringify([
      context.game,
      context.stage,
      kind,
      cause instanceof PlayerError ? (cause.msgid ?? context.msgid) : context.msgid,
      message,
    ]);
    const existing = errors.get(key);
    if (existing) existing.count++;
    else errors.set(key, { count: 1, first: record });
    console.error(
      JSON.stringify(event("error", { ...record, category: kind, duplicate: !!existing })),
    );
  }
  function summary(final = false) {
    const scalarFields = [
      "rounds",
      "wins",
      "losses",
      "draws",
      "net",
      "stake",
      "payout",
      "carryIn",
      "carryOut",
      "missingStake",
      "automaticHands",
    ] as const;
    const window = [...ledgers.entries()].map(([key, { group, ledger }]) => ({
      ...group,
      ...Object.fromEntries(
        scalarFields.map((field) => [field, ledger[field] - (baseline.get(key)?.[field] ?? 0)]),
      ),
    }));
    const data = {
      at: new Date().toISOString(),
      run,
      seed,
      final,
      evidence: "client",
      window,
      players: [...ledgers.values()].map(({ group, ledger }) => ({ ...group, ...ledger })),
      coverage: [...areaCoverage.values()].map(({ group, areas }) => ({
        ...group,
        areas: Object.fromEntries(areas),
        missing: [...areas].filter(([, m]) => m.offered && !m.settled).map(([id]) => id),
        neverOpened: [...areas].filter(([, m]) => !m.offered).map(([id]) => id),
      })),
      actions: [...actionCounts.values()].map(({ group, actions }) => ({
        ...group,
        actions: Object.fromEntries(actions),
      })),
      errors: [...errors.values()],
    };
    appendFileSync(summaries, JSON.stringify(data) + "\n");
    console.log(JSON.stringify(data));
    baseline = new Map([...ledgers].map(([key, { ledger }]) => [key, { ...ledger }]));
  }
  return {
    event,
    forGroup,
    accountTotal,
    area,
    covered: (account: string, game: string) => {
      const groups = [...areaCoverage.values()].filter(
        (row) => row.group.account === account && row.group.game === game,
      );
      return (
        groups.length > 0 &&
        groups.every(({ areas }) => {
          const open = [...areas.values()].filter((a) => a.offered > 0);
          return open.length > 0 && open.every((a) => a.settled > 0);
        })
      );
    },
    action,
    settle,
    error,
    summary,
    events,
    summaries,
    protect: (secret: string) => {
      secrets.add(secret);
      secrets.add(encodeURIComponent(secret));
    },
  };
}
export type Report = ReturnType<typeof createReport>;
