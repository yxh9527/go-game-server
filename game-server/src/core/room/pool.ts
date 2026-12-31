import type {
  RoomQueryContext,
  RoomQueryRuntime,
  RoomQueryRequest,
  RoomQueryResponse,
  RoomQuerySocket,
  RoomQueryTable,
  RoomQueryError,
  RoomAccessContext,
  RoomAccessRuntime,
  RoomAccessSession,
  RoomAccessRequest,
  PoolTable,
  PoolTemplate,
  PoolGameLookup,
  PoolRuntime,
  PoolRoomSummary,
  PoolAllocateOptions,
  PoolRange,
  RoomLifecycle,
} from "./types";
import type { RoomState } from "../../../../shared/types";
import type { GameRuntime, RoomConfig } from "../../../../shared/types";

import * as lifecycle from "./lifecycle";
import { POOLED_ROOM_TYPES } from "../../../../shared/game-server-routing";
import { publicHundredProof } from "../fair/fair-code";
import { listHundredLobbyRooms } from "../hundred/lobby";
import { bindRoomGame, boundRoomGame } from "../../game-release";


export function createRoomPool(rawRuntime: GameRuntime, gameOf: PoolGameLookup) {
  const runtime = rawRuntime as unknown as PoolRuntime;
  const registry = runtime.registry;
  const state = (registry.roomPoolState ||= {
    nextIndexes: new Map<string, number>(),
    partition: null,
  });
  state.ranges ||= new Map<string, PoolRange>();
  state.reservations ||= new Map<string, Promise<void>>();
  const directory = Boolean(runtime.config?.game_server_directory);
  const slot = directory ? 0 : Number(runtime.config?.game_server_instance_slot ?? 0);
  const count = directory ? 1 : Number(runtime.config?.game_server_instance_count ?? 1);
  const partition = directory ? "directory-v2" : `${slot}/${count}`;
  if (
    !Number.isSafeInteger(slot) ||
    !Number.isSafeInteger(count) ||
    slot < 0 ||
    count < 1 ||
    slot >= count ||
    count > 64
  )
    throw new Error("Invalid room index partition");
  if (state.partition && state.partition !== partition && state.nextIndexes.size) {
    throw new Error("game-server room index partition changed while this process was active");
  }
  state.partition = partition;
  const ownsIndex = (index: unknown) => ((Number(index) % count) + count) % count === slot;
  const nextOwnedIndex = (index: unknown) =>
    Number(index) + ((slot - (Number(index) % count) + count) % count);
  const sequenceKeyOf = (agentId: unknown, gameId: string | undefined, cfgId: unknown) =>
    JSON.stringify([Number(agentId) || 0, gameId, Number(cfgId)]);
  const distributed = directory || count > 1;

  // Reserve monotonic index ranges durably before any synchronous table create.
  // A restarted instance skips every previously reserved identity, including
  // unused reserves; it never recreates a lost cash table under its old id.
  async function prepareIndices(agentId: unknown, cfg: RoomConfig) {
    if (!distributed) return;
    const game = gameOf(cfg.room_type),
      cfgId = Number(cfg.game_room_config_id);
    const sequence = sequenceKeyOf(agentId, game?.id, cfgId);
    const current = state.nextIndexes.get(sequence),
      range = state.ranges!.get(sequence);
    if (range && current! <= range.end) return;
    if (state.reservations!.has(sequence)) return state.reservations!.get(sequence);
    const task = (async () => {
      const redis = runtime.bus?.redis || runtime.rpc?.bus?.redis;
      if (!redis?.incrby) throw new Error("Distributed room indexes require Redis INCRBY");
      let end: number;
      if (directory) {
        const key = `gogame:room-index:v2:${Number(agentId)}:${game!.id}:${cfgId}`;
        const legacyCount = Number(runtime.config!.game_server_legacy_index_count || 2);
        if (!Number.isSafeInteger(legacyCount) || legacyCount < 1 || legacyCount > 64)
          throw new Error("Invalid legacy room index partition count");
        const legacy = Array.from(
          { length: legacyCount },
          (_, index) =>
            `gogame:room-index:${Number(agentId)}:${game!.id}:${cfgId}:${index}:${legacyCount}`,
        );
        const script = `if redis.call('EXISTS',KEYS[1])==0 then local high=0
for i=2,#KEYS do local ordinal=tonumber(redis.call('GET',KEYS[i]) or '0'); if ordinal>0 then local candidate=(ordinal-1)*tonumber(ARGV[2])+(i-2)+1; if candidate>high then high=candidate end end end
redis.call('SET',KEYS[1],high) end
return redis.call('INCRBY',KEYS[1],ARGV[1])`;
        end = Number(
          await redis.eval!(script, legacy.length + 1, key, ...legacy, 128, legacyCount),
        );
      } else
        end = Number(
          await redis.incrby(
            `gogame:room-index:${Number(agentId)}:${game!.id}:${cfgId}:${slot}:${count}`,
            128,
          ),
        );
      if (!Number.isSafeInteger(end) || end < 128)
        throw new Error("Invalid room index reservation");
      const start = slot + (end - 128) * count;
      if (start >= 10000) {
        // Keep the Redis high-water mark for audit purposes, then scan for a
        // closed local index instead of requiring a configuration rotation.
        state.ranges!.set(sequence, { start: slot, end: 9999 });
        state.nextIndexes.set(sequence, slot);
      } else {
        state.ranges!.set(sequence, { start, end: Math.min(slot + (end - 1) * count, 9999) });
        state.nextIndexes.set(sequence, start);
      }
    })();
    state.reservations!.set(sequence, task);
    try {
      await task;
    } finally {
      state.reservations!.delete(sequence);
    }
  }
  const eligible = (table: PoolTable) => table.kind === "normal" && Number(table.roomType) !== 101;
  const capacityOf = (table: PoolTable) => gameOf(table.roomType, table)?.maxPeople?.(table) || 0;

  function track(table: PoolTable) {
    if (!eligible(table)) return;
    const cfgId = Number(table.cfg?.game_room_config_id) || Math.floor(table.roomId / 10000);
    const key = JSON.stringify([Number(table.agentId) || 0, table.gameId, cfgId]);
    const index = Number(table.roomId) - cfgId * 10000;
    if (index >= 0 && index < 10000)
      state.nextIndexes.set(
        key,
        Math.max(nextOwnedIndex(index + 1), state.nextIndexes.get(key) ?? slot),
      );
  }
  for (const table of registry.tables.values()) track(table);

  function wasAllocated(roomId: unknown, roomType: unknown, agentId: unknown, cfg: RoomConfig) {
    const game = gameOf(roomType as number);
    if (!game || game.kind !== "normal" || Number(roomType) === 101) return false;
    const cfgId = Number(cfg?.game_room_config_id) || Math.floor(Number(roomId) / 10000);
    const index = Number(roomId) - cfgId * 10000;
    const key = JSON.stringify([Number(agentId) || 0, game!.id, cfgId]);
    return index >= 0 && index < (state.nextIndexes.get(key) || 0);
  }

  function active(now = Date.now()) {
    return [...registry.tables.values()].filter(
      (table: PoolTable) => eligible(table) && !lifecycle.isExpired(table, now),
    );
  }

  function create(
    roomId: number,
    roomType: number,
    agentId: unknown,
    cfg: RoomConfig,
    standby = false,
    now = Date.now(),
  ) {
    const game = gameOf(roomType);
    const cfgId = Number(cfg?.game_room_config_id) || Math.floor(Number(roomId) / 10000);
    const index = Number(roomId) - cfgId * 10000;
    if (distributed) {
      const range = state.ranges!.get(sequenceKeyOf(agentId, game?.id, cfgId));
      if (!ownsIndex(index) || !range || index < (range.start ?? 0) || index > range.end)
        throw new Error("Room index was not reserved by this instance");
    }
    if (!game || game.kind !== "normal" || Number(roomType) === 101)
      throw new Error("Unsupported room pool game");
    if (registry.getTable(roomId, agentId, game!.id)) throw new Error("Room already exists");
    const table = bindRoomGame(game.createTable(roomId, roomType, cfg), game);
    table.createdAt = now;
    if (Number.isFinite(table.suspendedAt)) table.suspendedAt = now;
    lifecycle.initializeLifetime(table, now);
    if (table.roomFeatures) table.roomFeatures.startedAt = table.createdAt;
    table.agentId = Number(agentId) || 0;
    table.standby = standby;
    registry.setTable(roomId, table, agentId, game!.id);
    track(table);
    return table;
  }

  function createNext(template: PoolTemplate, now = Date.now(), standby = true) {
    const cfgId = Number(template.cfg?.game_room_config_id) || Math.floor(template.roomId / 10000);
    if (!Number.isSafeInteger(cfgId) || cfgId <= 0)
      throw new Error("Invalid room configuration identity");
    const base = cfgId * 10000;
    const sequenceKey = JSON.stringify([Number(template.agentId) || 0, template.gameId, cfgId]);
    const occupied = registry.listAgentGameRooms(template.agentId, template.gameId);
    let index = state.nextIndexes.get(sequenceKey) ?? slot;
    for (const table of occupied) {
      const roomIndex = Number(table.roomId) - base;
      if (roomIndex >= 0 && roomIndex < 10000 && ownsIndex(roomIndex))
        index = Math.max(index, roomIndex + count);
    }
    const used = new Set(
      occupied
        .map((table) => Number(table.roomId) - base)
        .filter((roomIndex) => roomIndex >= 0 && roomIndex < 10000 && ownsIndex(roomIndex)),
    );
    if (
      index >= 10000 ||
      used.has(index) ||
      (distributed && index > (state.ranges!.get(sequenceKey)?.end ?? -1))
    ) {
      const start = slot + (((index % 10000) - slot + count) % count);
      let recycled = -1;
      for (let candidate = start; candidate < 10000; candidate += count) {
        if (!used.has(candidate)) {
          recycled = candidate;
          break;
        }
      }
      if (recycled < 0)
        for (let candidate = slot; candidate < start; candidate += count) {
          if (!used.has(candidate)) {
            recycled = candidate;
            break;
          }
        }
      if (recycled < 0)
        throw new Error("All room indexes are currently active for this configuration");
      index = recycled;
    }
    state.nextIndexes.set(sequenceKey, index + count);
    return create(
      base + index,
      template.roomType,
      template.agentId,
      { ...template.cfg, game_room_config_id: cfgId, room_index: index },
      standby,
      now,
    );
  }

  function expand(now = Date.now()) {
    if (runtime.gameServerDraining) return [];
    const groups = new Map<string, PoolTable[]>();
    for (const table of active(now)) {
      const key = lifecycle.capacityGroupKey(table);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(table);
    }
    const created: PoolTable[] = [];
    for (const tables of groups.values()) {
      const count = lifecycle.expansionCount(tables, capacityOf);
      try {
        for (let n = 0; n < count; n += 1) created.push(createNext(tables[0], now, true));
      } catch (error) {
        // Reserve allocation must not interrupt player actions or settlement.
        runtime.log?.error?.(
          "room reserve expansion failed",
          (error as { message?: unknown }).message,
        );
      }
    }
    return created;
  }

  function humanMembers(table: PoolTable) {
    return (table.members || []).filter((member) => !member.bot);
  }

  function openToHuman(table: PoolTable, _userId?: unknown) {
    // Humans unlimited: any table with a free seat is open.
    return lifecycle.capacitySnapshot([table], capacityOf).occupied < capacityOf(table);
  }

  function allocate(
    agentId: unknown,
    cfg: RoomConfig,
    requestedIndex?: unknown,
    now = Date.now(),
    options: PoolAllocateOptions = {},
  ) {
    const roomType = Number(cfg.room_type);
    const game = gameOf(roomType);
    const cfgId = Number(cfg.game_room_config_id);
    const index = Number(requestedIndex ?? cfg.room_index ?? 0);
    if (!Number.isInteger(index) || index < 0 || index >= 10000)
      throw new Error("Invalid room index");
    const playMode = game?.extraTableFields?.(cfg)?.playMode ?? cfg.play_mode;
    const template = {
      agentId,
      gameId: game?.id,
      roomType,
      playMode: Number(playMode) || 0,
      roomId: cfgId * 10000 + index,
      cfg,
    };
    const key = lifecycle.capacityGroupKey(template as RoomLifecycle);
    const candidates = active(now).filter(
      (table: PoolTable) => lifecycle.capacityGroupKey(table) === key,
    );
    const usable = (table: PoolTable) => openToHuman(table, options.userId);
    let table =
      candidates.find((item) => options.userId && item.members?.some(
        (member) => !member.bot && member.uid === Number(options.userId),
      )) ||
      candidates.find((item) => item.roomId === template.roomId && usable(item)) ||
      candidates
        .filter(usable)
        .sort(
          (a, b) =>
            humanMembers(a).length - humanMembers(b).length ||
            (a.members?.length || 0) - (b.members?.length || 0) ||
            a.roomId - b.roomId,
        )[0];
    if (!table) {
      const sequenceKey = JSON.stringify([Number(agentId) || 0, game?.id, cfgId]);
      const canUseRequested =
        !distributed &&
        ownsIndex(index) &&
        !state.nextIndexes.has(sequenceKey) &&
        !registry.getTable(template.roomId, agentId, game?.id);
      table = canUseRequested
        ? create(template.roomId, roomType, agentId, { ...cfg, room_index: index }, true, now)
        : createNext(template, now, true);
      const next = table.roomId - cfgId * 10000 + count;
      state.nextIndexes.set(sequenceKey, Math.max(next, state.nextIndexes.get(sequenceKey) || 0));
    }
    return describe(table, now);
  }

  function quickTarget(source: PoolTable, accept: (table: PoolTable) => boolean) {
    if (runtime.gameServerDraining || !eligible(source)) return null;
    const key = lifecycle.capacityGroupKey(source);
    const ready = (table: PoolTable) =>
      table !== source && !table.retired && !table.hand && table.phase !== "playing" &&
      lifecycle.capacityGroupKey(table) === key && openToHuman(table) && accept(table);
    const target = active().filter(ready).sort((a, b) =>
      Number(b.phase === "starting") - Number(a.phase === "starting") ||
      humanMembers(b).length - humanMembers(a).length ||
      (b.members?.length || 0) - (a.members?.length || 0),
    )[0];
    if (target) return target;
    const reserve = createNext(source);
    return ready(reserve) ? reserve : null;
  }

  function describe(table: PoolTable, now = Date.now()): PoolRoomSummary {
    const members = table.members || [];
    return {
      roomId: table.roomId,
      roomType: table.roomType,
      gameRoomConfigId: Number(table.cfg?.game_room_config_id) || Math.floor(table.roomId / 10000),
      roomIndex: table.roomId % 10000,
      playMode: Number(table.playMode) || 0,
      totalPeople: members.length,
      humanPeople: members.filter((member) => !member.bot).length,
      maxPeople: capacityOf(table),
      gameId: table.gameId,
      createdAt: table.createdAt,
      expiresAt: table.expiresAt,
      leftTime: lifecycle.remainingSeconds(table, now),
    };
  }

  function list(agentId: unknown, now = Date.now()) {
    return active(now)
      .filter((table: PoolTable) => Number(table.agentId || 0) === Number(agentId || 0))
      .map((table: PoolTable) => describe(table, now));
  }

  return {
    eligible,
    create,
    createNext,
    quickTarget,
    expand,
    allocate,
    list,
    describe,
    track,
    wasAllocated,
    prepareIndices,
  };
}

