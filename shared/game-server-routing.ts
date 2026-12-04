import type { HandlerRoutingRuntime } from "./game-server-routing-types.ts";
import type {
  GameRuntime,
  RoomState,
  ServiceConfig,
  GameServerNode,
  RoomConfig,
  AgentId,
  RedisCommands,
} from "./types.ts";
import type {
  DirectoryOptions,
  StoredDirectoryNode,
  RoutingError,
  RoutingRuntime,
  RoomRouteRequest,
  FaultOptions,
} from "./game-server-routing-types.ts";
import { createHash, randomUUID } from "node:crypto";

export const POOLED_ROOM_TYPES = Object.freeze([19, 24, 25, 26, 27, 28, 30, 31, 32]);
export const HUNDRED_ROOM_TYPES = Object.freeze([50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 62]);
export const isHundredRoomType = (value: unknown): boolean =>
  HUNDRED_ROOM_TYPES.includes(Number(value));
export const hundredMode = (row: RoomConfig | RoomState): number =>
  Number(row.room_type ?? row.roomType) === 62 &&
  [0, 1].includes(Number(row.play_mode ?? row.playMode ?? (row as RoomState).cfg?.play_mode ?? 0))
    ? 0
    : Number(row.play_mode ?? row.playMode ?? (row as RoomState).cfg?.play_mode ?? 0);
export function canonicalHundredRows<T extends RoomConfig>(
  rows: readonly T[] = [],
  liveTables: Iterable<RoomState> = [],
  agentId?: AgentId,
): T[] {
  const selected = new Map<string, T | RoomConfig | undefined>();
  for (const row of [...rows]
    .filter((row) => Number(row.state ?? 1) === 1)
    .sort(
      (a, b) =>
        Number(a.sort_index || 0) - Number(b.sort_index || 0) ||
        Number(a.game_room_config_id) - Number(b.game_room_config_id) ||
        Number(a.room_index || 0) - Number(b.room_index || 0),
    )) {
    const key = isHundredRoomType(row.room_type)
      ? `${Number(row.room_type)}:${hundredMode(row)}`
      : null;
    if (key && !selected.has(key)) selected.set(key, row);
  }
  for (const table of liveTables)
    if (
      table.kind === "hundred" &&
      (agentId == null || Number(table.agentId) === Number(agentId))
    ) {
      const row = rows.find(
        (row) =>
          Number(row.room_type) === Number(table.roomType) &&
          Number(row.game_room_config_id) * 10000 + Number(row.room_index || 0) ===
            Number(table.roomId),
      );
      selected.set(`${Number(table.roomType)}:${hundredMode(table)}`, row || table.cfg);
    }
  return rows.filter(
    (row) =>
      !isHundredRoomType(row.room_type) ||
      selected.get(`${Number(row.room_type)}:${hundredMode(row)}`) === row,
  );
}
export function canonicalHundredRoom(
  rows: RoomConfig[],
  row: RoomConfig,
  liveTables: Iterable<RoomState> = [],
  agentId?: AgentId,
): RoomConfig | null {
  return (
    canonicalHundredRows(rows, liveTables, agentId).find(
      (candidate) =>
        Number(candidate.room_type) === Number(row.room_type) &&
        hundredMode(candidate) === hundredMode(row),
    ) || null
  );
}

