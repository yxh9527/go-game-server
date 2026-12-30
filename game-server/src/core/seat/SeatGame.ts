import { PUSH } from "../../messages";
import { retainDisconnectedSeat } from "./reconnect";
import * as lifecycle from "../room/lifecycle";
import type {
  SeatGameSettings,
  SeatConfigGame,
  SeatConfigTable,
  SeatBaseTable,
  SeatRoomRow,
  SeatCapacityPolicy,
  SeatTableExtras,
  SeatTickGame,
  SeatTickTable,
  SeatTickContext,
  SeatProtocolGame,
  SeatProtocolTable,
  SeatProtocolContext,
  SeatProtocolTableContext,
  SeatRoomInfo,
  SeatRoomExtras,
  SeatDepartureGame,
  SeatDepartureContext,
  SeatDepartureTable,
  SeatDepartureSession,
  SeatFundingGame,
  SeatFundingTable,
  SeatFundingSession,
  SeatFundingMember,
  SeatFundingOptions,
  SeatFundingContext,
  SeatFundingTableContext,
  SeatAdmissionGame,
  SeatAdmissionContext,
} from "./types";
import type { SeatDisplayMember } from "../room/member";
import type { RoomConfig } from "../../../../shared/types";
import type { GameContext, TableContext, GameTask } from "../game-types";
import type { SeatCreationState } from "../room/types";
import type { GameTable, PlayerSession } from "../../../../shared/types";
import { bindRoomGame } from "../../game-release";
import { GameBase } from "../GameBase";

import { publicSeat } from "../room/member";
import * as features from "../room/features";
import * as admission from "./admission";
import { bindSeatFunding, resolveSeatFunding, type SeatFundingMode } from "./funding-policy";

export class SeatGame<TTable extends object = GameTable> extends GameBase<TTable, SeatGameSettings> {

  seatFundingMode(playMode: number): SeatFundingMode {
    return resolveSeatFunding(this.config.seatFunding, playMode);
  }

  createTable(roomId: number, roomType: number, roomRow: RoomConfig): TTable & SeatCreationState {
    const table = admission.createTable(
      this as unknown as SeatConfigGame,
      super.createTable(roomId, roomType, roomRow) as unknown as SeatBaseTable,
      roomRow as SeatRoomRow,
    );
    bindSeatFunding(table, this.seatFundingMode(table.playMode ?? 0));
    return bindRoomGame(table, this) as unknown as TTable & SeatCreationState;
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

  onDisconnect(ctx: GameContext<TTable>): boolean {
    const table = ctx.table as unknown as SeatDepartureTable;
    if (table.mtt || Number(table.roomType) === 101) {
      const member = table.members.find((m) => m.uid === ctx.session.userId && !m.bot);
      if (!member) return false;
      // Match owns this seat across hands, breaks and table moves.
      member.disconnected = true;
      ctx.io.broadcast(PUSH.USER_ONLINE_CHANGE, { uid: member.uid, state: false });
      return true;
    }
    if (!this.isUnsettledParticipant(ctx.table, ctx.session.userId)) return false;
    if (!retainDisconnectedSeat(table, ctx.session)) return false;
    lifecycle.noteDeparture(table, ctx.session, table.roomFeatures?.totalHands || 0);
    ctx.io.broadcast(PUSH.USER_ONLINE_CHANGE, { uid: ctx.session.userId, state: false });
    return true;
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
    const room = table as unknown as SeatDepartureTable;
    const seated = room.members.find((member) => member.uid === session.userId && !member.bot);
    if (seated && (room.mtt || Number(room.roomType) === 101)) delete seated.disconnected;
    this.watch(table, session);
    super.onJoin(ctx);
    if (seated) {
      // 2111 hydrates this client privately. Never reset other players' UI.
      ctx.io.broadcast(PUSH.USER_ONLINE_CHANGE, { uid: session.userId, state: true });
      return;
    }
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