export function createRoomAccess({
  runtime: rawRuntime,
  gameOf,
  pool,
  financeRoutes,
  gameServerForRoom,
  gameServerSlot,
  assertHundredAgentOwner,
  canonicalHundredRoom,
  canonicalHundredRows,
  resolveRoomGameRoute,
}: RoomAccessContext) {
  const runtime = rawRuntime as unknown as RoomAccessRuntime;
  function ensureTable(
    roomId: number,
    roomType: number | undefined,
    agentId = 0,
  ): PoolTable | null {
    if (!Number.isSafeInteger(Number(roomId)) || Number(roomId) <= 0) return null;
    const cfg = runtime.findConfig(runtime.configs, roomId, roomType);
    const game = gameOf(roomType) || gameOf(cfg?.room_type);
    if (game?.kind === "hundred") {
      assertHundredAgentOwner(rawRuntime, agentId);
      if (!cfg) return null;
      const canonical = canonicalHundredRoom(
        runtime.configs,
        cfg,
        runtime.registry.tables.values() as Iterable<RoomState>,
        agentId,
      );
      if (
        !canonical ||
        Number(canonical.state ?? 1) !== 1 ||
        Number(canonical.game_room_config_id) * 10000 + Number(canonical.room_index || 0) !==
          Number(roomId)
      )
        return null;
    }
    if (roomType !== 101 && game && game.kind !== "hundred") {
      const owner = gameServerForRoom(
        runtime.config as import("../../../../shared/types").ServiceConfig,
        { roomId, roomType: roomType || cfg?.room_type, agentId, gameId: game.id },
      );
      const current = gameServerSlot(runtime.config);
      if (
        !(runtime.config?.game_server_directory && game.kind === "normal") &&
        owner.id !== current.id
      )
        return null;
    }
    let table = game ? runtime.registry.getTable(roomId, agentId, game.id) : null;
    if (table) {
      if (roomType && Number(table.roomType) !== Number(roomType)) return null;
      if (Number(table.roomType) !== 101) resolveRoomGameRoute(financeRoutes, table.cfg);
      if (table.agentId == null) table.agentId = Number(agentId) || 0;
      return table;
    }
    // Only match can create tournament rooms; stale client joins cannot mint chips.
    if (Number(roomType) === 101) return null;
    if (
      (runtime.config?.game_server_directory ||
        (runtime.config?.game_servers?.length as number) > 1) &&
      game?.kind === "normal"
    )
      return null;
    // findConfig has a legacy room-type fallback. It must not let a client
    // forge arbitrary room IDs/indexes and fill memory or exhaust the pool.
    if (
      cfg &&
      (Number(cfg.state ?? 1) !== 1 ||
        Number(cfg.room_type) !== Number(roomType || cfg.room_type) ||
        Math.floor(Number(roomId) / 10000) !== Number(cfg.game_room_config_id) ||
        Number(roomId) % 10000 !== Number(cfg.room_index || 0))
    )
      return null;
    if (!cfg && runtime.env === "prod") return null;
    resolveRoomGameRoute(financeRoutes, cfg as RoomConfig | undefined);
    if (!game) {
      throw new Error(`no game for roomType=${roomType}`);
    }
    if (pool.wasAllocated(roomId, roomType || cfg?.room_type, agentId, cfg as RoomConfig))
      return null;
    table = bindRoomGame(
      game.createTable(roomId, (roomType || cfg?.room_type) as number, cfg as RoomConfig),
      game,
    );
    table.agentId = Number(agentId) || 0;
    runtime.registry.setTable(roomId, table, agentId, game.id);
    pool.track(table);
    return table;
  }

  function registeredHundredGame(session: RoomAccessSession): boolean {
    return (
      runtime.registry.getTable(session.hundredRoomId, session.agentId, session.hundredGameId)
        ?.kind === "hundred"
    );
  }

  function hundredTable(
    session: RoomAccessSession,
    body: RoomAccessRequest = {},
  ): PoolTable | null {
    const roomType = Number(body.roomType || 50);
    const game = gameOf(roomType);
    if (!game || game.kind !== "hundred") return null;
    const requestedId = Number(body.roomId);
    if (requestedId) {
      const existing = runtime.registry.getTable(requestedId, session.agentId, game.id);
      if (existing) resolveRoomGameRoute(financeRoutes, existing.cfg);
      if (existing && Number(existing.roomType) === roomType) return existing;
    }
    const row = canonicalHundredRows(
      runtime.configs,
      runtime.registry.tables.values() as Iterable<RoomState>,
      session.agentId,
    ).find(
      (row) =>
        Number(row.state ?? 1) === 1 &&
        Number(row.room_type) === roomType &&
        (requestedId
          ? Number(row.game_room_config_id) * 10000 + Number(row.room_index || 0) === requestedId
          : game.matchesRoomMode(row.play_mode, body.playMode)),
    );
    return row
      ? ensureTable(
          Number(row.game_room_config_id) * 10000 + Number(row.room_index || 0),
          roomType,
          session.agentId,
        )
      : null;
  }

  return { ensureTable, registeredHundredGame, hundredTable };
}