// All hundred games for one trusted agent share an immutable instance pin.
// New membership only affects agents that have never been assigned before.
export async function hundredGameServerForAgent(
  rawRuntime: GameRuntime,
  agentId: AgentId,
): Promise<GameServerNode> {
  const runtime = rawRuntime as unknown as RoutingRuntime;
  agentId = Number(agentId);
  const config = runtime.config || {};
  if (
    (!Number.isSafeInteger(agentId) || agentId <= 0) &&
    !(
      runtime.env !== "prod" &&
      !config.game_server_directory &&
      normalizeGameServers(config).length === 1
    )
  )
    throw Object.assign(new Error("有效的代理身份是百人路由的必要条件"), {
      status: 403,
      code: 403,
    });
  if (!config.game_server_directory) return selectGameServer(config, `hundred-agent:${agentId}`);
  const redis = runtime.bus?.redis || runtime.rpc?.bus?.redis;
  if (!redis?.eval) throw new Error("Hundred agent ownership requires Redis");
  const all = await discoverGameServers(rawRuntime, { includeOffline: true });
  const candidates = all.filter((node) => node.online && !node.draining);
  // This hash accepts directory slots with gaps after removal.
  const score = (node: GameServerNode) =>
    createHash("sha256").update(`hundred-agent:${agentId}\0${node.id}`).digest("hex");
  candidates.sort((a, b) => score(b).localeCompare(score(a)));
  const keys = [
    "gogame:hundred-agent-owners:v1",
    "gogame:game-server-registry:v2",
    ...candidates.map((node) => `gogame:game-server-instance:${node.id}`),
  ];
  const script = `local old=redis.call('HGET',KEYS[1],ARGV[1]); if old then return old end
for i=2,#ARGV do local raw=redis.call('HGET',KEYS[2],ARGV[i]); if raw then local row=cjson.decode(raw)
if row.ready and not row.draining and redis.call('GET',KEYS[i+1])==row.token then redis.call('HSET',KEYS[1],ARGV[1],ARGV[i]); return ARGV[i] end end end return ''`;
  const id: unknown = await redis.eval(
    script,
    keys.length,
    ...keys,
    String(agentId),
    ...candidates.map((node) => node.id),
  );
  const owner = all.find((node) => node.id === id);
  if (!owner?.online)
    throw Object.assign(new Error("该代理原百人实例不可用，禁止另建房间替代开奖"), {
      status: 503,
      code: 503,
    });
  return owner;
}
export function assertHundredAgentOwner(rawRuntime: GameRuntime, agentId: AgentId): void {
  const runtime = rawRuntime as unknown as RoutingRuntime;
  const config = runtime.config || {};
  const owner = config.game_server_directory
    ? runtime.hundredAgentOwners?.get(Number(agentId))
    : selectGameServer(config, `hundred-agent:${Number(agentId)}`);
  if (!owner || owner.id !== gameServerSlot(config).id)
    throw Object.assign(new Error("该代理百人游戏不属于当前实例"), { status: 409, code: 409 });
}

export function normalizeGameServers(
  config: ServiceConfig = {},
): readonly Readonly<GameServerNode>[] {
  const configured: readonly GameServerNode[] = Array.isArray(config.game_servers)
    ? config.game_servers
    : [];
  const rows = configured.length
    ? configured
    : [
        {
          id: config.game_server_instance_id || "game-server-1",
          slot: 0,
          address: config.game_server || `127.0.0.1:${config.game_ws_port || 11045}`,
          public_ws_url: config.public?.game_ws_url || "",
          public_hundred_ws_url: config.public?.hundred_ws_url || config.public?.game_ws_url || "",
        },
      ];
  const ids = new Set<string>(),
    slots = new Set<number>();
  const result = rows.map((row, index) => {
    const id = String(row?.id || "");
    const slot = Number(row?.slot ?? index);
    const address = String(row?.address || row?.internal_address || "");
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id) || ids.has(id))
      throw new Error("Invalid or duplicate game-server id");
    if (!Number.isSafeInteger(slot) || slot < 0 || slots.has(slot))
      throw new Error("Invalid or duplicate game-server slot");
    if (!address) throw new Error(`Missing internal address for ${id}`);
    const internal = new URL(address.includes("://") ? address : "ws://" + address);
    if (
      !["ws:", "wss:"].includes(internal.protocol) ||
      internal.username ||
      internal.password ||
      internal.search ||
      internal.hash
    )
      throw new Error(`Invalid internal address for ${id}`);
    for (const key of ["public_ws_url", "public_hundred_ws_url"]) {
      const value = row[key as "public_ws_url" | "public_hundred_ws_url"];
      if (value) {
        const url = new URL(value);
        if (
          !["ws:", "wss:"].includes(url.protocol) ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        )
          throw new Error(`Invalid ${key} for ${id}`);
      }
    }
    ids.add(id);
    slots.add(slot);
    return Object.freeze({
      id,
      slot,
      address,
      public_ws_url: String(row.public_ws_url || ""),
      public_hundred_ws_url: String(row.public_hundred_ws_url || row.public_ws_url || ""),
    });
  });
  if (!result.length) throw new Error("At least one game-server instance is required");
  const ordered = [...result].sort((a, b) => a.slot - b.slot);
  for (let index = 0; index < ordered.length; index++) {
    if (ordered[index].slot !== index)
      throw new Error("Game-server slots must be contiguous starting at zero");
  }
  return Object.freeze(ordered);
}

