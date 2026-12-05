import { readFile } from "node:fs/promises";
import path from "node:path";
import type { GameDefinition, GameRuntime, Logger, RoomConfig, RoomState } from "../../shared/types";
import type { CatalogEntry, GameCatalog } from "./games/catalog-types";
import { assertCompatibleSeatFunding, seatFundingOf } from "./core/seat/funding-policy";
import type { TournamentGame, TournamentGameRelease } from "./core/tournament/types";

const roomGame = Symbol("room game release");
const roomCreationGames = new WeakMap<GameRuntime, GameReleases["gameOf"]>();
type BoundRoom = { [roomGame]?: CatalogEntry };

export function boundRoomGame(table: object): CatalogEntry | undefined {
  return (table as BoundRoom)[roomGame];
}

export function bindRoomGame<T extends object>(table: T, game: { kind: string }): T {
  if (game.kind !== "slots") {
    // A table field, not a separate registry: wallet rollback restores its descriptor.
    Object.defineProperty(table, roomGame, { value: game, configurable: true });
  }
  return table;
}

export function gameForNewRoom(runtime: GameRuntime, roomType: number): CatalogEntry | null {
  return roomCreationGames.get(runtime)?.(roomType) ?? null;
}

type GameLoader = (directory: string) => Promise<{ loadGames(): Promise<GameCatalog> }>;
interface ReleaseOptions {
  directory?: string;
  runtime?: GameRuntime;
  load?: GameLoader;
  log?: Pick<Logger, "info" | "warn">;
}
export interface GameReleaseRounds {
  atBoundary(table: RoomState, now: number): CatalogEntry | null;
  pending(table: RoomState): boolean;
}
export interface GameReleases extends GameReleaseRounds {
  refresh(): Promise<void> | undefined;
  refreshSlotRelease(): Promise<void>;
  gameOf(roomType: unknown, table?: object): CatalogEntry | null;
  tournamentGame(id?: string): Promise<TournamentGameRelease>;
}
interface RoundTable {
  roomType: number;
  roomId: number;
  kind: CatalogEntry["kind"];
  mtt?: unknown;
  playMode?: number;
  closing?: boolean;
  retired?: boolean;
  hand?: object | null;
  phase?: string;
  startAt?: number;
  standby?: boolean;
  admissionTask?: unknown;
  roundAdmission?: unknown;
  partialCarryOut?: unknown;
  partialCarryOutTask?: unknown;
  members?: readonly { pendingDeparture?: unknown }[];
  state?: number;
  phaseEndsAt?: number;
  hundredCycleTask?: unknown;
  hundredPhaseIndex?: number;
  hundredBankers?: { task?: unknown; refunds?: readonly unknown[] };
  preparedHand?: object | null;
  lastResult?: object | null;
  playerBets?: ReadonlyMap<unknown, unknown>;
  smartTasks?: ReadonlyMap<unknown, { pendingInning?: unknown; activeAttempt?: unknown }>;
  cfg: RoomConfig;
  config: GameDefinition;
  roomRules?: unknown;
  rules?: unknown;
}
interface RoundPolicy {
  roomPolicy?(table: RoomState): unknown;
  rulesForRoom?(row: RoomConfig, config: GameDefinition): unknown;
  phasesFor?(table: RoomState): readonly { state: number; cycle?: number }[] | undefined;
}

function isTournamentGame(game: CatalogEntry | undefined): game is CatalogEntry & TournamentGame {
  return game?.kind === "normal" && Number.isSafeInteger(game.config.maxPeople) &&
    "queueStart" in game && typeof game.queueStart === "function" &&
    "watch" in game && typeof game.watch === "function" &&
    "roomInfo" in game && typeof game.roomInfo === "function";
}

function sameNumbers(values: readonly number[], original: readonly number[]): boolean {
  return Array.isArray(values) && values.length === original.length &&
    original.every((value, index) => values[index] === value);
}