// This is a read-only hint for the hall. 1105/2102 still authenticate the
// returning socket and check the original carry before transferring control.
function offlineSeat(table: RoomQueryTable, uid: number, agentId: number, currency: string) {
  if (
    table.kind !== "normal" ||
    table.agentId !== agentId ||
    table.closing ||
    table.retired ||
    table.roundAdmission ||
    !table.roomId
  )
    return null;
  const member = table.members?.find((m) => m.uid === uid && !m.bot);
  if (!member?.disconnected || member.pendingDeparture || member.carryDeadline) return null;
  const roomType = Number(table.roomType);
  if (roomType === 101) {
    const match = table.mtt;
    if (!match?.id || match.finished || match.closed || match.fault) return null;
    return { roomId: table.roomId, roomType, playMode: 0, mttId: match.id };
  }
  const owner = member.departureSession;
  const hand = table.hand;
  if (
    !POOLED_ROOM_TYPES.includes(roomType) ||
    table.mtt ||
    !hand ||
    hand.settled ||
    (table.expiresAt && table.expiresAt <= Date.now()) ||
    owner?.userId !== uid ||
    owner.agentId !== agentId ||
    (owner.currency || "CNY") !== currency ||
    !hand.statsPlayers?.some((p) => p.uid === uid)
  )
    return null;
  return {
    roomId: table.roomId,
    roomType,
    playMode: Number(table.playMode || 0),
    gameRoomConfigId: Number(table.cfg?.game_room_config_id),
    roomIndex: table.roomId % 10000,
  };
}

