import type { HallPoolRuntime } from "./room-pool-types.ts";
import type { HallFairParams, HallForwardReply, HallForwardError } from "./forward-types.ts";
import { rel } from "./rel.ts";

const version = new URL(import.meta.url).searchParams.get("v") || "0";
const { requestRoomPool } = await rel<typeof import("./room-pool.ts")>(
  import.meta.url,
  "./room-pool.ts",
  version,
);

// Reuse the authenticated internal query transport on the existing listener.
// This must never participate in player login ownership or room lifecycle.
export async function requestFairCode(
  runtime: HallPoolRuntime,
  params: HallFairParams,
): Promise<HallForwardReply> {
  const userId = Number(params.userId);
  const gameRoomId = Number(params.gameRoomId);
  const currentInning = Number(params.currentInning);
  const token = String(params.token || params.userToken || "");
  if (
    ![userId, gameRoomId, currentInning].every(
      (value) => Number.isSafeInteger(value) && value > 0,
    ) ||
    !token
  ) {
    return Promise.resolve({
      msgCode: 400,
      errMsg: "公正码请求缺少有效的用户、房间、局号或登录凭证",
      data: null,
    });
  }
  try {
    // Read-only internal query: never send player login 1105 or reserve a
    // primary/secondary session for the temporary query connection.
    const data = await requestRoomPool(runtime, { userId, token }, "fair-code", {
      gameRoomId,
      currentInning,
      ...(params.roomType != null ? { roomType: Number(params.roomType) } : {}),
    });
    return { msgCode: 200, errMsg: null, data };
  } catch (error) {
    const code = [400, 401, 403, 404].includes((error as HallForwardError).code as number)
      ? (error as HallForwardError).code
      : 503;
    return { msgCode: code, errMsg: (error as HallForwardError).message, data: null };
  }
}