function validateCatalog(base: GameCatalog, candidate: GameCatalog): void {
  if (candidate.byRoomType.size !== base.byRoomType.size) throw new Error("Room types changed");
  for (const [roomType, original] of base.byRoomType) {
    const game = candidate.byRoomType.get(roomType);
    if (
      !game ||
      game.id !== original.id ||
      game.kind !== original.kind ||
      game.roomTypes.length !== original.roomTypes.length ||
      !game.roomTypes.every((id, index) => id === original.roomTypes[index]) ||
      !game.config ||
      typeof game.createTable !== "function" ||
      typeof game.tick !== "function" ||
      typeof game.onMessage !== "function" ||
      // The authority's paid tickets have no rules-version field. A pending
      // serial must remain claimable (and verifiable) after publish or rollback.
      (game.kind === "slots" && (original.kind !== "slots" ||
        game.config.ticketKind !== original.config.ticketKind ||
        game.config.winSymbol !== original.config.winSymbol ||
        !sameNumbers(game.config.denominations, original.config.denominations) ||
        !sameNumbers(game.config.winMultipliers, original.config.winMultipliers) ||
        game.ticketRules?.evaluate !== original.ticketRules.evaluate ||
        typeof game.ticketRules.prepareCandidates !== "function")) ||
      (roomType === 101 && (!isTournamentGame(game) || game.config.maxPeople !== original.config.maxPeople)) ||
      (game.kind === "normal" && (original.kind !== "normal" ||
        typeof game.seatFundingMode !== "function" || game.seatFundingMode !== original.seatFundingMode)) ||
      (game.kind === "hundred" &&
        (original.kind !== "hundred" ||
          typeof game.matchesRoomMode !== "function" ||
          typeof game.engine?.applyCycle !== typeof original.engine?.applyCycle ||
          Object.keys(original.engine.PHASE ?? {}).some((key) =>
            game.engine.PHASE?.[key] !== original.engine.PHASE?.[key]) ||
          game.betState() !== original.betState()))
    ) throw new Error(`Incompatible release game for room type ${roomType}`);
    if (game.kind === "normal" && roomType !== 101) assertCompatibleSeatFunding(roomType, game.config.seatFunding);
  }
}

function canSwitch(rawTable: RoomState, current: CatalogEntry, next: CatalogEntry, now: number): boolean {
  const table = rawTable as unknown as RoundTable;
  if (table.mtt || table.roomType === 101 || table.closing || table.retired || table.hand) return false;
  if (current.kind === "normal") {
    return (table.phase === "idle" || table.phase === "starting") &&
      !table.standby && now >= (table.startAt ?? 0) &&
      !table.admissionTask && !table.roundAdmission && !table.partialCarryOut &&
      !table.partialCarryOutTask && !table.members?.some((member) => member.pendingDeparture);
  }
  if (current.kind !== "hundred" || table.hundredCycleTask || table.preparedHand ||
    table.playerBets?.size || table.hundredBankers?.task || table.hundredBankers?.refunds?.length) return false;
  if (table.smartTasks) {
    for (const task of table.smartTasks.values()) if (task.pendingInning || task.activeAttempt) return false;
  }
  if (typeof current.engine.applyCycle === "function") {
    // The old cycle has cleared its confirmed result. Retain the between-round timer.
    return table.state === 0 && !table.lastResult && current.canReleaseTable?.(rawTable, next.config) !== false;
  }
  // Bairen keeps the previous result for history. Only a live hand or queued
  // financial work prevents adoption after the idle/shuffle clock elapses.
  const phases = current.engine.PHASE;
  return table.state !== undefined &&
    (table.state === phases?.IDLE || table.state === phases?.SHUFFLING) &&
    now >= (table.phaseEndsAt ?? 0);
}