// Rendezvous hashing fixes a match to one configured instance. Do not change
// the node set while matches are active; membership migration is a later step.
export function selectGameServer(config: ServiceConfig, key: string): Readonly<GameServerNode> {
  const nodes = normalizeGameServers(config);
  let selected: Readonly<GameServerNode> | undefined,
    score = "";
  for (const node of nodes) {
    const current = createHash("sha256")
      .update(String(key))
      .update("\0")
      .update(node.id)
      .digest("hex");
    if (!selected || current > score) {
      selected = node;
      score = current;
    }
  }
  return selected!;
}

export function gameServerForRoom(
  config: ServiceConfig,
  room: RoomRouteRequest,
): Readonly<GameServerNode> {
  const nodes = normalizeGameServers(config);
  const roomType = Number(room?.roomType ?? room?.room_type);
  if (isHundredRoomType(roomType)) {
    if (nodes.length === 1 && !config.game_server_directory) return nodes[0];
    if (config.game_server_directory) throw new Error("百人动态路由必须查询代理固定归属");
    if (!Number.isSafeInteger(Number(room?.agentId)) || Number(room.agentId) <= 0)
      throw new Error("百人路由缺少可信代理身份");
    return selectGameServer(config, `hundred-agent:${Number(room.agentId)}`);
  }
  if ([61, 63].includes(roomType)) return nodes[0];
  if (POOLED_ROOM_TYPES.includes(roomType)) {
    const roomId = Number(room?.roomId ?? room?.room_id);
    if (!Number.isSafeInteger(roomId) || roomId <= 0)
      throw new Error("A valid room id is required to route a room");
    const slot = (((roomId % 10000) % nodes.length) + nodes.length) % nodes.length;
    return nodes[slot];
  }
  const roomId = Number(room?.roomId ?? room?.room_id);
  if (!Number.isSafeInteger(roomId) || roomId <= 0)
    throw new Error("A valid room id is required to route a room");
  return selectGameServer({ game_servers: nodes }, `${roomType}:${roomId}`);
}

export function publicGameServerDomain(
  node: Pick<GameServerNode, "public_ws_url" | "public_hundred_ws_url">,
  hundred = false,
): string {
  const value = hundred ? node?.public_hundred_ws_url : node?.public_ws_url;
  if (!value) return "";
  const url = new URL(value);
  return url.host + (url.pathname === "/" ? "" : url.pathname);
}

export function gameServerSlot(config: ServiceConfig = {}): Readonly<GameServerNode> {
  const nodes = normalizeGameServers(config);
  const id = String(config.game_server_instance_id || nodes[0].id);
  const node = nodes.find((item) => item.id === id);
  if (!node) throw new Error(`Unknown game-server instance id: ${id}`);
  if (
    Number(config.game_server_instance_slot ?? node.slot) !== node.slot ||
    Number(config.game_server_instance_count ?? nodes.length) !== nodes.length
  ) {
    throw new Error("game-server instance slot/count does not match game_servers");
  }
  return node;
}

