import type { Environment } from "../../shared/types.ts";
import type { MatchOrchestrationRow } from "./orchestration-types.ts";
import type { MatchPaymentAuthority } from "./registration-types.ts";
import type { TournamentPaymentAuthority } from "../../shared/tournament-payment-types.ts";
import type { TournamentTablesService } from "./table-service-types.ts";
import type { UserCenterSource } from "../../shared/user-center-types.ts";

export interface MatchIdentifyInput {
  userId?: unknown;
  token?: unknown;
  userToken?: unknown;
}
export interface MatchHistoryInput extends Record<string, unknown> {
  kind?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  roomId?: unknown;
}
export interface MatchHistoryScope extends Record<string, unknown> {
  userId: number;
  agentId: number;
  currency: string;
}
/** These are existing gateway capabilities. The business keeps its original
 * identity and range checks; this is not a new decoder for remote JSON. */
export interface MatchPlayerGateway {
  authenticate(token: string, uid: number): Promise<{ success: unknown; userId: unknown }>;
  getLoginData(uid: number): Promise<{
    agentId?: unknown;
    userName?: string;
    avatar?: unknown;
    currency?: string | { symbol?: string };
  }>;
  getUserCenter(scope: MatchHistoryScope): Promise<UserCenterSource>;
}
export interface MatchMainRuntime {
  env?: Environment;
  hotVersion?: string | number;
  clock?: () => number;
  config?: { tournament_failure_timeout_ms?: unknown };
  store: {
    listMatches(): Promise<MatchOrchestrationRow[]>;
    getMatch(id: number): Promise<MatchOrchestrationRow | null>;
  };
  rpc: { gateway: MatchPlayerGateway; common?: Partial<TournamentPaymentAuthority> };
  matchPayments?: MatchPaymentAuthority;
  tournamentTables?: TournamentTablesService;
}
