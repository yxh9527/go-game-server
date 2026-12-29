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

/** Missing Redis policy: local/dev defaults to on; production stays off until admin sets it. */
export function defaultRobotPolicy(options?: { isDev?: boolean }): RobotPolicy {
  return {
    mode: options?.isDev ? "on" : "off",
    scope: "global",
    agents: {},
    nonHundred: {
      // 0 = no human-count cap (pack by seat capacity only); camp control still applies.
      seating: "n_human_n_bots",
      maxHumansPerTable: 0,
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

/** Tolerant parse: bad/missing fields fall back to defaults (dev→on, else off). */
export function parseRobotPolicy(raw: unknown, options?: { isDev?: boolean }): RobotPolicy {
  const base = defaultRobotPolicy(options);
  const data = asObject(raw);
  if (!data) return base;
  const nonHundred = asObject(data.nonHundred) || {};
  const hundred = asObject(data.hundred) || {};
  const exemptions = asObject(data.exemptions) || {};
  const agents: Record<string, RobotPolicyMode> = {};
  for (const [id, mode] of Object.entries(asObject(data.agents) || {})) {
    if (/^[1-9][0-9]*$/.test(id) && (mode === "on" || mode === "off")) agents[id] = mode;
  }
  return {
    mode: parseMode(data.mode),
    agents,
    scope: typeof data.scope === "string" && data.scope ? data.scope : base.scope,
    nonHundred: {
      seating:
        typeof nonHundred.seating === "string" && nonHundred.seating
          ? nonHundred.seating
          : base.nonHundred.seating,
      // 0 / negative / missing → unlimited humans; positive → hard cap.
      maxHumansPerTable: (() => {
        const n = Math.floor(
          finiteNumber(nonHundred.maxHumansPerTable, base.nonHundred.maxHumansPerTable),
        );
        return n <= 0 ? 0 : Math.max(1, n);
      })(),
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

export function policyRobotsEnabled(policy: RobotPolicy, agentId?: number): boolean {
  const mode = agentId !== undefined && Number.isSafeInteger(agentId) && agentId > 0
    ? policy.agents[agentId]
    : undefined;
  return (mode ?? policy.mode) === "on";
}

export function policyHundredBotsEnabled(policy: RobotPolicy, agentId?: number): boolean {
  return policyRobotsEnabled(policy, agentId) && policy.hundred.botsEnabled !== false;
}

export function policyMaxHumansPerTable(
  policy: RobotPolicy,
  table: RobotPolicyTableView,
): number {
  if (!policyRobotsEnabled(policy, table.agentId)) return Number.POSITIVE_INFINITY;
  if (table.mtt && policy.exemptions.mtt) return Number.POSITIVE_INFINITY;
  const max = policy.nonHundred.maxHumansPerTable;
  // 0 = product "真人不做限制"
  if (!Number.isFinite(max) || max <= 0) return Number.POSITIVE_INFINITY;
  return max;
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

export function robotsEnabled(agentId?: number): boolean {
  const policy = getRobotPolicy();
  return policy ? policyRobotsEnabled(policy, agentId) : true;
}

/**
 * Only when robots are on AND a finite human cap is configured.
 * Default (unlimited humans) uses normal occupancy packing.
 * Hundred games never use the seat room pool.
 */
export function independentHumanRooms(agentId?: number): boolean {
  const policy = getRobotPolicy();
  if (!policy || !policyRobotsEnabled(policy, agentId)) return false;
  return Number.isFinite(policyMaxHumansPerTable(policy, { agentId }));
}

// A table packed while robots were off can finish playing with its existing humans.
export function seatRobotsEnabled(table: RobotPolicyTableView): boolean {
  if (!robotsEnabled(table.agentId)) return false;
  const members = table.members || [];
  const max = maxHumansPerTable(table);
  return members.length <= max || members.filter((member) => !member.bot).length <= max;
}

/** Product: bots vacate when seated humans ≥ this count. */
export const SEAT_BOT_VACATE_HUMAN_COUNT = 3;
/** Product: bots may join/fill only when seated humans ≤ this count. */
export const SEAT_BOT_FILL_HUMAN_COUNT = 1;

export function seatedHumanCount(table: RobotPolicyTableView): number {
  return (table.members || []).filter(
    (member) => !member.bot && (member.point == null || member.point > 0) && !member.pendingDeparture,
  ).length;
}

/** Humans ≥ 3 → robots should fold/stand and leave. */
export function shouldSeatBotsVacate(table: RobotPolicyTableView): boolean {
  return seatRobotsEnabled(table) && seatedHumanCount(table) >= SEAT_BOT_VACATE_HUMAN_COUNT;
}

/** Humans ≤ 1 → robots may join to fill minPeople/target. */
export function shouldSeatBotsFill(table: RobotPolicyTableView): boolean {
  return seatRobotsEnabled(table) && seatedHumanCount(table) <= SEAT_BOT_FILL_HUMAN_COUNT;
}

export function hundredBotsEnabled(agentId?: number): boolean {
  const policy = getRobotPolicy();
  return policy ? policyHundredBotsEnabled(policy, agentId) : true;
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

const ROBOT_POLICY_RECONCILE_MS = 30_000;

export function createRobotPolicyStore(
  deps: RobotPolicyStoreDeps,
  options?: { isDev?: boolean },
): RobotPolicyStore {
  const isDev = Boolean(options?.isDev);
  let current = defaultRobotPolicy({ isDev });
  let started = false;
  let reconcileTimer: ReturnType<typeof setInterval> | null = null;

  const apply = (raw: unknown) => {
    // Empty Redis → keep env default (dev on / prod off), do not force off.
    if (raw == null || raw === "") {
      current = defaultRobotPolicy({ isDev });
      return;
    }
    current = parseRobotPolicy(raw, { isDev });
  };

  const refresh = async () => {
    try {
      apply(await deps.get(ROBOT_POLICY_KEY));
    } catch (error) {
      deps.log?.warn?.("robot policy load failed", error);
    }
  };

  /** GET Redis and apply only when version differs — covers missed notify. */
  const reconcile = async () => {
    try {
      const raw = await deps.get(ROBOT_POLICY_KEY);
      const next = parseRobotPolicy(raw);
      if (next.version !== current.version || next.updatedAt !== current.updatedAt) {
        current = next;
      }
    } catch (error) {
      deps.log?.warn?.("robot policy reconcile failed", error);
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
      reconcileTimer = setInterval(() => {
        void reconcile();
      }, ROBOT_POLICY_RECONCILE_MS);
      reconcileTimer.unref?.();
    },
    snapshot() {
      return current;
    },
    robotsEnabled(agentId) {
      return policyRobotsEnabled(current, agentId);
    },
    hundredBotsEnabled(agentId) {
      return policyHundredBotsEnabled(current, agentId);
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
