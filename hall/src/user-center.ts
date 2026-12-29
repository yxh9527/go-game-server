import type {
  HallCenterParams,
  HallCenterFilter,
  HallCenterRuntime,
  HallCenterGateway,
  HallCenterError,
  TournamentHistoryResponse,
  HallCenterHistoryResponse,
  HallCenterProfileResponse,
  HallPoolRuntime,
} from "./types";
import type { HistoryKind, UserCenterSource } from "../../shared/types";
import { requestRoomPool } from "./room-pool";
import { projectUserCenter } from "../../shared/user-center";
import { userInfoOf } from "../../game-server/src/core/room/member";
import { queryHistory } from "../../shared/history-query";

const failure = (code: number, message: string) => Object.assign(new Error(message), { code });
const DAY = 86400000,
  OFFSET = 8 * 3600000;
const chinaMidnight = (time: number) => Math.floor((time + OFFSET) / DAY) * DAY - OFFSET;
function integer(value: unknown, fallback: number, min: number, max: number): number {
  const n = value == null || value === "" ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw failure(400, "Invalid user-center pagination or filter");
  return n;
}
function timestamp(value: unknown): number | null {
  if (value == null || value === "") return null;
  if (/^\d+$/.test(String(value))) {
    const n = Number(value);
    if (Number.isSafeInteger(n) && n > 0) return n < 100000000000 ? n * 1000 : n;
  }
  const parts = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(String(value));
  if (!parts) throw failure(400, "Invalid user-center date");
  const [y, m, d, h, minute, s] = parts.slice(1).map(Number),
    utc = Date.UTC(y, m - 1, d, h, minute, s);
  const date = new Date(utc);
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d ||
    h > 23 ||
    minute > 59 ||
    s > 59
  )
    throw failure(400, "Invalid user-center date");
  return utc - OFFSET;
}
export function userCenterQuery(
  op: number,
  params: HallCenterParams,
  now = Date.now(),
): HallCenterFilter {
  const page = integer(params.pageNum, 1, 1, 1000),
    size = integer(params.pageSize, [39, 40].includes(op) ? 15 : 10, 1, 100);
  if ((page - 1) * size >= 10000) throw failure(400, "User-center page exceeds query limit");
  const today = chinaMidnight(now);
  let startTime = timestamp(params.startTime),
    endTime = timestamp(params.endTime);
  const relativeStart = startTime == null;
  if (startTime == null) {
    const days = integer(params.startDateDiff, [28, 31, 52].includes(op) ? 29 : 0, 0, 30);
    startTime = today - days * DAY;
  }
  if (endTime == null) {
    const days = integer(params.endDateDiff, 0, 0, 30);
    endTime = days ? today - (days - 1) * DAY - 1 : now;
  }
  // The funds and tickets tabs send midnight 30 dates ago through the
  // current second. Match the rolling window used by relative queries.
  const thirtyDayPreset =
    (op === 39 || op === 40) && startTime === chinaMidnight(endTime) - 30 * DAY;
  if ((relativeStart || thirtyDayPreset) && endTime - startTime > 30 * DAY)
    startTime = endTime - 30 * DAY;
  if (startTime > endTime || endTime - startTime > 30 * DAY)
    throw failure(400, "Invalid user-center date range");
  const roomInstanceId = String(params.roomInstanceId || "").toLowerCase();
  if (
    roomInstanceId &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(roomInstanceId)
  )
    throw failure(400, "Invalid room instance id");
  const kinds: Partial<Record<number, HistoryKind>> = {
    39: "funds",
    40: "tickets",
    28: "hands",
    52: "round",
    31: "match",
    30: "matches",
  };
  const kind = kinds[op] || "battles";
  return {
    kind,
    page,
    size,
    startTime,
    endTime,
    roomId: integer(params.gameRoomId ?? params.id, 0, 0, Number.MAX_SAFE_INTEGER),
    roomInstanceId,
    inning: integer(params.currInning ?? params.inningNum, 0, 0, Number.MAX_SAFE_INTEGER),
    sortDesc: !String(params.sortRule || "DESC")
      .toUpperCase()
      .endsWith("ASC"),
    roomType: integer(params.roomType, 0, 0, 10000),
    privateRoom: params.privateRoom === true || params.privateRoom === "true",
  };
}

