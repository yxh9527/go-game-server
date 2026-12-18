import type {
  RobotPolicy,
  RobotPolicyMode,
  RobotPolicySessionView,
  RobotPolicyStore,
  RobotPolicyStoreDeps,
  RobotPolicyTableView,
} from "./policy-types";

export const ROBOT_POLICY_KEY = "gogame:robot_policy";
export const ROBOT_POLICY_NOTIFY = "gogame:robot_policy:notify";

export type {
  RobotPolicy,
  RobotPolicyMode,
  RobotPolicySessionView,
  RobotPolicyStore,
  RobotPolicyStoreDeps,
  RobotPolicyTableView,
} from "./policy-types";

export function defaultRobotPolicy(): RobotPolicy {
  return {
    mode: "off",
    scope: "global",
    nonHundred: {
      seating: "one_human_n_bots",
      maxHumansPerTable: 1,
      botFill: "to_min_people",
    },
    hundred: { botsEnabled: true },
    exemptions: { mtt: true },
    version: 1,
    updatedAt: 0,
    updatedBy: "",
  };
}

function asObject(raw: unknown): Record<string, unknown> | null {
  if (raw == null || raw === "") return null;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  return null;
}

function finiteNumber(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function parseMode(value: unknown): RobotPolicyMode {
  return value === "on" ? "on" : "off";
}

/** Tolerant parse: bad/missing fields fall back to the safe off default. */
export function parseRobotPolicy(raw: unknown): RobotPolicy {
  const base = defaultRobotPolicy();
  const data = asObject(raw);
  if (!data) return base;
  const nonHundred = asObject(data.nonHundred) || {};
  const hundred = asObject(data.hundred) || {};
  const exemptions = asObject(data.exemptions) || {};
  return {
    mode: parseMode(data.mode),
    scope: typeof data.scope === "string" && data.scope ? data.scope : base.scope,
    nonHundred: {
      seating:
        typeof nonHundred.seating === "string" && nonHundred.seating
          ? nonHundred.seating
          : base.nonHundred.seating,
      maxHumansPerTable: Math.max(
        1,
        Math.floor(finiteNumber(nonHundred.maxHumansPerTable, base.nonHundred.maxHumansPerTable)),
      ),
      botFill:
        typeof nonHundred.botFill === "string" && nonHundred.botFill
          ? nonHundred.botFill
          : base.nonHundred.botFill,
    },
    hundred: {
      botsEnabled: hundred.botsEnabled !== false && hundred.botsEnabled !== 0,
    },
    exemptions: {
      mtt: exemptions.mtt !== false && exemptions.mtt !== 0,
    },
    version: Math.max(0, Math.floor(finiteNumber(data.version, base.version))),
    updatedAt: Math.max(0, Math.floor(finiteNumber(data.updatedAt, base.updatedAt))),
    updatedBy: typeof data.updatedBy === "string" ? data.updatedBy : base.updatedBy,
  };
}

export function policyRobotsEnabled(policy: RobotPolicy): boolean {
  return policy.mode === "on";
}

export function policyHundredBotsEnabled(policy: RobotPolicy): boolean {
  return policy.mode === "on" && policy.hundred.botsEnabled !== false;
}

export function policyMaxHumansPerTable(
  policy: RobotPolicy,
  table: RobotPolicyTableView,
): number {
  if (policy.mode !== "on") return Number.POSITIVE_INFINITY;
  if (table.mtt && policy.exemptions.mtt) return Number.POSITIVE_INFINITY;
  return policy.nonHundred.maxHumansPerTable || 1;
}

export function policyAllowsHumanSeat(
  policy: RobotPolicy,
  table: RobotPolicyTableView,
  session: RobotPolicySessionView,
): boolean {
  if (session.bot) return true;
  const uid = Number(session.userId);
  if (
    Number.isFinite(uid) &&
    table.members?.some((member) => Number(member.uid) === uid && !member.bot)
  ) {
    return true;
  }
  const max = policyMaxHumansPerTable(policy, table);
  if (!Number.isFinite(max)) return true;
  const humans = (table.members || []).filter((member) => !member.bot).length;
  return humans < max;
}

/** Boot injects the live store; unset keeps legacy unit-test behavior. */
let provider: (() => RobotPolicy) | null = null;

export function setRobotPolicyProvider(next: (() => RobotPolicy) | null): void {
  provider = next;
}

export function getRobotPolicy(): RobotPolicy | null {
  return provider ? provider() : null;
}

export function robotsEnabled(): boolean {
  const policy = getRobotPolicy();
  return policy ? policyRobotsEnabled(policy) : true;
}

/**
 * mode=on seat tables stay independent (one human each).
 * Unset provider keeps legacy multi-human packing for unit tests.
 * Hundred games never use the seat room pool.
 */
export function independentHumanRooms(): boolean {
  const policy = getRobotPolicy();
  return policy ? policyRobotsEnabled(policy) : false;
}

export function hundredBotsEnabled(): boolean {
  const policy = getRobotPolicy();
  return policy ? policyHundredBotsEnabled(policy) : true;
}

export function maxHumansPerTable(table: RobotPolicyTableView): number {
  const policy = getRobotPolicy();
  return policy ? policyMaxHumansPerTable(policy, table) : Number.POSITIVE_INFINITY;
}

export function allowsHumanSeat(
  table: RobotPolicyTableView,
  session: RobotPolicySessionView,
): boolean {
  const policy = getRobotPolicy();
  return policy ? policyAllowsHumanSeat(policy, table, session) : true;
}

export function createRobotPolicyStore(deps: RobotPolicyStoreDeps): RobotPolicyStore {
  let current = defaultRobotPolicy();
  let started = false;

  const apply = (raw: unknown) => {
    current = parseRobotPolicy(raw);
  };

  const refresh = async () => {
    try {
      apply(await deps.get(ROBOT_POLICY_KEY));
    } catch (error) {
      deps.log?.warn?.("robot policy load failed", error);
    }
  };

  return {
    async start() {
      if (started) return;
      started = true;
      await refresh();
      deps.subscribe(ROBOT_POLICY_NOTIFY, () => {
        void refresh();
      });
    },
    snapshot() {
      return current;
    },
    robotsEnabled() {
      return policyRobotsEnabled(current);
    },
    hundredBotsEnabled() {
      return policyHundredBotsEnabled(current);
    },
    maxHumansPerTable(table) {
      return policyMaxHumansPerTable(current, table);
    },
    allowsHumanSeat(table, session) {
      return policyAllowsHumanSeat(current, table, session);
    },
  };
}

/** Wire Redis get/subscribe from the existing bus surface. */
export function robotPolicyBusDeps(
  bus: {
    getCache?(key: string): Promise<string | null | undefined>;
    redis?: { get?(key: string): Promise<string | null | undefined> } | null;
    subscribe?(channel: string, fn: (message: string) => void): unknown;
  },
  log?: RobotPolicyStoreDeps["log"],
): RobotPolicyStoreDeps {
  return {
    async get(key) {
      if (typeof bus.getCache === "function") return bus.getCache(key);
      const redisGet = bus.redis?.get;
      if (typeof redisGet === "function") return redisGet.call(bus.redis, key);
      return null;
    },
    subscribe(channel, fn) {
      bus.subscribe?.(channel, fn);
    },
    log,
  };
}
