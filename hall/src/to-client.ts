import type {
  HallMatchRow,
  HallMetadataRow,
  HallDisplayPrize,
  HallDisplayBlind,
  HallDisplayClock,
  HallMatchDisplayOptions,
  HallRoomDisplayRow,
  HallClientRoom,
} from "./types";
import { asMs, num, truthy } from "./decode";
import { userInfoOf } from "../../game-server/src/core/room/member";
import { lateRegistrationOpen } from "../../shared/tournament-registration";

export const MATCH_STATE_DRAFT = 0;
export const MATCH_STATE_REGISTERING = 1;
export const MATCH_STATE_RUNNING = 2;
export const MATCH_STATE_FINISHED = 3;
export const MATCH_STATE_CANCELLED = 4;

export function isListedMatch(row: HallMatchRow | null | undefined, now = Date.now()): boolean {
  if (!row || row.invalidated === true || row.terminatedByAdmin === true) return false;
  const end = asMs(row.end_time);
  if (end > 0 && end <= now) return false;
  const state = num(row.state, MATCH_STATE_DRAFT);
  // A delayed match snapshot must not reopen registration after the deadline.
  if (state === MATCH_STATE_REGISTERING) return asMs(row.start_time) > now;
  return state === MATCH_STATE_RUNNING;
}

function configuredList<T = unknown>(value: unknown): T[] {
  if (!value) return [];
  const list: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(list)) throw new Error("比赛展示配置必须是数组");
  return list as T[];
}

function rankPrices(row: HallMatchRow, award: HallMetadataRow | null | undefined) {
  return configuredList<HallDisplayPrize>(row.award_json || award?.detail)
    .map((entry) => {
      const items = entry.items || [];
      const money = items.filter(
        (item) => item.kind === "money" && item.currency === (row.currency || "CNY"),
      );
      return {
        rank: `${entry.rank}/${entry.rank}`,
        from: Number(entry.rank),
        to: Number(entry.rank),
        price: money.reduce((sum, item) => sum + Number(item.amount), 0),
        ticketNums: items
          .filter((item) => item.kind === "ticket")
          .reduce((sum, item) => sum + Number(item.amount), 0),
        currency: row.currency || "CNY",
        items,
      };
    })
    .sort((a, b) => a.from - b.from);
}

function blindLevels(
  row: HallMatchRow,
  blinds: HallMetadataRow | null | undefined,
): HallDisplayBlind[] {
  const levels = configuredList<HallDisplayBlind>(row.blind_config ?? blinds?.data);
  if (levels.length) return levels;
  if (num(row.small_blind, 0) > 0 && num(row.big_blind, 0) >= num(row.small_blind, 0)) {
    return [{ min: Number(row.small_blind), max: Number(row.big_blind), interval: 0 }];
  }
  return [];
}

