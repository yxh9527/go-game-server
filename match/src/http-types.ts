import type { Application, Request, Response, NextFunction, RequestHandler } from "express";
import type { Environment, RedisCommands } from "../../shared/types";
import type { MatchServiceRow } from "./services/match-types";
import type { MatchHistoryInput } from "./tournament-service-types";
import type { TournamentAdminActor } from "../../shared/tournament-projection-types";
import type { TournamentTablesService } from "./table-service-types";
import type { TournamentScheduler } from "./scheduler-loop";
import type { RoutingRuntime } from "../../shared/game-server-routing-types";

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
  tournamentLoop?: TournamentScheduler;
}
export interface MatchAppExports {
  createApp(runtime: import("../../shared/types").GameRuntime): Promise<Application>;
}
export type MatchRoutingRuntime = RoutingRuntime;
export interface MatchHttpError {
  status?: unknown;
  message?: unknown;
}
