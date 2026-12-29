import type {
  ReplayCaptureTable,
  ReplayCaptureHand,
  ReplayCaptureResult,
  ReplayCaptureSeat,
  ReplayAccount,
  ReplayQueryRequest,
  ReplayReadRuntime,
  ReplayReadState,
  ReplayQueryResult,
  ReplaySourceRecord,
  AuthorizedReplayRecord,
  StoredReplayHand,
  ReplayList,
  ReplayDetail,
  ReplayFormatTable,
  HistoryGateway,
} from "./types";
import { formatHoldemReplayList, formatHoldemReplayDetail } from "./holdem-replay-format";
import { queryHistory } from "./history-query";
import { roundEndTime } from "./round-time";
import { publicRoundFields } from "./public-round";

const fail = (status: number, message: string) =>
  Object.assign(new Error(message), { status, code: status });
const validId = (value: unknown): boolean =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0;

// Capture each real participant's own view. Never persist an opponent's hidden
// holes in that participant's record, including cards embedded in action events.
export function captureHoldemReplay(
  table: ReplayCaptureTable,
  hand: ReplayCaptureHand | null | undefined,
  results: readonly ReplayCaptureResult[],
  viewerId: unknown,
): StoredReplayHand | null {
  if (!hand || !Array.isArray(hand.board)) return null;
  const firstGameList = (hand.participants || hand.statsPlayers || table.members!)
    .filter((m): m is ReplayCaptureSeat & { hole: number[] } => Boolean(m.hole?.length))
    .map((m) => {
      const result = results.find((r) => Number(r.uid) === Number(m.uid)) || {},
        own = Number(m.uid) === Number(viewerId);
      const holes = own
        ? m.hole.slice(0, 2)
        : result.showCards?.length
          ? result.showCards.slice(0, 2)
          : [-1, -1];
      return {
        uid: m.uid,
        userName: m.name,
        userIcon: String(m.icon ?? ""),
        pos: m.pos,
        posName: m.posName,
        openingPoint: m.openingPoint || 0,
        score: result.score || 0,
        isWin: Boolean(result.isWin),
        insuranceBet: Number(result.insuranceBet) || 0,
        insuranceProfit: Number(result.insuranceProfit) || 0,
        winInsurance: Number(result.insuranceProfit) || 0,
        totalInsuranceAmount: Number(result.insuranceBet) || 0,
        winInsuranceScore: Number(result.insuranceProfit) || 0,
        cardTypeId: result.cardTypeId || 0,
        cardTypeInfo: result.cardTypeInfo,
        showCards: holes,
        handPais: holes,
        cards: [...holes, ...hand.board!],
        commonPoker: hand.board!.slice(),
        operateList: (hand.replayActions || [])
          .filter((a) => a.uid === m.uid)
          .map(({ cards, ...action }) => ({ ...action })),
      };
    });
  return {
    innerEndTime: roundEndTime(table, table.currentInning),
    gameRoomId: table.roomId,
    currentInningNum: table.currentInning,
    smallBlind: table.smallBlind,
    bigBlind: table.bigBlind,
    initialBet: hand.initialBet ?? table.initialBet ?? table.bigBlind,
    playMode: hand.playMode ?? 0,
    pot: hand.pot,
    forceShowCard: false,
    firstGameList,
    secondGameList: [],
    roundEvents: (hand.replayEvents || []).map(({ cards, board, ...event }) => ({
      ...event,
      ...(Array.isArray(board)
        ? { board: board.slice(0, 5) }
        : Array.isArray(cards)
          ? { board: cards.slice(2, 7) }
          : {}),
    })),
  };
}

