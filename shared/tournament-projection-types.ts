import type { TournamentClock, TournamentRegistrationRow } from "./tournament-blinds-types.ts";
import type { Request } from "express";

export interface TournamentEliminationInput {
  uid?: unknown;
  point?: unknown;
  openingPoint?: unknown;
}
export interface TournamentEliminatedPlayer {
  uid: number;
  point: 0;
  openingPoint: number;
}
export interface TournamentEliminationGroup<T = unknown> {
  openingPoint: number;
  players: (T & TournamentEliminatedPlayer)[];
}
export interface TournamentEliminationOrder {
  <T>(players: readonly T[]): (T & TournamentEliminatedPlayer)[];
  (players: unknown): TournamentEliminatedPlayer[];
}
export interface TournamentFinalRankInput {
  userId?: unknown;
  uid?: unknown;
  rank?: unknown;
}
export type TournamentAdminKind = "agent" | "platform" | "dev";
export interface TournamentAdminActor {
  agentId: number;
  kind: TournamentAdminKind;
}
export interface TournamentTermination {
  reason: string;
  actor: TournamentAdminActor;
}
export interface TournamentAdminPayment {
  userId?: number;
  status?: string;
  lastError?: unknown;
  plan?: { userId?: number } | null;
}
export interface TournamentAdminEntry extends TournamentAdminPayment {
  reentries?: TournamentAdminPayment[];
}
export interface TournamentSnapshotEntry extends TournamentAdminEntry {
  userId: number;
  name?: string;
  avatar?: unknown;
  points?: number;
  rank?: number;
  roomId?: number;
  plan: { userId?: number; gold: number; service: number; currency: string };
}
export interface TournamentProjectionRow extends TournamentRegistrationRow {
  id?: unknown;
}
export interface TournamentManualPause extends Record<string, unknown> {
  paused: boolean;
  version: number;
}
export interface TournamentProjectionState<
  E extends TournamentAdminEntry = TournamentSnapshotEntry,
> extends Record<string, unknown> {
  seq?: number;
  registrations?: Record<string, E>;
  tables?: unknown[];
  clock?: TournamentClock;
  frozenBlinds?: unknown;
  gameServerInstanceId?: string;
  archived?: unknown;
  manualPause?: TournamentManualPause;
  termination?: { reason: string; at: number; actor?: TournamentAdminActor };
  invalidated?: { reason: string; at: number; [field: string]: unknown };
  prizes?: TournamentAdminPayment[];
  cancelReason?: string;
}
export interface TournamentAdminAgent {
  agent_id?: unknown;
  token?: unknown;
}
export interface TournamentAdminRuntime {
  env?: string;
  config?: { admin_token?: unknown; admin_agents?: unknown; [field: string]: unknown };
}
export interface TournamentAdminBody {
  agent_id?: unknown;
  match?: { agent_id?: unknown } | null;
}
export type TournamentAdminRequest = Request<
  Record<string, string>,
  unknown,
  TournamentAdminBody,
  Record<string, unknown>
> & {
  adminAgentId?: number;
  adminScope?: TournamentAdminActor;
};
