import type { Application, Request, Response, NextFunction, RequestHandler } from "express";
import type { Environment, RedisCommands } from "../../shared/types.ts";
import type { MatchServiceRow } from "./services/match-types.ts";
import type { MatchHistoryInput } from "./tournament-service-types.ts";
import type { TournamentAdminActor } from "../../shared/tournament-projection-types.ts";
import type { TournamentTablesService } from "./table-service-types.ts";
import type { TournamentScheduler } from "./scheduler-loop.ts";
import type { RoutingRuntime } from "../../shared/game-server-routing-types.ts";

export interface MatchHttpBody extends Record<string, unknown> {
  userId?: unknown;
  token?: unknown;
  userToken?: unknown;
  query?: MatchHistoryInput | null;
  match?: Record<string, unknown>;
}
export type MatchHttpRequest = Request<
  Record<string, string>,
  unknown,
  MatchHttpBody,
  Record<string, unknown>
> & {
  adminAgentId?: number;
  adminScope?: TournamentAdminActor;
  adminMatch?: MatchServiceRow;
};
export type MatchRouteWork = (
  request: MatchHttpRequest,
  response: Response<unknown>,
  next: NextFunction,
) => unknown;
export type MatchRouteHandler = RequestHandler<
  Record<string, string>,
  unknown,
  MatchHttpBody,
  Record<string, unknown>
>;
export interface MatchHttpRuntime {
  env?: Environment;
  hotVersion?: string | number;
  config: { tournament_scheduler?: unknown };
  bus?: { redis?: RedisCommands };
  rpc?: { bus?: { redis?: RedisCommands } };
  store: {
    listMatches?: unknown;
    listAwards(): Promise<unknown[]>;
    listBlinds(): Promise<unknown[]>;
  };
  log: { error(...args: unknown[]): void };
  tournamentTables?: TournamentTablesService;
  managedTournamentTables?: boolean;
  tournamentLoop?: Partial<TournamentScheduler> & { busy: boolean };
}
export interface MatchAppExports {
  createApp(runtime: import("../../shared/types.ts").GameRuntime): Promise<Application>;
}
/** Markup modules are still dynamic internally; the HTTP entry only consumes
 * their original string export. */
export interface MatchAdminMarkup {
  adminPage: string;
}
export interface MatchDirectoryExports {
  createGameServerDirectory: typeof import("../../shared/game-server-routing.ts").createGameServerDirectory;
}
export type MatchRoutingRuntime = RoutingRuntime;
export interface MatchHttpError {
  status?: unknown;
  message?: unknown;
}