export async function userCenterResponse(
  runtime: HallCenterRuntime,
  op: number,
  params: HallCenterParams,
): Promise<HallCenterHistoryResponse> {
  try {
    const gateway = (runtime.gateway || runtime.rpc?.gateway) as HallCenterGateway | undefined,
      userId = integer(params.userId ?? params.uid, 0, 1, 4294967295);
    const token = params.token || params.userToken;
    if (!gateway?.authenticate || !token) throw failure(401, "Missing login credentials");
    const auth = await gateway.authenticate(token, userId);
    if (!auth?.success || Number(auth.userId) !== userId)
      throw failure(401, "Invalid login credentials");
    if (params.uid != null && Number(params.uid) !== userId)
      throw failure(403, "Cannot view another player");
    const profile = await gateway.getLoginData(userId);
    if (
      !profile ||
      !Number.isSafeInteger(Number(profile.agentId)) ||
      Number(profile.agentId) < 0 ||
      (profile.userId != null && Number(profile.userId) !== userId)
    )
      throw failure(403, "Invalid user-center account");
    const query = {
      ...userCenterQuery(op, params),
      userId,
      agentId: Number(profile.agentId),
      currency: profile.currency?.symbol || "CNY",
    };
    let source: unknown;
    if (runtime.env === "dev" && ["matches", "match"].includes(query.kind)) {
      const configured = String(runtime.config!.match_server || "127.0.0.1:11040"),
        base = configured.includes("://") ? configured : "http://" + configured;
      const response = await fetch(new URL("/internal/v1/tournament", base), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "history", userId, token, query }),
        signal: AbortSignal.timeout(5000),
      });
      const body = (await response.json()) as TournamentHistoryResponse;
      if (!response.ok || body.code !== 0)
        throw failure(body.code || 503, body.msg || "Tournament history unavailable");
      source = body.data;
    } else
      source =
        runtime.env === "dev"
          ? await requestRoomPool(
              runtime as HallPoolRuntime,
              { userId, token },
              "user-center",
              query,
            )
          : await queryHistory(runtime, query, {
              rollingEnd:
                (params.endTime == null || params.endTime === "") &&
                Number(params.endDateDiff || 0) === 0,
            });
    if (!source || typeof source !== "object") throw failure(503, "User-center source unavailable");
    // The transport validates the envelope. Scoped record fields still follow
    // the existing provider contract consumed by the shared projection.
    const data = projectUserCenter(source as UserCenterSource, query);
    if (data === null) throw failure(404, "User-center record not found");
    return { msgCode: 200, errMsg: null, data };
  } catch (caught: unknown) {
    const error = caught as HallCenterError;
    runtime.log?.error?.("user center query failed", error.message);
    const code =
      error.status ||
      (typeof error.code === "number" &&
      Number.isInteger(error.code) &&
      error.code >= 400 &&
      error.code <= 599
        ? error.code
        : 503);
    return { msgCode: code, errMsg: error.message, data: null };
  }
}

export async function userCenterProfileResponse(
  runtime: HallCenterRuntime,
  params: HallCenterParams,
): Promise<HallCenterProfileResponse> {
  try {
    const userId = integer(params.userId ?? params.uid, 0, 1, 4294967295),
      token = params.token || params.userToken;
    const gateway = (runtime.gateway || runtime.rpc?.gateway) as HallCenterGateway | undefined;
    if (!gateway?.authenticate || !token) throw failure(401, "Missing login credentials");
    const auth = await gateway.authenticate(token, userId);
    if (!auth?.success || Number(auth.userId) !== userId)
      throw failure(401, "Invalid login credentials");
    if (params.uid != null && Number(params.uid) !== userId)
      throw failure(403, "Cannot view another player");
    const profile = await gateway.getLoginData(userId);
    if (!profile || (profile.userId != null && Number(profile.userId) !== userId))
      throw failure(403, "Invalid user-center account");
    const info = userInfoOf({
      uid: userId,
      name: profile.userName ?? profile.name,
      icon: profile.imageUrl ?? profile.userIcon ?? profile.avatar ?? profile.icon,
    });
    return {
      msgCode: 200,
      errMsg: null,
      data: {
        playerId: userId,
        name: info.name,
        imageUrl: info.icon,
        clubId: Number(profile.clubId ?? profile.agentId) || 0,
      },
    };
  } catch (caught: unknown) {
    const error = caught as HallCenterError;
    return { msgCode: error.code || 503, errMsg: error.message, data: null };
  }
}
