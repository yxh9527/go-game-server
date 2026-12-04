import type {
  SeatGameSettings,
  SeatConfigGame,
  SeatConfigTable,
  SeatBaseTable,
  SeatRoomRow,
  SeatCapacityPolicy,
  SeatTableExtras,
} from "./seat-config-types.ts";
import type { SeatTickGame, SeatTickTable, SeatTickContext } from "./seat-tick-types.ts";
import type {
  SeatProtocolGame,
  SeatProtocolTable,
  SeatProtocolContext,
  SeatProtocolTableContext,
  SeatRoomInfo,
  SeatRoomExtras,
} from "./seat-protocol-types.ts";
import type { SeatDisplayMember } from "./member.ts";
import type {
  SeatDepartureGame,
  SeatDepartureContext,
  SeatDepartureTable,
  SeatDepartureSession,
} from "./seat-departure-types.ts";
import type {
  SeatFundingGame,
  SeatFundingTable,
  SeatFundingSession,
  SeatFundingMember,
  SeatFundingOptions,
  SeatFundingContext,
  SeatFundingTableContext,
} from "./seat-funding-types.ts";
import type { SeatAdmissionGame, SeatAdmissionContext } from "./seat-admission-types.ts";
import type { RoomConfig } from "../../../shared/types.ts";
import type { GameContext, TableContext, GameTask } from "./game-types.ts";
import type { SeatCreationState } from "./room-types.ts";
import type { GameTable, PlayerSession } from "../../../shared/types.ts";
import { GameBase } from "./GameBase.ts";
import { rel } from "../rel.ts";

const version = new URL(import.meta.url).searchParams.get("v") || "0";
const { publicSeat } = await rel<typeof import("./member.ts")>(
  import.meta.url,
  "./member.ts",
  version,
);
const features = await rel<typeof import("./room-features.ts")>(
  import.meta.url,
  "./room-features.ts",
  version,
);
const admission = await rel<typeof import("./seat-admission.ts")>(
  import.meta.url,
  "./seat-admission.ts",
  version,
);

export class SeatGame<TTable extends object = GameTable> extends GameBase<TTable> {
  declare config: SeatGameSettings;

  constructor(config: SeatGameSettings) {
    super(config);
  }

  createTable(roomId: number, roomType: number, roomRow: RoomConfig): TTable & SeatCreationState {
    return admission.createTable(
      this as unknown as SeatConfigGame,
      super.createTable(roomId, roomType, roomRow) as unknown as SeatBaseTable,
      roomRow as SeatRoomRow,
    ) as unknown as TTable & SeatCreationState;
  }

  extraTableFields(_roomRow: RoomConfig): SeatTableExtras {
    return {};
  }

  roomPolicy(table: TTable): SeatCapacityPolicy {
    return admission.roomPolicy(table as unknown as SeatConfigTable);
  }

  maxPeople(table: TTable): number {
    return admission.maxPeople(
      this as unknown as SeatConfigGame,
      table as unknown as SeatConfigTable,
    );
  }

  minPeople(table: TTable): number {
    return admission.minPeople(
      this as unknown as SeatConfigGame,
      table as unknown as SeatConfigTable,
    );
  }

  shouldStandAfterRound(table: TTable, member: Pick<SeatFundingMember, "point">): boolean {
    return admission.shouldStandAfterRound(table as unknown as SeatFundingTable, member);
  }

  nextSeat(table: TTable): number {
    return admission.nextSeat(
      this as unknown as SeatFundingGame,
      table as unknown as SeatFundingTable,
    );
  }

  seated(table: TTable): SeatFundingMember[] {
    return admission.seated(table as unknown as SeatFundingTable);
  }

  publicMember(member: SeatDisplayMember) {
    return publicSeat(member);
  }

  extraRoomInfo(_table: TTable): SeatRoomExtras {
    return {};
  }

  roomInfo(table: TTable): SeatRoomInfo {
    return admission.roomInfo(
      this as unknown as SeatProtocolGame,
      table as unknown as SeatProtocolTable,
    );
  }

  defaultBuyIn(table: TTable): number {
    return admission.defaultBuyIn(table as unknown as SeatConfigTable);
  }

  buyIn(table: TTable, session: PlayerSession): number {
    return admission.buyIn(
      this as unknown as SeatConfigGame,
      table as unknown as SeatConfigTable,
      session,
    );
  }

  // Legacy game contexts cross this boundary; funding keeps the same resident
  // table/session and dispatches through the current game's virtual hooks.
  sit(table: TTable, session: PlayerSession, host: unknown, opts: SeatFundingOptions = {}) {
    return admission.sit(
      this as unknown as SeatFundingGame,
      table as unknown as SeatFundingTable,
      session as SeatFundingSession,
      host,
      opts,
    );
  }