export function createGameReleases(
  base: GameCatalog,
  { directory, runtime, load, log = console }: ReleaseOptions = {},
): GameReleases {
  const marker = directory && load ? path.resolve(directory, "active") : undefined;
  let active = base;
  let activeId = "base";
  let failedId: string | undefined;
  let inFlight: Promise<void> | undefined;
  let readFailed = false;
  const rejected = new WeakMap<object, CatalogEntry>();

  async function readActive(file: string): Promise<string | undefined> {
    try {
      const id = (await readFile(file, "utf8")).trim();
      readFailed = false;
      return id;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !readFailed) {
        readFailed = true;
        log.warn?.("[game-release] cannot read active release", error);
      }
      return undefined;
    }
  }

  async function loadCatalog(id: string): Promise<GameCatalog> {
    if (id === "base") return base;
    if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id))
      throw new Error("Invalid release ID");
    if (!directory || !load) throw new Error(`Game release ${id} is unavailable`);
    const candidate = await (await load(path.resolve(directory, id))).loadGames();
    validateCatalog(base, candidate);
    return candidate;
  }

  async function stage(file: string): Promise<void> {
    let id = await readActive(file);
    while (id !== undefined && id !== activeId && id !== failedId) {
      try {
        const candidate = await loadCatalog(id);
        const latest = await readActive(file);
        if (latest !== id) {
          id = latest;
          continue;
        }
        active = candidate;
        activeId = id;
        failedId = undefined;
        log.info?.(`[game-release] ${id} available for the next round`);
        return;
      } catch (error) {
        failedId = id;
        log.warn?.(`[game-release] rejected ${id}; keeping ${activeId}`, error);
        id = await readActive(file);
      }
    }
  }

  function refresh(): Promise<void> | undefined {
    if (!marker || !load) return;
    return inFlight ??= stage(marker).finally(() => { inFlight = undefined; });
  }

  async function refreshSlotRelease(): Promise<void> {
    // A clock read already in flight may predate this request's marker rename.
    // Coalesce admissions on a read that starts after their arrival.
    if (inFlight) await inFlight;
    await refresh();
  }

  async function tournamentGame(requested?: string): Promise<TournamentGameRelease> {
    // A new competition samples the marker; a migrating one must use its
    // original immutable bundle even on a node that has never hosted it.
    if (requested === undefined) await refresh();
    const id = requested === undefined ? activeId : requested;
    const catalog = id === activeId ? active : await loadCatalog(id);
    const game = catalog.byRoomType.get(101);
    if (!isTournamentGame(game)) throw new Error(`Game release ${id} lacks tournament Holdem`);
    return { id, game };
  }

  function gameOf(roomType: unknown, table?: object): CatalogEntry | null {
    const type = Number(roomType);
    const original = base.byRoomType.get(type) ?? null;
    if (!original) return null;
    if (original.kind === "slots") return active.byRoomType.get(type)!;
    if (table) return boundRoomGame(table) ?? original;
    return active.byRoomType.get(type) ?? original;
  }

  function pending(table: RoomState): boolean {
    if (table.roomType === 101 || table.mtt) return false;
    const current = gameOf(table.roomType, table);
    const next = gameOf(table.roomType);
    return !!current && !!next && current !== next && rejected.get(table) !== next;
  }

  function atBoundary(rawTable: RoomState, now: number): CatalogEntry | null {
    if (!marker) return gameOf(rawTable.roomType, rawTable);
    const table = rawTable as unknown as RoundTable;
    const current = gameOf(table.roomType, table);
    const next = gameOf(table.roomType);
    if (!current || !next || current === next || rejected.get(table) === next || !canSwitch(rawTable, current, next, now)) return current;
    const oldConfig = table.config;
    try {
      if (next.kind === "normal" && next.seatFundingMode(table.playMode ?? 0) !== seatFundingOf(table))
        throw new Error("Release changes the room's seat funding mode");
      const policy = next as CatalogEntry & RoundPolicy;
      table.config = next.config;
      const roomRules = table.roomRules && policy.roomPolicy?.(rawTable);
      const rules = table.rules && policy.rulesForRoom?.(table.cfg, next.config);
      let phaseIndex = table.hundredPhaseIndex;
      if (current.kind === "hundred" && typeof current.engine.applyCycle === "function" && phaseIndex != null) {
        phaseIndex = policy.phasesFor?.(rawTable)?.findIndex((phase) => phase.state === 0 && phase.cycle === 8);
        if (phaseIndex == null || phaseIndex < 0) throw new Error("Release has no card-shoe round boundary");
      }
      bindRoomGame(table, next);
      if (roomRules !== undefined) table.roomRules = roomRules;
      if (rules !== undefined) table.rules = rules;
      if (phaseIndex !== undefined) table.hundredPhaseIndex = phaseIndex;
      return next;
    } catch (error) {
      table.config = oldConfig;
      rejected.set(table, next);
      log.warn?.(`[game-release] room ${table.roomId} cannot adopt ${activeId}`, error);
      return current;
    }
  }

  if (marker && runtime) roomCreationGames.set(runtime, gameOf);

  return { refresh, refreshSlotRelease, gameOf, tournamentGame, atBoundary, pending };
}
