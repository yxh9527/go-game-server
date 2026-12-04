export interface TournamentBlindLevel extends Record<string, unknown> {
  type: number;
  level?: number;
  min: number;
  max: number;
  bet: number;
  interval: number;
}
export interface TournamentClock {
  delayMs?: number;
  completedRestIndex?: number | null;
  waitingIndex?: number | null;
  restUntil?: number;
  pauseRequested?: boolean;
  pauseAt?: number | null;
  registrationDelayMs?: number;
  autoPauseIndex?: number | null;
  autoBoundaryAt?: number;
  completedPauseIndex?: number;
  currentBlindLv?: number | null;
  nextBlindAt?: number;
  bigBlind?: number;
}
export interface TournamentBlindConfig {
  startedAt: number;
  levels: TournamentBlindLevel[];
}
export interface TournamentClockTable {
  hand?: unknown;
  phase?: string;
  startAt: number;
  mtt: { clock?: TournamentClock; closed?: boolean; paused?: boolean };
}
export interface TournamentClockMatch {
  config: TournamentBlindConfig;
  clock?: TournamentClock;
  tables: TournamentClockTable[];
  finished?: boolean;
}
export interface TournamentRegistrationRow extends Record<string, unknown> {
  state?: unknown;
  start_time?: unknown;
  delay_register_level?: unknown;
  delay_register_time?: unknown;
  rebuy_time?: unknown;
  invalidated?: unknown;
}
export interface TournamentRegistrationClock extends TournamentClock {}
export interface TournamentRegistrationEntry {
  late?: unknown;
  reentry?: unknown;
  reentryNumber?: unknown;
}
