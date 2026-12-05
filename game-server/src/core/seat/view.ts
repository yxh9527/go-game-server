import type { RoomState, PlayerSession } from "../../../../shared/types";
import type { SeatViewTable, SeatViewSession, SeatViewRow, SeatViewLayout } from "./types";
import { PUSH, SEND } from "../../messages";

// The release boundary replaces table.config only when this table can adopt.
// Never look up a layout by game ID in the newest catalog.
function protocol(table: SeatViewTable) {
  const setting = table?.kind === "normal" ? table.config?.seatView : undefined;
  return typeof setting === "function" ? setting(table.playMode) : setting;
}
function capacity(table: SeatViewTable): number {
  return table.roomRules?.maxPeople || table.config?.maxPeople || 7;
}
function key(table: SeatViewTable): string {
  return `${table.agentId || 0}/${table.gameId}/${table.roomId}`;
}
function current(
  table: SeatViewTable,
  session: SeatViewSession,
): NonNullable<SeatViewSession["seatView"]> | null {
  return session.seatView?.key === key(table) ? session.seatView : null;
}
function anchor(table: SeatViewTable): number {
  const playing = table.hand?.players || table.hand?.participants;
  const ids = playing && new Set<number | undefined>(playing.map((p) => p.uid));
  const members = table.members.filter((m) => !m.pendingDeparture);
  const ready = members.filter((m) => m.point > 0 && !m.carryDeadline && (!ids || ids.has(m.uid)));
  return (ready.length ? ready : members).reduce((pos, m) => Math.min(pos, m.pos), Infinity);
}
function desiredOffset(
  table: SeatViewTable,
  session: SeatViewSession,
  layout: SeatViewLayout,
): number {
  const view = current(table, session);
  const target = layout.bottomSeat === "last" ? capacity(table) - 1 : 0;
  // Seated clients rotate their own chair. Keep their wire coordinates stable
  // through sit/stand and preserve a live hand's animation coordinates.
  if (view && (table.members.some((m) => m.uid === session.userId) || table.hand))
    return view.offset;
  if (
    view &&
    table.members.some(
      (m) =>
        m.pos === (view.offset + target) % capacity(table) &&
        m.point > 0 &&
        !m.carryDeadline &&
        !m.pendingDeparture,
    )
  )
    return view.offset;
  const pos = anchor(table);
  return Number.isFinite(pos) ? (pos - target + capacity(table)) % capacity(table) : 0;
}

export function needsSeatViewRefresh(rawTable: RoomState, rawSession: PlayerSession): boolean {
  const table = rawTable as unknown as SeatViewTable,
    session = rawSession as SeatViewSession;
  const view = protocol(table);
  return !!view && "positionMessages" in view &&
    desiredOffset(table, session, view) !== (current(table, session)?.offset ?? 0);
}

export function projectSeatMessage(
  rawTable: RoomState,
  rawSession: PlayerSession,
  id: number,
  payload: unknown,
): unknown {
  const table = rawTable as unknown as SeatViewTable,
    session = rawSession as SeatViewSession;
  const view = protocol(table);
  if (!view) return payload;
  if ("project" in view) return view.project(table, session, id, payload);
  // Room seats, joins and the live desk snapshot use the common coordinates.
  if (
    payload == null ||
    (id !== PUSH.ROOM_INFO && id !== PUSH.JOIN_ROOM && id !== 3260 && !view.positionMessages.includes(id))
  ) return payload;
  if (id === PUSH.ROOM_INFO)
    session.seatView = { key: key(table), offset: desiredOffset(table, session, view) };
  const offset = current(table, session)?.offset || 0;
  if (!offset) return payload;
  const size = capacity(table);
  const position = (pos: unknown): unknown =>
    Number.isInteger(pos) && (pos as number) >= 0 && (pos as number) < size
      ? ((pos as number) - offset + size) % size
      : pos;
  const seat = (row: unknown): unknown => {
    if (!row || typeof row !== "object") return row;
    const result: SeatViewRow = { ...row };
    if (Object.hasOwn(result, "pos")) result.pos = position(result.pos);
    if (view.extraPositionFields) {
      for (const field of view.extraPositionFields)
        if (Object.hasOwn(result, field)) result[field] = position(result[field]);
    }
    return result;
  };
  if (Array.isArray(payload)) return payload.map(seat);
  const source = payload as SeatViewRow;
  const result = seat(payload) as SeatViewRow;
  if (Array.isArray(source.memberList))
    result.memberList = (source.memberList as unknown[])
      .map(seat)
      .sort((a, b) => ((a as SeatViewRow).pos as number) - ((b as SeatViewRow).pos as number));
  if (Array.isArray(source.memberDeskInfos))
    result.memberDeskInfos = (source.memberDeskInfos as unknown[]).map(seat);
  if (view.extraSeatLists) {
    for (const field of view.extraSeatLists)
      if (Array.isArray(source[field])) result[field] = source[field].map(seat);
  }
  return result;
}

export function restoreSeatRequest(
  rawTable: RoomState,
  rawSession: PlayerSession,
  id: number,
  payload: unknown,
): unknown {
  const table = rawTable as unknown as SeatViewTable,
    session = rawSession as SeatViewSession;
  if (id !== SEND.SEND_SITDOWN || !payload) return payload;
  const view = protocol(table);
  if (!view || !("positionMessages" in view)) return payload;
  const offset = current(table, session)?.offset || 0,
    size = capacity(table);
  if (!offset) return payload;
  const result = { ...(payload as SeatViewRow) };
  for (const field of ["position", "pos"]) {
    if (
      Number.isInteger(result[field]) &&
      (result[field] as number) >= 0 &&
      (result[field] as number) < size
    ) {
      result[field] = ((result[field] as number) + offset) % size;
    }
  }
  return result;
}