// Timer and process lifetime belong to boot.js. This controller only performs
// token-checked Redis operations and exposes a conservative local deadline.
export async function acquireGameServerLease(
  config: ServiceConfig,
  redis: RedisCommands,
  { clock = Date.now, token = randomUUID() }: { clock?: () => number; token?: string } = {},
) {
  const nodes = normalizeGameServers(config),
    node = gameServerSlot(config),
    ttl = 30000;
  if (!redis?.set || !redis?.eval || !redis?.get)
    throw new Error("Multi-instance game-server requires Redis leases");
  const topology = createHash("sha256").update(JSON.stringify(nodes)).digest("hex");
  const topologyKey = "gogame:game-server-topology:v1";
  if (!config.game_server_directory) {
    await redis.set(topologyKey, topology, "NX");
    if ((await redis.get(topologyKey)) !== topology)
      throw new Error("Game-server topology mismatch; drain rooms before changing nodes");
  }
  const key = `gogame:game-server-instance:${node.id}`,
    began = clock();
  if ((await redis.set(key, token, "PX", ttl, "NX")) !== "OK")
    throw new Error("Game-server instance id is already owned: " + node.id);
  let deadline = began + ttl - 2000;
  const directory = config.game_server_directory ? createGameServerDirectory(redis, config) : null;
  let draining = directory
    ? (await directory.register(node, token, { ready: false })).draining
    : false;
  return {
    isValid: () => clock() < deadline,
    get draining() {
      return draining;
    },
    async renew(metrics: Partial<GameServerNode> = {}) {
      const started = clock();
      if (started >= deadline) throw new Error("Game-server lease expired");
      try {
        const result: unknown = await redis.eval(
          "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('PEXPIRE',KEYS[1],ARGV[2]) else return 0 end",
          1,
          key,
          token,
          ttl,
        );
        if (Number(result) !== 1 || clock() >= deadline)
          throw new Error("Game-server lease ownership lost");
        deadline = started + ttl - 2000;
        if (directory) draining = (await directory.register(node, token, metrics)).draining;
      } catch (error: unknown) {
        deadline = 0;
        throw error;
      }
    },
    async release(): Promise<unknown> {
      deadline = 0;
      return redis.eval(
        "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end",
        1,
        key,
        token,
      );
    },
  };
}

