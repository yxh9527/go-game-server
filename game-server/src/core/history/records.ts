import type {
  NativeHistoryContext,
  NativeHistoryRequest,
  NativeHistoryRecord,
  NativeHistoryRecords,
} from "../../../../shared/types";
import { queryHistory } from "../../../../shared/history-query";

export interface HistoryReadOptions {
  wholeRoom?: boolean;
  ignoreRange?: boolean;
  firstInRange?: number;
}

export async function gameHistoryRecords(
  ctx: NativeHistoryContext,
  body: NativeHistoryRequest = {},
  policy: HistoryReadOptions = {},
): Promise<NativeHistoryRecords> {
  const { table, session, runtime } = ctx;
  if (!session || Number(session.agentId) !== Number(table.agentId))
    throw Object.assign(new Error("回顾账户与房间不匹配"), { status: 403 });
  const room = Number(body.roomId ?? body.gameRoomId ?? table.roomId);
  if (room !== Number(table.roomId))
    throw Object.assign(new Error("不能查看其他房间回顾"), { status: 403 });
  for (const key of ["inningNum", "beginNum", "endNum"] as const)
    if (
      body[key] != null &&
      (!Number.isSafeInteger(Number(body[key])) ||
        Number(body[key]) < (key === "inningNum" ? 1 : -1))
    )
      throw Object.assign(new Error("无效回顾范围"), { status: 400 });
  if (
    Number(body.beginNum) >= 0 &&
    Number(body.endNum) >= 0 &&
    Number(body.beginNum) > Number(body.endNum)
  )
    throw Object.assign(new Error("回顾范围倒置"), { status: 400 });
  const endTime = Date.now(),
    startTime = Math.max(1, Number(table.createdAt) || endTime - 30 * 86400000);
  const query = {
    userId: Number(session.userId),
    agentId: Number(session.agentId),
    currency: session.currency || "CNY",
    kind: policy.wholeRoom ? ("room" as const) : ("hands" as const),
    roomType: Number(table.roomType),
    roomId: room,
    roomInstanceId: table.userCenterRoomInstanceId || "",
    page: 1,
    size: 100,
    startTime,
    endTime,
    sortDesc: true,
  };
  const options = table.createdAt ? { rollingEnd: true } : { relativeWindowMs: 30 * 86400000 };
  let result = await queryHistory(runtime!, query, options);
  if (!Array.isArray(result?.records))
    throw Object.assign(new Error("正式回顾数据无效"), { status: 503 });
  // The history transport validates only its container. Identity filtering and
  // the original settlement schema govern the returned record view here.
  const authorized = (rows: readonly unknown[]): NativeHistoryRecords =>
    (rows as NativeHistoryRecord[])
      .filter(
        (r) =>
          Number(r.userId) === Number(session.userId) &&
          Number(r.agentId) === Number(session.agentId) &&
          r.currency === (session.currency || "CNY") &&
          Number(r.roomId) === room &&
          (!table.userCenterRoomInstanceId || r.roomInstanceId === table.userCenterRoomInstanceId) &&
          Number(r.roomType) === Number(table.roomType),
      )
      .sort((a, b) => a.inning - b.inning);
  const latest = authorized(result.records),
    totalInning = latest.at(-1)?.inning || 0;
  let records = latest;
  const requested =
    body.inningNum != null
      ? Number(body.inningNum)
      : Number(body.beginNum) >= 0
        ? Number(body.beginNum) + 1
        : 0;
  const needsExact =
    body.inningNum != null && !latest.some((row) => Number(row.inning) === requested);
  const rangeSpecified = Number(body.beginNum) >= 0 || Number(body.endNum) >= 0;
  const needsRange =
    body.inningNum == null &&
    rangeSpecified &&
    (!latest.length ||
      (requested > 0 && requested < latest[0].inning) ||
      (Number(body.endNum) >= 0 && Number(body.endNum) + 1 < latest[0].inning));
  if (!policy.ignoreRange && (needsExact || needsRange)) {
    result = await queryHistory(
      runtime!,
      {
        ...query,
        ...(body.inningNum != null
          ? { inning: requested }
          : {
              inningFrom: requested,
              ...(Number(body.endNum) >= 0 ? { inningTo: Number(body.endNum) + 1 } : {}),
              ...(policy.firstInRange ? { sortDesc: false, size: policy.firstInRange } : {}),
            }),
      },
      options,
    );
    if (!Array.isArray(result?.records))
      throw Object.assign(new Error("正式回顾数据无效"), { status: 503 });
    records = authorized(result.records);
  }
  records.totalInning = Math.max(totalInning, records.at(-1)?.inning || 0);
  return records;
}