export function toClientMatch(
  row: HallMatchRow | null | undefined,
  opts: HallMatchDisplayOptions = {},
) {
  if (!row) {
    return null;
  }
  const state = num(row.state, MATCH_STATE_DRAFT);
  const startTime = asMs(row.start_time);
  const player = opts.player || null;
  const playerStatus = player ? num(player.status, 1) : 0;
  const points = (opts.players || [])
    .filter((p) => [1, 4].includes(Number(p.status)))
    .map((p) => num(p.points, 0));
  const levels = blindLevels(row, opts.blinds);
  const clock = (state === MATCH_STATE_RUNNING ? row.tournament_clock : null) as
    HallDisplayClock | null | undefined;
  const currentLevel = Math.max(0, num(clock?.index, num(row.blind_level, 1) - 1));
  const resting = Boolean((clock?.restUntil as number) > Date.now());
  const lateOpen = lateRegistrationOpen(row, clock!);
  const lateSeconds =
    lateOpen && num(row.delay_register_time, 0) > 0
      ? Math.max(
          0,
          Math.ceil(
            (startTime +
              Number(row.delay_register_time) * 1000 +
              Number(clock?.registrationDelayMs || 0) -
              Date.now()) /
              1000,
          ),
        )
      : 0;
  let championshipStatus = 1;
  let status = 1;
  if (state === MATCH_STATE_RUNNING) {
    championshipStatus = 2;
    status = 2;
  } else if (state === MATCH_STATE_FINISHED || state === MATCH_STATE_CANCELLED) {
    championshipStatus = 3;
    status = 3;
  }
  const domain = opts.publicGameServer || row.domain || opts.gameServer || "";
  return {
    id: num(row.id, 0),
    invalidated: row.invalidated === true,
    invalidReason: row.invalidated === true ? String(row.invalidReason || "") : "",
    invalidAt: row.invalidated === true ? num(row.invalidAt, 0) : 0,
    terminatedByAdmin: row.terminatedByAdmin === true,
    terminationReason: row.terminatedByAdmin === true ? String(row.terminationReason || "") : "",
    terminationAt: row.terminatedByAdmin === true ? num(row.terminationAt, 0) : 0,
    startDate: String(startTime),
    startTime,
    endTime: asMs(row.end_time),
    championshipName: row.championship_name || "[]",
    registerType: num(row.register_type, 4),
    registerGold: num(row.register_gold, 0),
    serviceGold: num(row.service_gold, 0),
    championshipType: num(row.championship_type, 1),
    blindType: num(row.blind_type, 2),
    registerTicket: num(row.register_ticket, 0),
    ticketValue: num(row.ticket_value, 0),
    ticketName: row.ticket_name || null,
    consults: row.consults || null,
    gameType: num(row.game_type, 19),
    initPoint: num(row.init_point, 0),
    currentPlayer: num(row.current_player, 0),
    createTime: String(asMs(row.create_time)),
    freeTypePot: num(row.free_type_pot, 0),
    reBuyTime: num(row.rebuy_time, 0),
    reBuyRemain: Math.max(0, num(row.rebuy_time, 0) - num(player?.reentries_used, 0)),
    delayRegisterLevel: num(row.delay_register_level, 0),
    delayRegisterTime:
      state === MATCH_STATE_RUNNING ? lateSeconds : num(row.delay_register_time, 0),
    lateRegistrationOpen: lateOpen,
    restTime: num(row.rest_time, 0),
    restTimeInterval: num(row.rest_time_interval, 0),
    sortIndex: num(row.sort_index, 0),
    currentLivePlayer: num(row.current_live_player, 0),
    championshipStatus,
    playerStatus,
    registerStatus: state === MATCH_STATE_REGISTERING ? 1 : state === MATCH_STATE_RUNNING ? 3 : 0,
    showTime: num(row.delay_register_time, 0),
    totalPot: num(row.total_pot, 0),
    bonusPot: num(row.bonus_pot, 0),
    bigBlind: num(clock?.bigBlind, num(row.big_blind, 0)),
    status,
    increaseBindTime:
      (levels[currentLevel]?.interval as number) > 0
        ? (levels[currentLevel].interval as number) / 60
        : num(row.increase_bind_time, 0),
    registerTimeLimit: num(row.register_time_limit, 0),
    blindLevel: num(clock?.currentBlindLv, num(row.blind_level, 0)),
    bountyPot: num(row.bounty_pot, 0),
    maxPlayer: num(row.max_player, 0),
    minPlayer: num(row.min_player, 0),
    maxPoint: points.length ? Math.max(...points) : 0,
    minPoint: points.length ? Math.min(...points) : 0,
    avgPoint: points.length ? Math.floor(points.reduce((n, p) => n + p, 0) / points.length) : 0,
    myRank: player ? num(player.rank, 0) : 0,
    nextUpBlindTime: clock?.nextBlindAt ? Math.floor(clock.nextBlindAt / 1000) : 0,
    nextBlindLastTime: clock?.nextBlindAt
      ? Math.max(0, Math.ceil((clock.nextBlindAt - Date.now()) / 1000))
      : 0,
    startRestTime: resting ? Math.floor(clock!.restUntil! / 1000) : 0,
    forceShowCard: truthy(row.force_show_card),
    fixPot: truthy(row.fix_pot),
    register: Boolean(player),
    rest: resting,
    domain,
    shield: row.shield || "",
    roomType: num(row.room_type, 101),
    MTTRankPrices: rankPrices(row, opts.award),
    blindConfig: levels.map(
      (item, index) => `${index + 1}/${Number(item.min)}/${Number(item.max)}`,
    ),
    MTTUserRanks: [...(opts.players || [])]
      .sort((a, b) => {
        const activeA = [1, 4].includes(Number(a.status)),
          activeB = [1, 4].includes(Number(b.status));
        if (activeA !== activeB) return activeA ? -1 : 1;
        const ar = num(a.rank, 0),
          br = num(b.rank, 0);
        if (!activeA && (ar > 0 || br > 0)) return (ar || Infinity) - (br || Infinity);
        return num(b.points, 0) - num(a.points, 0) || num(a.player_id, 0) - num(b.player_id, 0);
      })
      .map((item) => {
        const info = userInfoOf({
          uid: item.player_id as number,
          name: item.name,
          icon: item.avatar,
        });
        return {
          userId: num(item.player_id, 0),
          userName: info.name,
          icon: info.icon,
          point: num(item.points, 0),
          roomId: num(item.room_id, 0),
          rank: num(item.rank, 0),
        };
      }),
    MTTRoomInfos: (opts.tables || []).map((item) => ({
      roomIndex: num(item.room_index, 0),
      roomId: num(item.room_id, 0),
      playerNums: num(item.player_nums, 0),
    })),
  };
}

export function toClientRoom(row: HallRoomDisplayRow): HallClientRoom {
  let payload: Record<string, unknown> = {};
  if (row?.payload) {
    try {
      payload = JSON.parse(row.payload as string) as Record<string, unknown>;
    } catch {
      payload = {};
    }
  }
  return {
    ...payload,
    roomType: num(payload.roomType ?? row.room_type, 0),
    gameRoomConfigId: num(payload.gameRoomConfigId ?? row.game_room_config_id, 0),
    playMode: num(payload.playMode ?? row.play_mode, 0),
    roomIndex: num(payload.roomIndex ?? row.room_index, 0),
    smallBlind: num(payload.smallBlind ?? row.small_blind, 0),
    bigBlind: num(payload.bigBlind ?? row.big_blind, 0),
    carryMin: num(payload.carryMin ?? row.carry_min, 0),
    forceShowCard: payload.forceShowCard ?? truthy(row.force_show_card),
    totalPeople: num(payload.totalPeople, 0),
    serverNow: Date.now(),
  };
}