export function createRoomQuery({
  runtime: rawRuntime,
  gameOf,
  pool,
  financeRoutes,
  gameServerSlot,
  assertHundredAgentOwner,
  resolveRoomGameRoute,
  hundredOwner,
  publicGameServerDomain,
  smartBet,
  playerPanel,
  fair,
  cashWallet,
  userCenter,
}: RoomQueryContext) {
  const runtime = rawRuntime as unknown as RoomQueryRuntime;
  async function internalRoomPool(ws: RoomQuerySocket, body: RoomQueryRequest): Promise<void> {
    const respond = (payload: RoomQueryResponse): void => {
      if (ws.readyState === 1)
        ws.send(
          JSON.stringify({
            type: "room-pool-result",
            ...(runtime.config?.game_server_directory ||
            (runtime.config?.game_servers?.length as number) > 1
              ? { instanceId: gameServerSlot(runtime.config).id }
              : {}),
            ...payload,
          }),
        );
    };
    try {
      const uid = Number(body.userId);
      if (
        !Number.isSafeInteger(uid) ||
        uid <= 0 ||
        !runtime.gateway?.validateToken ||
        !(await runtime.gateway.validateToken(body.token, uid))
      ) {
        respond({ code: 401, error: "登录凭证无效" });
        return;
      }
      const profile = await runtime.gateway.getLoginData(uid);
      const agentId = Number(profile?.agentId) || 0;
      if (body.action === "resume-seat") {
        if (!Number.isSafeInteger(agentId) || agentId <= 0) {
          respond({ code: 403, error: "缺少有效代理身份" });
          return;
        }
        const currency = profile?.currency?.symbol || profile?.currencyType || "CNY";
        const seats = runtime.registry
          .listAgentGameRooms(agentId)
          .map((table) => offlineSeat(table, uid, agentId, currency))
          .filter((seat) => seat !== null);
        // Never pick an arbitrary room when more than one seat is eligible.
        respond({ code: 200, data: seats });
        return;
      }
      if (body.action === "hundred-owner") {
        const owner = await hundredOwner(agentId, true);
        respond({ code: 200, data: { ...owner, agentId } });
        return;
      }
      if (body.action === "smart-bet") {
        await hundredOwner(agentId);
        assertHundredAgentOwner(rawRuntime, agentId);
        try {
          respond({
            code: 200,
            data: await smartBet.command(
              {
                userId: uid,
                agentId,
                currency: profile.currency?.symbol || profile.currencyType || "CNY",
              },
              (body.request || {}) as import("../hundred/smart-bet-types").SmartRequest,
            ),
          });
        } catch (error) {
          respond({
            code: (error as RoomQueryError).status || 503,
            error: (error as RoomQueryError).message,
          });
        }
        return;
      }
      if (body.action === "player-profile") {
        const roomId = Number(body.roomId);
        const viewer = [...runtime.registry.sessions.values()].find(
          (s) =>
            Number(s.userId) === uid &&
            Number(s.agentId) === agentId &&
            s.inRoom === true &&
            !s.superseded &&
            s.authenticated !== false &&
            Number(s.roomId) === roomId &&
            s.loginRole !== "hundred",
        );
        const table = viewer && runtime.registry.getTable(roomId, agentId, viewer.gameId);
        if (!table) {
          respond({ code: 403, error: "只能查询当前房间玩家资料" });
          return;
        }
        try {
          respond({
            code: 200,
            data: await playerPanel.profile(viewer!, table, Number(body.targetUid)),
          });
        } catch (error) {
          respond({
            code: (error as RoomQueryError).status || 503,
            error: (error as RoomQueryError).message,
          });
        }
        return;
      }
      if (body.action === "player-records") {
        const roomId = Number(body.roomId);
        const viewer = [...runtime.registry.sessions.values()].find(
          (s) =>
            Number(s.userId) === uid &&
            Number(s.agentId) === agentId &&
            s.inRoom === true &&
            !s.superseded &&
            s.authenticated !== false &&
            Number(s.roomId) === roomId &&
            s.loginRole !== "hundred",
        );
        const table = viewer && runtime.registry.getTable(roomId, agentId, viewer.gameId);
        if (!table || !viewer) {
          respond({ code: 403, error: "只能查看当前房间玩家记录" });
          return;
        }
        try {
          respond({
            code: 200,
            data: await playerPanel.records(
              viewer,
              table,
              Number(body.targetUid),
              Number(body.pageNum || 1),
              Number(body.pageSize || 10),
            ),
          });
        } catch (error) {
          respond({
            code: (error as RoomQueryError).status || 503,
            error: (error as RoomQueryError).message,
          });
        }
        return;
      }
      if (body.action === "room-history-detail") {
        const roomId = Number(body.roomId),
          inningNum = Number(body.inningNum),
          roomType = Number(body.roomType);
        if (
          !Number.isSafeInteger(roomId) ||
          roomId <= 0 ||
          !Number.isSafeInteger(inningNum) ||
          inningNum <= 0 ||
          (body.roomType != null && (!Number.isSafeInteger(roomType) || roomType <= 0))
        ) {
          respond({ code: 400, error: "无效房间或牌局编号" });
          return;
        }
        const viewer = [...runtime.registry.sessions.values()].find(
          (session) =>
            Number(session.userId) === uid &&
            Number(session.agentId) === agentId &&
            session.inRoom === true &&
            !session.superseded &&
            session.authenticated !== false &&
            Number(session.roomId) === roomId &&
            session.loginRole !== "hundred",
        );
        const table = viewer && runtime.registry.getTable(roomId, agentId, viewer.gameId);
        if (!table || table.closing || (body.roomType != null && Number(table.roomType) !== roomType)) {
          respond({ code: 403, error: "只能查看当前房间的牌局回顾" });
          return;
        }
        const historyTable = table as unknown as RoomState;
        const game = boundRoomGame(historyTable),
          provider = game?.kind === "normal" ? game.developmentHistory : undefined;
        if (!provider || (provider.accepts && !provider.accepts(historyTable))) {
          respond({ code: 404, error: "没有找到这局牌的回顾" });
          return;
        }
        respond({ code: 200, data: provider.read(historyTable, inningNum, uid) });
        return;
      }
      if (body.action === "fair-code") {
        const roomId = Number(body.gameRoomId),
          inning = Number(body.currentInning);
        if (
          !Number.isSafeInteger(roomId) ||
          roomId <= 0 ||
          !Number.isSafeInteger(inning) ||
          inning <= 0 ||
          (body.roomType != null &&
            (!Number.isSafeInteger(Number(body.roomType)) || Number(body.roomType) <= 0))
        ) {
          respond({ code: 400, error: "Invalid fair-code query" });
          return;
        }
        const candidates = runtime.registry
          .listAgentGameRooms(agentId)
          .filter(
            (table: RoomQueryTable) =>
              Number(table.roomId) === roomId &&
              (body.roomType == null || Number(table.roomType) === Number(body.roomType)) &&
              !table.closing,
          );
        const table = candidates.length === 1 ? candidates[0] : null;
        const fairTable = table as unknown as import("../fair/types").FairTable | null;
        const publicReplay = Boolean(
          table && publicHundredProof(table.roomType) &&
          table.hundredHistory?.some((row) => row.inning === inning && !row.viewers.length) &&
          [...runtime.registry.sessions.values()].some((session) =>
            session.userId === uid && session.agentId === agentId &&
            session.authenticated === true && !session.superseded &&
            ((session.hundredInRoom === true && session.hundredGameId === table.gameId &&
              session.hundredRoomIds?.has(roomId)) ||
             (session.inRoom === true && session.roomId === roomId && session.gameId === table.gameId)),
          ),
        );
        // Public room replays can use the live proof once its completed
        // version has been acknowledged by the same durable store.
        let data = fairTable && (runtime.env !== "prod" ||
          (publicReplay && fairTable.fairCodes?.get(inning)?.proofId))
          ? fair.fairCodeDetail(fairTable, uid, inning, publicReplay)
          : null;
        if (runtime.env === "prod" && !data) {
          const saved = await (runtime.gateway || runtime.rpc?.gateway)!.fairProof("read", {
            agentId,
            userId: uid,
            roomId,
            inning,
            roomType: Number(body.roomType) || 0,
          });
          data = saved && (!publicHundredProof(saved.roomType) || saved.finishedAt)
            ? fair.fairCodeDetail(
                {
                  currentInning: inning,
                  fairCodes: new Map<number, import("../fair/types").FairProof>([
                    [inning, fair.restoreFairProof(saved)],
                  ]),
                },
                uid,
                inning,
              )
            : null;
        }
        respond(
          data
            ? { code: 200, data }
            : { code: 404, error: "Fair-code record not found or not authorized" },
        );
        return;
      }
      if (body.action === "wallet" && runtime.env === "dev") {
        const account = { userId: uid, agentId, wallet: 0 };
        await runtime.wallet.load(account);
        respond({ code: 200, data: { walletAmount: account.wallet } });
        return;
      }
      if (body.action === "hundred-list") {
        await hundredOwner(agentId);
        assertHundredAgentOwner(rawRuntime, agentId);
        respond({
          code: 200,
          data: listHundredLobbyRooms(
            rawRuntime,
            gameOf as import("../hundred/types").HundredLobbyGameOf,
            agentId,
            body,
          ),
        });
        return;
      }
      if (body.action === "user-center" && runtime.env === "dev") {
        const query = {
          kind: body.kind,
          page: Number(body.page),
          size: Number(body.size),
          startTime: Number(body.startTime),
          endTime: Number(body.endTime),
          roomType: Number(body.roomType) || 0,
          roomId: Number(body.roomId) || 0,
          inning: Number(body.inning) || 0,
          sortDesc: body.sortDesc !== false,
          userId: uid,
          agentId,
          currency: profile.currency?.symbol || "CNY",
        };
        if (
          !["funds", "tickets", "battles", "hands", "round", "room", "matches", "match"].includes(
            query.kind as string,
          ) ||
          !Number.isSafeInteger(query.page) ||
          query.page < 1 ||
          !Number.isSafeInteger(query.size) ||
          query.size < 1 ||
          query.size > 100 ||
          !Number.isFinite(query.startTime) ||
          !Number.isFinite(query.endTime) ||
          query.startTime > query.endTime ||
          query.endTime - query.startTime > 30 * 86400000
        ) {
          respond({ code: 400, error: "Invalid user-center query" });
          return;
        }
        respond({ code: 200, data: userCenter.query(query) });
        return;
      }
      if (body.action === "list") {
        const node = gameServerSlot(runtime.config || {});
        const rooms = pool.list(agentId).map((room) => ({
          ...room,
          gameServerId: node.id,
          gameServerDomain: runtime.config?.game_server_public_ws_url || node.public_ws_url,
        }));
        respond({ code: 200, data: rooms });
        return;
      }
      if (body.action === "carry-room") {
        const account = { userId: uid, agentId, currency: profile?.currency?.symbol || "CNY" };
        const carry = await cashWallet.refreshCarry(account);
        const roomId = Number(
          String(carry?.tableKey || "")
            .split(":")
            .at(-1),
        );
        const node = gameServerSlot(runtime.config || {});
        const rooms = pool.list(agentId);
        // Live 21 uses the wallet directly and has no cash carry to locate.
        // Look up the verified player's seat even on a full remote table.
        const room = roomId
          ? rooms.find((item) => Number(item.roomId) === roomId)
          : rooms.find((item) => {
              if (item.roomType !== 31 || item.playMode !== 1) return false;
              const table = runtime.registry.getTable(item.roomId, agentId, item.gameId);
              return table?.members?.some((m) => !m.bot && m.uid === uid);
            });
        respond({
          code: 200,
          data: room
            ? {
                ...room,
                gameServerId: node.id,
                gameServerDomain: runtime.config?.game_server_public_ws_url || node.public_ws_url,
              }
            : carry
              ? { carryUnresolved: true, roomId, roomType: 0 }
              : body.includeCandidates === true
                ? rooms.filter((item) =>
                    item.gameRoomConfigId === Number(body.gameRoomConfigId) &&
                    item.roomType === Number(body.roomType))
                : null,
        });
        return;
      }
      if (body.action !== "allocate") {
        respond({ code: 400, error: "无效房间操作" });
        return;
      }
      const cfg = (runtime.configs || []).find(
        (row) =>
          Number(row.state ?? 1) === 1 &&
          Number(row.game_room_config_id) === Number(body.gameRoomConfigId) &&
          Number(row.room_type) === Number(body.roomType),
      );
      if (!cfg) {
        respond({ code: 404, error: "未找到房间配置" });
        return;
      }
      if (Number(cfg.room_type) !== 101) resolveRoomGameRoute(financeRoutes, cfg);
      const allocationGame = gameOf(cfg.room_type);
      if (
        allocationGame?.kind === "normal" &&
        Number(cfg.room_type) !== 101 &&
        allocationGame.seatFundingMode(Number(cfg.play_mode) || 0) !== "wallet"
      ) {
        const account = { userId: uid, agentId, currency: profile?.currency?.symbol || "CNY" };
        const carry = await cashWallet.refreshCarry(account);
        if (carry) {
          const owned = pool
            .list(agentId)
            .find(
              (room) => Number(room.roomId) === Number(String(carry.tableKey).split(":").at(-1)),
            );
          if (
            !owned ||
            Number(owned.roomType) !== Number(cfg.room_type) ||
            Number(owned.gameRoomConfigId) !== Number(cfg.game_room_config_id)
          ) {
            throw Object.assign(new Error("当前仍有棋牌桌带入，请先离座"), { code: 503 });
          }
          const node = gameServerSlot(runtime.config || {});
          respond({
            code: 200,
            data: {
              ...owned,
              gameServerId: node.id,
              gameServerDomain: runtime.config?.game_server_public_ws_url || node.public_ws_url,
            },
          });
          return;
        }
      }
      const node = gameServerSlot(runtime.config || {});
      if (runtime.gameServerDraining)
        throw Object.assign(new Error("游戏服正在排空，不再接收新桌"), { code: 503 });
      await pool.prepareIndices(agentId, cfg);
      const auxiliary = await hundredOwner(agentId);
      respond({
        code: 200,
        data: {
          ...pool.allocate(agentId, cfg, body.roomIndex, Date.now(), { userId: uid }),
          gameServerId: node.id,
          gameServerDomain: runtime.config?.game_server_public_ws_url || node.public_ws_url,
          hundredDomain: publicGameServerDomain(auxiliary, true),
          hundredGameServerId: auxiliary.id,
        },
      });
    } catch (error) {
      runtime.log.error("room pool query failed", (error as RoomQueryError).message);
      respond({
        code: 503,
        error:
          (error as RoomQueryError).code === 503
            ? (error as RoomQueryError).message
            : "房间暂不可用",
      });
    }
  }

  return { internalRoomPool };
}