export function queryHoldemReplay(
  runtime: ReplayReadRuntime,
  account: ReplayAccount,
  request?: ReplayQueryRequest,
  detail?: false,
): Promise<ReplayList>;
export function queryHoldemReplay(
  runtime: ReplayReadRuntime,
  account: ReplayAccount,
  request: ReplayQueryRequest,
  detail: true,
): Promise<ReplayDetail | null>;
export function queryHoldemReplay(
  runtime: ReplayReadRuntime,
  account: ReplayAccount,
  request: ReplayQueryRequest,
  detail: boolean,
): Promise<ReplayQueryResult>;
export async function queryHoldemReplay(
  runtime: ReplayReadRuntime,
  account: ReplayAccount,
  request: ReplayQueryRequest = {},
  detail = false,
): Promise<ReplayQueryResult> {
  const roomId = Number(request.roomId ?? request.gameRoomId),
    inning = Number(request.inningNum || 0);
  if (
    !validId(account.userId) ||
    !validId(account.agentId) ||
    !validId(roomId) ||
    (detail && !validId(inning))
  )
    throw fail(400, "无效回顾身份、房号或局号");
  const gateway = (runtime.gateway || runtime.rpc?.gateway) as HistoryGateway | undefined;
  if (typeof gateway?.getUserCenter !== "function") throw fail(503, "正式回顾存储接口未配置");
  const endTime = Math.ceil(Date.now() / 30000) * 30000;
  const from = request.beginNum == null ? -1 : Number(request.beginNum),
    to = request.endNum == null ? -1 : Number(request.endNum);
  if (
    !detail &&
    ([from, to].some((n) => !Number.isFinite(n) || !Number.isSafeInteger(n) || n < -1) ||
      (from >= 0 && to >= 0 && from > to))
  )
    throw fail(400, "回顾范围无效");
  const excellent = Boolean(request.excellentGame),
    excellentAll = !detail && excellent && from === 0 && to === 0;
  const roomType = Number(request.roomType) || (detail ? 0 : 19);
  if (![0, 19, 101].includes(roomType)) throw fail(400, "无效德州回放类型");
  const query = {
    kind: "replay" as const,
    userId: Number(account.userId),
    agentId: Number(account.agentId),
    currency: account.currency || "CNY",
    roomType,
    roomId,
    roomInstanceId: String(request.roomInstanceId || ""),
    page: 1,
    size: 100,
    startTime: Math.max(1, Number(request.roomCreatedAt) || endTime - 30 * 86400000),
    endTime,
    sortDesc: true,
    ...(detail ? { inning } : excellent ? { allInnings: true } : {}),
  };
  const key =
      "holdem-replay:v3:" +
      JSON.stringify({
        ...query,
        endTime: 0,
        ...(!detail ? { beginNum: from, endNum: to, excellentGame: excellent } : {}),
      }),
    state: ReplayReadState = (runtime.holdemReplayReads ||= {
      pending: new Map<string, Promise<ReplayQueryResult>>(),
    });
  if (state.pending.has(key)) return state.pending.get(key)!;
  if (state.pending.size >= 256) throw fail(503, "回顾查询繁忙，请稍后重试");
  const task = (async () => {
    const options = request.roomCreatedAt
      ? { rollingEnd: true }
      : { relativeWindowMs: 30 * 86400000 };
    let source = await queryHistory(runtime, query, options);
    if (!Array.isArray(source?.records)) throw fail(503, "正式回顾数据无效");
    const authorized = (rows: readonly unknown[]): AuthorizedReplayRecord[] =>
      rows
        .filter((value): value is AuthorizedReplayRecord => {
          const r = value as ReplaySourceRecord;
          // Keep the existing identity checks; replay contents still follow the
          // provider's settlement schema, not a new deep JSON validator.
          return Boolean(
            Number(r.userId) === query.userId &&
            Number(r.agentId) === query.agentId &&
            r.currency === query.currency &&
            Number(r.roomId) === roomId &&
            (!query.roomInstanceId || r.roomInstanceId === query.roomInstanceId) &&
            (roomType ? Number(r.roomType) === roomType : [19, 101].includes(Number(r.roomType))) &&
            r.detail?.replay &&
            Number(r.detail.replay.gameRoomId) === roomId &&
            Number(r.detail.replay.currentInningNum) === Number(r.inning) &&
            (!detail || Number(r.inning) === inning),
          );
        })
        .sort((a, b) => Number(a.inning) - Number(b.inning));
    let records = authorized(source.records);
    const totalInning = records.at(-1)?.inning || 0;
    if (
      !detail &&
      !excellentAll &&
      !excellent &&
      (from >= 0 || to >= 0) &&
      (!records.length ||
        (from >= 0 && from + 1 < Number(records[0].inning)) ||
        (to >= 0 && to + 1 < Number(records[0].inning)))
    ) {
      source = await queryHistory(
        runtime,
        {
          ...query,
          inningFrom: from >= 0 ? from + 1 : 0,
          inningTo: to >= 0 ? to + 1 : 0,
          size: 20,
          sortDesc: false,
        },
        options,
      );
      if (!Array.isArray(source?.records)) throw fail(503, "正式回顾数据无效");
      records = authorized(source.records);
    }
    const latest = records.at(-1),
      replay = latest?.detail.replay,
      table: ReplayFormatTable = {
        roomId,
        smallBlind: replay?.smallBlind ?? latest?.room?.smallBlind ?? 0,
        bigBlind: replay?.bigBlind ?? latest?.room?.bigBlind ?? 0,
        initialBet: replay?.initialBet ?? latest?.room?.initialBet ?? 0,
        playMode: latest?.playMode || 0,
        history: records.map((r) => ({ ...r.detail.replay, ...publicRoundFields(r) })),
        ...(!excellent
          ? { historyTotalInning: Math.max(Number(totalInning), Number(latest?.inning) || 0) }
          : {}),
      };
    if (detail) return formatHoldemReplayDetail(table, inning);
    return formatHoldemReplayList(table, { ...request, roomId, beginNum: from, endNum: to });
  })();
  state.pending.set(key, task);
  try {
    return await task;
  } finally {
    state.pending.delete(key);
  }
}
