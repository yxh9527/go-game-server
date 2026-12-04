import type {
  HallHttpRuntime,
  HallHttpParams,
  HallDevelopmentRecordData,
} from "../../hall/src/http-types.ts";
export async function getDevHoldemRecordDetail(
  runtime: Pick<HallHttpRuntime, "config">,
  gameRoomId: number,
  inningNum: number,
  params: HallHttpParams = {},
): Promise<HallDevelopmentRecordData | null> {
  if (!gameRoomId || !inningNum) return null;
  // Older single-listener configurations supplied the HTTP target as game_server.
  const configured =
    runtime.config.game_http_server || runtime.config.game_server || "127.0.0.1:11041";
  const base = /^https?:\/\//i.test(configured) ? configured : `http://${configured}`;
  const endpoint = new URL("/internal/dev/holdem-record-detail", base);
  endpoint.searchParams.set("roomId", String(gameRoomId));
  endpoint.searchParams.set("inningNum", String(inningNum));
  if (params.userId) endpoint.searchParams.set("userId", String(params.userId));
  if (params.token || params.userToken)
    endpoint.searchParams.set("token", String(params.token || params.userToken));
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(3000) });
  if (!response.ok) return null;
  const body = (await response.json()) as {
    code?: unknown;
    data?: { exploitsInfoMsgs?: unknown };
  } | null;
  return body?.code === 0 &&
    Array.isArray(body.data?.exploitsInfoMsgs) &&
    body.data.exploitsInfoMsgs.length
    ? (body.data as HallDevelopmentRecordData)
    : null;
}