  watch(table: TTable, session: PlayerSession) {
    return admission.watch(
      this as unknown as SeatFundingGame,
      table as unknown as SeatFundingTable,
      session as SeatFundingSession,
    );
  }

  carryPanel(table: TTable, session: PlayerSession) {
    return admission.carryPanel(
      this as unknown as SeatFundingGame,
      table as unknown as SeatFundingTable,
      session as SeatFundingSession,
    );
  }

  onSitDown(ctx: GameContext<TTable>) {
    return admission.onSitDown(
      this as unknown as SeatFundingGame,
      ctx as unknown as SeatFundingContext,
    );
  }

  onCarryIn(ctx: GameContext<TTable>) {
    return admission.onCarryIn(
      this as unknown as SeatFundingGame,
      ctx as unknown as SeatFundingContext,
    );
  }

  onCarryScore(ctx: GameContext<TTable>) {
    return admission.onCarryScore(
      this as unknown as SeatFundingGame,
      ctx as unknown as SeatFundingContext,
    );
  }

  onStandUp(ctx: GameContext<TTable>): void {
    return admission.onStandUp(
      this as unknown as SeatDepartureGame,
      ctx as unknown as SeatDepartureContext,
    );
  }

  afterSit(
    _table: SeatFundingTable,
    _member: SeatFundingMember,
    _session: SeatFundingSession,
  ): void {}

  holdSeatUntilRoundEnd(_table: TTable, _member: Pick<SeatFundingMember, "uid">): boolean {
    return false;
  }

  isUnsettledParticipant(table: TTable, uid: number | undefined): boolean {
    return admission.isUnsettledParticipant(table as unknown as SeatDepartureTable, uid);
  }

  canExitRoom(table: TTable, session: PlayerSession): boolean {
    return admission.canExitRoom(
      table as unknown as SeatDepartureTable,
      session as SeatDepartureSession,
    );
  }

  onCarryOut(ctx: GameContext<TTable>): boolean | Promise<boolean> {
    return admission.onCarryOut(
      this as unknown as SeatDepartureGame,
      ctx as unknown as SeatDepartureContext,
    );
  }

  flushPartialCarryOut(ctx: TableContext<TTable>): Promise<void> | undefined {
    return admission.flushPartialCarryOut(
      this as unknown as SeatAdmissionGame,
      ctx as unknown as SeatAdmissionContext,
    );
  }

  afterRound(ctx: TableContext<TTable>): Promise<void> | undefined {
    return admission.afterRound(
      this as unknown as SeatAdmissionGame,
      ctx as unknown as SeatAdmissionContext,
    );
  }

  expirePendingCarry(ctx: TableContext<TTable>, now: number = Date.now()) {
    return admission.expirePendingCarry(
      this as unknown as SeatFundingGame,
      ctx as unknown as SeatFundingTableContext,
      now,
    );
  }

  queueStart(table: TTable): void {
    return admission.queueStart(this as unknown as SeatTickGame, table as unknown as SeatTickTable);
  }

  onJoin(ctx: GameContext<TTable>) {
    const { table, session } = ctx;
    // Entering a seat game is always spectating. The player must explicitly
    // request a seat and complete the carry-in flow before joining a hand.
    this.watch(table, session);
    super.onJoin(ctx);
    this.pushRoomSnapshot(ctx);
    features.pushObservers(ctx);
  }

  onLoginRoom(ctx: GameContext<TTable>): void {
    return admission.onLoginRoom(
      this as unknown as SeatProtocolGame,
      ctx as unknown as SeatProtocolContext,
    );
  }

  onPlayingSnapshot(_ctx: GameContext<TTable>): void {}

  pushRoomSnapshot(ctx: TableContext<TTable>): void {
    return admission.pushRoomSnapshot(
      this as unknown as SeatProtocolGame,
      ctx as unknown as SeatProtocolTableContext,
    );
  }

  onMessage(ctx: GameContext<TTable>, msgid: number, payload: unknown): boolean | Promise<boolean> {
    return admission.onMessage(
      this as unknown as SeatProtocolGame,
      ctx as unknown as SeatProtocolContext,
      msgid,
      payload,
    );
  }

  tick(ctx: TableContext<TTable>): GameTask {
    return admission.tick(this as unknown as SeatTickGame, ctx as unknown as SeatTickContext);
  }

  startRound(_ctx: TableContext<TTable>): GameTask {}

  playTick(_ctx: TableContext<TTable>, _now: number): GameTask {}

  abandonIfPlaying(_ctx: GameContext<TTable>, _member: Pick<SeatFundingMember, "uid">): void {}

  onLeave(ctx: GameContext<TTable>): number {
    return admission.onLeave(
      this as unknown as SeatDepartureGame,
      ctx as unknown as SeatDepartureContext,
    );
  }
}