const DIRECTORY_KEY = "gogame:game-server-registry:v2";
export function createGameServerDirectory(redis: RedisCommands, config: ServiceConfig = {}) {
  if (!redis?.hgetall || !redis?.eval)
    throw new Error("Game-server directory requires Redis hash/Lua operations");
  return {
    async register(node: GameServerNode, token: string, metrics: Partial<GameServerNode> = {}) {
      const value = { ...node, token, updatedAt: Date.now(), ...metrics };
      const script = `if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
local previous=redis.call('HGET',KEYS[2],ARGV[2]); local row=cjson.decode(ARGV[3])
if previous then local old=cjson.decode(previous); row.draining=old.draining or false else row.draining=false end
redis.call('HSET',KEYS[2],ARGV[2],cjson.encode(row)); if row.draining then return 2 else return 1 end`;
      const result: unknown = await redis.eval(
        script,
        2,
        `gogame:game-server-instance:${node.id}`,
        DIRECTORY_KEY,
        token,
        node.id,
        JSON.stringify(value),
      );
      if (![1, 2].includes(Number(result)))
        throw new Error("Cannot publish game-server status after losing ownership");
      return { draining: Number(result) === 2 };
    },
    async list({ includeOffline = false }: DirectoryOptions = {}) {
      const rows = Object.values(await redis.hgetall!(DIRECTORY_KEY));
      return (
        await Promise.all(
          rows.map(async (raw) => {
            const row = JSON.parse(raw) as StoredDirectoryNode,
              token = await redis.get(`gogame:game-server-instance:${row.id}`);
            const online = Boolean(token && token === row.token && row.ready);
            const { token: privateToken, ...publicRow } = row;
            return includeOffline || online ? { ...publicRow, online } : null;
          }),
        )
      )
        .filter(Boolean)
        .sort((a, b) => a!.id.localeCompare(b!.id)) as (GameServerNode & { online: boolean })[];
    },
    async get(id: string): Promise<GameServerNode | null> {
      return (
        (await this.list({ includeOffline: true })).find((row: GameServerNode) => row.id === id) ||
        null
      );
    },
    async drain(id: string, draining: boolean): Promise<GameServerNode | null> {
      if (typeof draining !== "boolean")
        throw Object.assign(new Error("draining must be a boolean"), { status: 400 });
      const result: unknown = await redis.eval(
        `local raw=redis.call('HGET',KEYS[1],ARGV[1]); if not raw then return 0 end
if ARGV[2]=='1' then for _,owner in ipairs(redis.call('HVALS',KEYS[2])) do if owner==ARGV[1] then return -1 end end end
local row=cjson.decode(raw); row.draining=ARGV[2]=='1'; redis.call('HSET',KEYS[1],ARGV[1],cjson.encode(row)); return 1`,
        2,
        DIRECTORY_KEY,
        "gogame:hundred-agent-owners:v1",
        id,
        draining ? "1" : "0",
      );
      if (Number(result) === -1)
        throw Object.assign(new Error("实例承载代理百人游戏，需结清后维护迁移，不能在线排空"), {
          status: 409,
        });
      if (Number(result) !== 1)
        throw Object.assign(new Error("Game-server instance not found"), { status: 404 });
      return this.get(id);
    },
  };
}

export async function discoverGameServers(
  rawRuntime: GameRuntime,
  { includeDraining = true, includeOffline = false }: DirectoryOptions = {},
) {
  const runtime = rawRuntime as unknown as RoutingRuntime;
  if (!runtime.config?.game_server_directory) return normalizeGameServers(runtime.config);
  const redis = runtime.bus?.redis || runtime.rpc?.bus?.redis;
  const rows = await createGameServerDirectory(redis!, runtime.config).list({ includeOffline });
  return rows.filter((row) => includeDraining || !row.draining);
}

