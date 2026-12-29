import { roundEndTime } from "../../../../shared/round-time";
import type {
  NativeCaptureHand,
  NativeCaptureTable,
  NativeHistoryAction,
  NativeHistoryContext,
  NativeHistoryPlayer,
  NativeHistoryRecord,
  NativeHistoryRequest,
  NativeHistoryRow,
  NativeHistorySnapshot,
  NativePublicResult,
} from "../../../../shared/types";
import { nativeHistorySnapshot } from "../../../../shared/native-history-snapshot";
import { gameHistoryRecords, type HistoryReadOptions } from "./records";

interface CaptureContext {
  table: NativeCaptureTable;
  hand: NativeCaptureHand;
  uid: number;
  publicResult?: NativePublicResult;
  profiles: ReadonlyMap<number, NativeHistoryPlayer>;
  events: NativeHistoryAction[];
}
export interface HistoryPageOptions extends HistoryReadOptions {
  recentCount?: number;
  accepts?(snapshot: NativeHistorySnapshot): boolean;
}
interface HistoryView {
  table: NativeCaptureTable;
  body: NativeHistoryRequest;
  base: { gameRoomId?: number; roomTypeName: string; ante: unknown; blind: string; totalNum: number; isOfflineData: boolean };
  selected: { record: NativeHistoryRecord; snapshot: NativeHistorySnapshot }[];
  latest?: NativeHistoryRecord;
  native?: NativeHistorySnapshot;
  seeCardNo: unknown;
  inning: number;
}
export function nativeListResponse({ base, body, selected }: HistoryView) {
  return {
    ...base, diFen: base.ante, excellentGame: Boolean(body.excellentGame),
    beginNum: selected[0]?.record.inning || 0, endNum: selected.at(-1)?.record.inning || 0,
    playBackList: selected.map(({ snapshot }) => structuredClone(snapshot.row)),
  };
}

export interface NativeHistoryAdapter<R = object> {
  capture(table: NativeCaptureTable, hand: NativeCaptureHand | null | undefined, players: readonly NativeHistoryPlayer[], uid: number, publicResult?: unknown): NativeHistorySnapshot | null;
  query(ctx: NativeHistoryContext, body?: NativeHistoryRequest): Promise<R>;
}

/** The game supplies protocol differences; the shared reader owns identity, bounds and legacy decoding. */
export function defineNativeHistory<R>(adapter: {
  roomName: string | ((table: NativeCaptureTable) => string);
  capture(ctx: CaptureContext, snapshot: NativeHistorySnapshot): boolean;
  single?: boolean;
  page?(body: NativeHistoryRequest): HistoryPageOptions;
  response(view: HistoryView): R;
}): NativeHistoryAdapter<R> {
  const { roomName } = adapter;
  const name = typeof roomName === "string" ? () => roomName : roomName;
  return {
    capture(table, hand, players, uid, publicInput) {
      if (!hand) return null;
      const time = roundEndTime(table, table.currentInning);
      const profiles = new Map(players.map(p => [Number(p.uid), p]));
      const seats = hand.players || hand.participants || [];
      // Do not publish private event cards, including in per-player operation lists.
      const events = (hand.events || []).map(event => {
        const { cards, hole, handCards, ...safe } = event;
        const p = profiles.get(Number(event.uid));
        return {
          ...structuredClone(safe),
          nickName: String(p?.userName || p?.userInfo?.name || event.uid || ""),
          name: String(p?.userName || event.uid || ""),
          icon: p?.userIcon,
        };
      });
      const row: NativeHistoryRow = {
        gameRoomId: table.roomId, currentInningNum: table.currentInning,
        innerEndTime: time, endTime: time,
        firstGameList: players.map(p => ({
          ...structuredClone(p),
          openingPoint: seats.find(m => Number(m.uid) === Number(p.uid))?.openingPoint ?? p.openingPoint ?? 0,
        })),
        secondGameList: [], currentInningJoin: true, pot: hand.pot || 0, insurance: 0, collect: false, excellentGame: false,
        reportMsg: { reportFree: 0, bigBlind: 0, innerReport: false, playerList: [] },
      };
      const roomType = name(table);
      const snapshot: NativeHistorySnapshot = {
        row, events, ante: table.ante, forceShowCard: table.forceShowCard,
        config: { roomType, playMode: table.playMode, [roomType + "Params"]: structuredClone(hand.rules || table.roomRules || {}) },
      };
      const context = { table, hand, uid, profiles, events, publicResult: publicInput as NativePublicResult | undefined };
      return adapter.capture(context, snapshot) ? snapshot : null;
    },
    async query(ctx, body = {}) {
      const { table } = ctx, policy = adapter.page?.(body) ?? {};
      const records = await gameHistoryRecords(ctx, body, policy);
      const begin = Number(body.beginNum), end = Number(body.endNum), explicit = body.inningNum != null;
      const inning = explicit ? Number(body.inningNum) : begin >= 0 ? begin + 1 : 0;
      const recent = (!explicit && !(begin >= 0) && !(end >= 0)) || policy.ignoreRange;
      const oldestFirst = !adapter.single && !recent && !!policy.firstInRange;
      const limit = adapter.single ? 1 : recent ? policy.recentCount ?? 1 : policy.firstInRange ?? 20;
      const selected: HistoryView["selected"] = [];
      // Records arrive in ascending inning order. Decode only as many eligible
      // owner rows as the requested page needs, even for a full-room query.
      for (let i = 0; i < records.length && selected.length < limit; i++) {
        const record = records[oldestFirst ? i : records.length - 1 - i];
        if (adapter.single || explicit) {
          if (inning && inning !== record.inning) continue;
        } else if (!policy.ignoreRange && ((begin >= 0 && record.inning < begin + 1) || (end >= 0 && record.inning > end + 1))) {
          continue;
        }
        const snapshot = nativeHistorySnapshot(record);
        if (snapshot?.row && (!policy.accepts || policy.accepts(snapshot))) selected.push({ record, snapshot });
      }
      if (!oldestFirst) selected.reverse();
      const last = selected.at(-1), latest = last?.record, native = last?.snapshot;
      const ante = native?.ante ?? latest?.room?.ante ?? (latest ? undefined : table.ante);
      const seeCardNo = native?.row.seeCardNo ?? latest?.room?.seeCardNo ?? (latest ? undefined : table.roomRules?.seeCardNo);
      const base = {
        gameRoomId: table.roomId, roomTypeName: name(table), ante, blind: JSON.stringify({ ante, diFen: ante, seeCardNo }),
        totalNum: records.totalInning || 0, isOfflineData: false,
      };
      return adapter.response({ table, body, base, selected, latest, native, seeCardNo, inning });
    },
  };
}
