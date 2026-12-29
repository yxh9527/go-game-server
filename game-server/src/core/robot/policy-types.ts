/** Redis JSON shape written by govern; A only reads a tolerant snapshot. */
export type RobotPolicyMode = "on" | "off";

export interface RobotPolicyNonHundred {
  seating: string;
  maxHumansPerTable: number;
  botFill: string;
}

export interface RobotPolicyHundred {
  botsEnabled: boolean;
}

export interface RobotPolicyExemptions {
  mtt: boolean;
}

export interface RobotPolicy {
  mode: RobotPolicyMode;
  scope: string;
  agents: Readonly<Record<string, RobotPolicyMode>>;
  nonHundred: RobotPolicyNonHundred;
  hundred: RobotPolicyHundred;
  exemptions: RobotPolicyExemptions;
  version: number;
  updatedAt: number;
  updatedBy: string;
}

export interface RobotPolicyTableView {
  agentId?: number;
  mtt?: unknown;
  members?: readonly {
    uid?: number;
    bot?: boolean;
    point?: number;
    pendingDeparture?: boolean;
  }[];
}

export interface RobotPolicySessionView {
  userId?: number;
  bot?: boolean;
}

export interface RobotPolicyBus {
  get?(key: string): Promise<string | null | undefined>;
  getCache?(key: string): Promise<string | null | undefined>;
  redis?: { get?(key: string): Promise<string | null | undefined> };
  subscribe?(channel: string, fn: (message: string) => void): unknown;
}

export interface RobotPolicyStoreDeps {
  get(key: string): Promise<string | null | undefined>;
  subscribe(channel: string, fn: (message: string) => void): unknown;
  log?: {
    info?(...values: unknown[]): void;
    warn?(...values: unknown[]): void;
    error?(...values: unknown[]): void;
  };
}

export interface RobotPolicyStore {
  start(): Promise<void>;
  snapshot(): RobotPolicy;
  robotsEnabled(agentId?: number): boolean;
  hundredBotsEnabled(agentId?: number): boolean;
  maxHumansPerTable(table: RobotPolicyTableView): number;
  allowsHumanSeat(table: RobotPolicyTableView, session: RobotPolicySessionView): boolean;
}
