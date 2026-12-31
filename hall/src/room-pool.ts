import type { GameRuntime, GameServerNode } from "../../shared/types";
import type {
  HallPoolAction,
  HallPoolResults,
  HallPoolCredentials,
  HallPoolSelection,
  HallPoolRuntime,
  HallPoolEnvelope,
  HallPoolRoom,
} from "./types";
import WebSocket from "ws";
import {
  gameServerForRoom,
  normalizeGameServers,
  publicGameServerDomain,
  selectGameServer,
  discoverGameServers,
  isHundredRoomType,
} from "../../shared/game-server-routing";

const ROOM_POOL_TIMEOUT_MS = 20_000;

function requestNode<A extends HallPoolAction>(
  node: Readonly<GameServerNode>,
  params: HallPoolCredentials,
  action: A,
  selection: HallPoolSelection = {},
  timeoutMs = ROOM_POOL_TIMEOUT_MS,
): Promise<HallPoolResults[A]> {
  const endpoint = new URL(/^wss?:\/\//.test(node.address) ? node.address : "ws://" + node.address);
  const socket = new WebSocket(endpoint);
  return new Promise<HallPoolResults[A]>((resolve, reject) => {
    let settled = false;
    const finish = (error: unknown, data?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
        socket.close();
      error ? reject(error) : resolve(data as HallPoolResults[A]);
    };
    const timer = setTimeout(() => {
      finish(Object.assign(new Error("游戏服房间请求超时"), { code: 503 }));
      socket.terminate();
    }, timeoutMs);
    socket.on("error", () => finish(Object.assign(new Error("房间服务暂不可用"), { code: 503 })));
    socket.on("close", () => {
      if (!settled) finish(Object.assign(new Error("房间服务暂不可用"), { code: 503 }));
    });
    socket.on("open", () =>
      socket.send(
        JSON.stringify({
          type: "room-pool",
          action,
          userId: Number(params.userId),
          token: String(params.token || params.userToken || ""),
          ...selection,
        }),
      ),
    );
    socket.on("message", (raw) => {
      let response: HallPoolEnvelope | null | undefined;
      try {
        response = JSON.parse(raw.toString());
      } catch {
        finish(Object.assign(new Error("游戏服房间响应无效"), { code: 503 }));
        return;
      }
      if (response?.type !== "room-pool-result") {
        finish(Object.assign(new Error("游戏服房间响应无效"), { code: 503 }));
        return;
      }
      if (response.instanceId && response.instanceId !== node.id) {
        finish(Object.assign(new Error("游戏服实例路由不匹配"), { code: 503 }));
        return;
      }
      if (response.code !== 200) {
        finish(
          Object.assign(new Error((response.error || "房间服务暂不可用") as string), {
            code: response.code || 503,
          }),
        );
        return;
      }
      finish(null, response.data);
    });
  });
}

// A hall login must not wait for the normal 20-second allocation timeout.
// Existing rooms may live on draining nodes. No list/allocate fallback here.
export async function findResumeSeat(runtime: HallPoolRuntime, params: HallPoolCredentials) {
  const nodes = await discoverGameServers(runtime as GameRuntime);
  const results = await Promise.all(
    nodes.map(async (node) => {
      const seats = await requestNode(node, params, "resume-seat", {}, 600);
      if (!Array.isArray(seats)) throw new Error("Invalid seat lookup response");
      return seats.map((seat) => ({ seat, node }));
    }),
  );
  const matches = results.flat();
  return matches.length === 1 ? matches[0] : null;
}

function withOwner(data: unknown, node: Readonly<GameServerNode>): unknown {
  if (Array.isArray(data)) return data.map((row: unknown) => withOwner(row, node));
  if (!data || typeof data !== "object") return data;
  return {
    ...data,
    gameServerId: node.id,
    gameServerDomain: publicGameServerDomain(node),
    hundredDomain:
      (data as { hundredDomain?: unknown }).hundredDomain || publicGameServerDomain(node, true),
  };
}

function hasSeat(room: HallPoolRoom): boolean {
  return Number(room.maxPeople) > Number(room.totalPeople);
}
function occupancy(room: HallPoolRoom): number {
  return Number(room.totalPeople) / Math.max(1, Number(room.maxPeople));
}
function samePool(
  room: { gameRoomConfigId?: unknown; roomType?: unknown },
  selection: HallPoolSelection,
): boolean {
  return (
    Number(room.gameRoomConfigId) === Number(selection.gameRoomConfigId) &&
    Number(room.roomType) === Number(selection.roomType)
  );
}

async function allRooms(
  nodes: readonly Readonly<GameServerNode>[],
  params: HallPoolCredentials,
  candidates?: ReadonlyMap<string, HallPoolRoom[]>,
): Promise<HallPoolRoom[]> {
  const rows = await Promise.all(
    nodes.map(async (node) => ({
      node,
      rooms: candidates?.get(node.id) ?? await requestNode(node, params, "list"),
    })),
  );
  return rows.flatMap(({ node, rooms }) =>
    (rooms || []).map((room) => withOwner(room, node) as HallPoolRoom),
  );
}

async function nextNode(
  runtime: HallPoolRuntime,
  nodes: readonly Readonly<GameServerNode>[],
  params: HallPoolCredentials,
  selection: HallPoolSelection,
) {
  const redis = runtime.rpc?.bus?.redis;
  if (redis?.incr) {
    const number = Number(await redis.incr("gogame:game-server-room-allocation-cursor"));
    return nodes[(number - 1) % nodes.length];
  }
  if (runtime.env === "prod" && nodes.length > 1)
    throw Object.assign(new Error("多 game-server 房间分配需要 Redis INCR"), { code: 503 });
  runtime.roomAllocationCursor = (Number(runtime.roomAllocationCursor) || 0) + 1;
  return selectGameServer(
    { game_servers: nodes },
    `${selection.gameRoomConfigId}:${selection.roomType}:${params.userId}:${runtime.roomAllocationCursor}`,
  );
}

async function allocate(
  runtime: HallPoolRuntime,
  nodes: readonly Readonly<GameServerNode>[],
  params: HallPoolCredentials,
  selection: HallPoolSelection,
) {
  // New nodes can return candidates with the carry check, avoiding a
  // second connection and authentication on each node. Older nodes return
  // null when no carry exists and still receive the original list request.
  const roomLists = new Map<string, HallPoolRoom[]>();
  if (nodes.length > 1 || runtime.config?.game_server_directory) {
    const carries = await Promise.all(nodes.map(async (node) => {
      const result = await requestNode(node, params, "carry-room", {
        includeCandidates: true,
        gameRoomConfigId: selection.gameRoomConfigId,
        roomType: selection.roomType,
      });
      if (!Array.isArray(result)) return result;
      roomLists.set(node.id, result);
      return null;
    }));
    const carried = carries.find((row) => row && !row.carryUnresolved);
    if (carried) {
      if (!samePool(carried, selection))
        throw Object.assign(new Error("当前仍有其他棋牌桌带入，请先离座"), { code: 503 });
      const owner = nodes.find((node) => node.id === carried.gameServerId);
      if (!owner) throw Object.assign(new Error("原牌桌所属实例不可用"), { code: 503 });
      return withOwner(carried, owner);
    }
    if (carries.some((row) => row?.carryUnresolved))
      throw Object.assign(new Error("原牌桌状态不可用，尚有未释放带入"), { code: 503 });
  }

  const rooms = await allRooms(nodes, params, roomLists);
  const candidates = rooms.filter((room) => samePool(room, selection));
  if (selection.reconnectRoomId) {
    const original = candidates.find(
      (room) => Number(room.roomId) === Number(selection.reconnectRoomId),
    );
    if (!original) throw Object.assign(new Error("原牌桌已不存在，请重新选择房间"), { code: 409 });
    return original;
  }
  const available = candidates.filter(hasSeat);
  const accepting = nodes.filter((node) => !node.draining);
  if (!accepting.length) throw Object.assign(new Error("当前没有接收新桌的游戏服"), { code: 503 });
  // Humans are not capped: reuse any seat-available room (prefer fuller tables).
  // Bot fill/vacate is enforced inside game-server, not at allocate time.
  const acceptingRooms = available.filter((room) =>
    accepting.some((node) => node.id === room.gameServerId),
  );
  const preferred = acceptingRooms.sort(
    (a, b) =>
      occupancy(b) - occupancy(a) ||
      Number(a.totalPeople) - Number(b.totalPeople) ||
      String(a.gameServerId).localeCompare(String(b.gameServerId)) ||
      Number(a.roomId) - Number(b.roomId),
  )[0];
  const pinned = selection.gameServerId
    ? nodes.find((node) => node.id === selection.gameServerId)
    : null;
  // Local game ticks create spare rooms on their own instance. Before consuming
  // those spares, seed another instance when one is still unused and an actual
  // table is >=80% occupied, otherwise expansion would remain on the first node.
  const unused = accepting.filter(
    (node) => !candidates.some((room) => room.gameServerId === node.id),
  );
  const spread = unused.length && candidates.some((room) => occupancy(room) >= 0.8) ? unused : null;
  const owner =
    pinned ||
    (spread
      ? await nextNode(runtime, spread, params, selection)
      : preferred
        ? nodes.find((node) => node.id === preferred.gameServerId)
        : await nextNode(runtime, accepting, params, selection));
  if (!owner) throw Object.assign(new Error("房间所属游戏服不存在"), { code: 503 });
  const allocated = await requestNode(owner, params, "allocate", {
    ...selection,
    // No zero-human spare: omit roomIndex so game-server creates an independent table.
    roomIndex: preferred?.gameServerId === owner.id ? preferred.roomIndex : selection.roomIndex,
  });
  return withOwner(allocated, owner);
}

export function requestRoomPool<
  A extends HallPoolAction,
  S extends HallPoolSelection = HallPoolSelection,
>(
  runtime: HallPoolRuntime,
  params: HallPoolCredentials,
  action: A,
  selection?: S,
  directory?: readonly Readonly<GameServerNode>[],
): Promise<HallPoolResults[A]>;
export async function requestRoomPool(
  runtime: HallPoolRuntime,
  params: HallPoolCredentials,
  action: HallPoolAction,
  selection: HallPoolSelection = {},
  directory?: readonly Readonly<GameServerNode>[],
): Promise<unknown> {
  const nodes = directory ?? await discoverGameServers(runtime as GameRuntime);
  if (!nodes.length) throw Object.assign(new Error("没有可用的游戏服实例"), { code: 503 });
  if (nodes.length === 1 && !runtime.config?.game_server_directory) {
    const node =
      action === "hundred-list" && runtime.config!.hundred_server
        ? { ...nodes[0], address: runtime.config!.hundred_server }
        : nodes[0];
    return requestNode(node, params, action, selection);
  }
  if (action === "hundred-owner") return requestNode(nodes[0], params, action);
  if (action === "list") return allRooms(nodes, params);
  // Resolve the agent from authenticated game-server identity; request fields
  // cannot select another agent's owner, even for smart tasks/history queries.
  if (
    action === "hundred-list" ||
    action === "smart-bet" ||
    isHundredRoomType(selection.roomType ?? selection.request?.roomType)
  ) {
    const owner = await requestNode(nodes[0], params, "hundred-owner");
    if (!owner?.id || !owner.address)
      throw Object.assign(new Error("百人代理实例响应无效"), { code: 503 });
    return withOwner(await requestNode(owner, params, action, selection), owner);
  }
  if (action === "allocate") return allocate(runtime, nodes, params, selection);

  const roomId = Number(selection.roomId ?? selection.gameRoomId ?? selection.request?.roomId);
  if (Number.isSafeInteger(roomId) && roomId > 0) {
    const type = selection.roomType ?? selection.request?.roomType;
    if (type != null && !runtime.config?.game_server_directory) {
      const target = gameServerForRoom(runtime.config!, { roomId, roomType: type });
      return requestNode(target, params, action, selection);
    }
    const rows = await allRooms(nodes, params);
    const ownerRow = rows.find(
      (row) =>
        Number(row.roomId) === roomId &&
        (selection.roomType == null || Number(row.roomType) === Number(selection.roomType)),
    );
    const owner = nodes.find((node) => node.id === ownerRow?.gameServerId);
    if (owner) return requestNode(owner, params, action, selection);
    // The native replay sends only the room ID for op=29. Hundred rooms
    // belong to the agent's fixed owner and never appear in the cash pool.
    if (action === "fair-code" && type == null) {
      const hundred = await requestNode(nodes[0], params, "hundred-owner");
      if (hundred?.id && hundred.address)
        return requestNode(hundred, params, action, selection);
    }
    if (runtime.config?.game_server_directory)
      throw Object.assign(new Error("原牌桌已不存在，不恢复异常游戏状态"), { code: 409 });
    if (selection.roomType != null) {
      const target = gameServerForRoom(runtime.config!, {
        roomId,
        roomType: selection.roomType,
        agentId: selection.agentId,
      });
      return requestNode(target, params, action, selection);
    }
  }
  return requestNode(nodes[0], params, action, selection);
}