// Exception records intentionally contain identifiers/financial correlation,
// never login tokens, private keys, or full request/config payloads.
export function logGameServerFault(
  rawRuntime: GameRuntime,
  rawError: unknown,
  { event = "game-server-exception", session, table, fatal = false }: FaultOptions = {},
) {
  const runtime = rawRuntime as unknown as RoutingRuntime;
  const error = rawError as RoutingError;
  const tables = table ? [table] : fatal ? [...(runtime.registry?.tables?.values() || [])] : [];
  // An in-memory tournament hand that threw is no longer trustworthy. Match
  // will persist its void/refund decision; no game-state reconstruction occurs.
  const processLost =
    fatal &&
    ["uncaughtException", "unhandledRejection", "game-server-lease-failed"].includes(event);
  for (const room of tables)
    if (
      room.mtt &&
      (table || processLost) &&
      (processLost || !(Number(error?.status) >= 400 && Number(error?.status) < 500))
    )
      room.mtt.fault = {
        at: Date.now(),
        event,
        message: String(error?.message || error).slice(0, 300),
      };
  const base = {
    event,
    at: new Date().toISOString(),
    instanceId: runtime.config?.game_server_instance_id || "single",
    pid: process.pid,
    fatal,
    error: {
      name: error?.name || "Error",
      code: error?.code || "",
      message: String(error?.message || error),
      stack: String(error?.stack || "").slice(0, 12000),
      ...(error?.cause
        ? {
            cause: {
              code: error.cause.code || "",
              message: String(error.cause.message || error.cause),
              stack: String(error.cause.stack || "").slice(0, 6000),
            },
          }
        : {}),
    },
    tableCount: runtime.registry?.tables?.size || 0,
    connectionCount: runtime.registry?.sessions?.size || 0,
    ...(session
      ? {
          player: {
            agentId: session.agentId,
            userId: session.userId,
            roomId: session.roomId,
            currency: session.currency,
            loginRole: session.loginRole,
          },
        }
      : {}),
    recovery: "disabled",
    fundsReplay: false,
  };
  runtime.log!.error(JSON.stringify(base));
  for (const room of tables) {
    const finance =
      runtime.rpc?.common?.[Symbol.for("gogame.lottery.round-finance.v1")]?.rounds?.get(
        (room.lotteryRound || room.hand)!,
      ) ||
      room.roundFinance ||
      room.finance ||
      {};
    runtime.log!.error(
      JSON.stringify({
        ...base,
        event: "game-room-exception-detail",
        error: undefined,
        room: {
          agentId: room.agentId,
          roomId: room.roomId,
          gameId: room.gameId,
          roomType: room.roomType,
          phase: room.phase,
          inning: room.currentInning,
          createdAt: room.createdAt,
          expiresAt: room.expiresAt,
          matchId: room.mtt?.id,
          handId: room.hand?.id || room.hand?.inning,
          deadline: room.hand?.deadline,
          members: (room.members || []).map((member) => ({
            uid: member.uid,
            pos: member.pos,
            point: member.point,
            bot: Boolean(member.bot),
            totalBet: member.totalBet,
          })),
          observers: (room.observers || []).map((member) => member.uid),
          finance: {
            roundId: finance.roundId,
            roundKey: finance.roundKey || room.roundKey,
            reservationId: finance.reservation?.id || finance.reservationId,
            phase: finance.phase || finance.status,
            revision: finance.revision,
            blocked: Boolean(finance.blocked),
            lastOperation: finance.lastOperation,
          },
          pending: {
            admission: Boolean(room.admissionTask || room.roundAdmission),
            carryOut: Boolean(room.partialCarryOut),
            closure: Boolean(room.closureTask),
          },
        },
      }),
    );
  }
}

export function initializeHandlerRouting(rawRuntime: GameRuntime) {
  const runtime = rawRuntime as unknown as HandlerRoutingRuntime;
  runtime.hundredAgentOwners ||= new Map<number, GameServerNode>();
  async function hundredOwner(agentId: number | undefined, fresh = false): Promise<GameServerNode> {
    if (!fresh && runtime.hundredAgentOwners!.has(Number(agentId)))
      return runtime.hundredAgentOwners!.get(Number(agentId))!;
    const owner = await hundredGameServerForAgent(rawRuntime, agentId as number);
    runtime.hundredAgentOwners!.set(Number(agentId), owner);
    return owner;
  }
  const hundredIdentities = new Set<string>();
  for (const table of runtime.registry.tables.values())
    if (table.kind === "hundred") {
      const key = `${table.agentId}:${table.roomType}:${hundredMode(table)}`;
      if (hundredIdentities.has(key))
        throw new Error("同代理同百人玩法已有多张活动桌，需维护结束旧桌后切换");
      hundredIdentities.add(key);
    }
  if ((runtime.config?.game_servers?.length as number) > 1) {
    const node = gameServerSlot(runtime.config);
    const signature = JSON.stringify(
      runtime.config!.game_servers!.map((item) => [
        item.id,
        item.slot,
        item.address,
        item.public_ws_url,
        item.public_hundred_ws_url,
      ]),
    );
    if (runtime.gameServerTopology && runtime.gameServerTopology !== signature)
      throw new Error("Cannot change game-server topology in an active process");
    runtime.gameServerTopology = signature;
    runtime.gameServerNode = node;
  }
  return { hundredOwner };
}
