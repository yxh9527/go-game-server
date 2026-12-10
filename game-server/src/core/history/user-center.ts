import type { GameRuntime } from "../../../../shared/types";
import type {
  ReportSession,
  ReportMember,
  ReportPlayer,
  ReportResult,
  ReportExtra,
  UserCenterReport,
  ReportTable,
  ReportRuntime,
  ReportGateway,
  ReportQuery,
  UserCenterReportState,
} from "./user-center-report-types";
import { projectUserCenter } from "../../../../shared/user-center";
import { boundRoomGame } from "../../game-release";

const carryKey = Symbol.for("gogame.cash.carry.member"),
  TTL = 31 * 86400000;
const tournamentReportsKey = Symbol.for("gogame.tournament.completedReports");
const isScore = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value);
const messageOf = (error: unknown): unknown => (error as { message?: unknown }).message;

export function installUserCenter(host: GameRuntime) {
  // The host owns the resident registry, maps and money delivery queue.
  const runtime = host as unknown as ReportRuntime;
  const state: UserCenterReportState = (runtime.userCenterState ||= {
    records: new Map<string, UserCenterReport>(),
    outgoing: new Map<string, UserCenterReport>(),
    writeTask: null,
  });
  // Older resident versions may have initialized only the local records map.
  state.records ||= new Map<string, UserCenterReport>();
  state.outgoing ||= new Map<string, UserCenterReport>();
  const isTournamentRecord = (r: UserCenterReport) => r.replayOnly || Number(r.roomType) === 101;
  // Drop unsent legacy per-hand tournament output; never touch cash records.
  for (const map of [state.records, state.outgoing])
    for (const [id, r] of map) if (isTournamentRecord(r)) map.delete(id);
  function prune() {
    const now = Date.now();
    for (const [id, r] of state.records) if (now - r.endedAt > TTL) state.records.delete(id);
    while (state.records.size > 50000) state.records.delete(state.records.keys().next().value!);
  }
  function sessionFor(
    table: ReportTable,
    uid: number,
    member: ReportMember | undefined,
  ): ReportSession | undefined {
    return (
      member?.departureSession ||
      member?.[carryKey]?.session ||
      table.playerSessions?.get(uid) ||
      [...runtime.registry.sessions.values()].find(
        (s) => Number(s.userId) === uid && Number(s.agentId) === Number(table.agentId),
      )
    );
  }
  async function flush() {
    if (runtime.env !== "prod" || !state.outgoing.size || state.writeTask) return state.writeTask;
    const gateway = (runtime.gateway || runtime.rpc?.gateway) as ReportGateway | undefined;
    delete state.retryAt;
    delete state.failures;
    const batch: UserCenterReport[] = [];
    let bytes = 0;
    for (const r of state.outgoing.values()) {
      const length = Buffer.byteLength(JSON.stringify(r));
      if (batch.length && (batch.length >= 100 || bytes + length > 8 * 1024 * 1024)) break;
      batch.push(r);
      bytes += length;
    }
    const task = Promise.resolve()
      .then(() => {
        if (!gateway?.writeUserCenter) throw new Error("战绩写入入口未配置");
        return gateway.writeUserCenter(batch);
      })
      .then((receipt) => {
        if (receipt?.durable !== true || receipt.stored !== batch.length)
          throw new Error("战绩持久化回执未确认");
      })
      .catch((error: unknown) => {
        runtime.log.error("user-center ES write failed; no retry", {
          message: messageOf(error),
          recordIds: batch.map((r) => r.id),
        });
      })
      .finally(() => {
        for (const r of batch) if (state.outgoing.get(r.id) === r) state.outgoing.delete(r.id);
      });
    state.writeTask = task;
    task.finally(() => {
      if (state.writeTask === task) state.writeTask = null;
    });
    return task;
  }
  function remember(records: readonly UserCenterReport[]): void {
    const save = () => {
      prune();
      for (const r of records) {
        if (isTournamentRecord(r)) continue;
        if (!state.records.has(r.id) && !state.outgoing.has(r.id)) {
          state.records.set(r.id, r);
          if (runtime.env === "prod") state.outgoing.set(r.id, r);
        }
      }
      void flush();
    };
    if (runtime.wallet?.deliver) runtime.wallet.deliver(save);
    else save();
  }
  function record(table: ReportTable, results: readonly ReportResult[], extra: ReportExtra = {}) {
    if (table.mtt || Number(table.roomType) === 101) return;
    const hand = table.hand,
      participants =
        hand?.statsPlayers || hand?.participants || hand?.players || table.members || [];
    const ownMember = (uid: number) => {
      const p = participants.find((p) => Number(p.uid) === uid);
      return { p, member: p?.member || p || table.members?.find((m) => Number(m.uid) === uid) };
    };
    const records: UserCenterReport[] = [];
    const game = boundRoomGame(table);
    const seat = game?.kind === "normal" ? game : undefined;
    const memberFor = (id: number) => ownMember(id).member;
    for (const result of results) {
      const uid = Number(result.uid),
        { p, member } = ownMember(uid);
      if (
        !Number.isSafeInteger(uid) ||
        uid <= 0 ||
        uid >= 90000000 ||
        member?.bot ||
        !isScore(result.score)
      )
        continue;
      const session = sessionFor(table, uid, member),
        effectiveBet = Number(result.xiaZhuData ?? result.bet ?? member?.totalBet ?? 0);
      if (!isScore(effectiveBet) || effectiveBet < 0) continue;
      if (table.kind === "hundred" && effectiveBet === 0 && result.score === 0 && !result.banker)
        continue;
      const players: ReportPlayer[] = results
        .filter((r) => Number(r.uid) > 0)
        .map((r) => {
          const owner = ownMember(Number(r.uid));
          const { walletAmount, wallet, balance, ...publicResult } = structuredClone(r);
          return {
            ...publicResult,
            userName: r.userName || r.name || owner.member?.name || String(r.uid),
            userIcon: String(r.userIcon || r.icon || owner.member?.icon || ""),
            ...(Number(r.uid) === uid && Array.isArray(owner.p?.hole || owner.member?.hole)
              ? { handPais: (owner.p?.hole || owner.member!.hole)!.slice() }
              : {}),
            operateList: structuredClone(r.operateList || []),
            userInfo: {
              uid: Number(r.uid),
              name: r.userName || r.name || owner.member?.name || String(r.uid),
              icon: String(r.userIcon || r.icon || owner.member?.icon || ""),
            },
          };
        });
      const endedAt =
          table.kind === "slots" && isScore(extra.endedAt) && extra.endedAt > 0
            ? extra.endedAt
            : Date.now(),
        inning = Number(extra.inning ?? table.currentInning ?? table.inning) || 1;
      const recordRoomId =
        table.kind === "slots" && isScore(extra.originRoomId) && extra.originRoomId > 0
          ? extra.originRoomId
          : table.roomId;
      const detail: NonNullable<UserCenterReport["detail"]> = {
        ...((extra.publicResult || {}) as Record<string, unknown>),
        ...(extra.details?.[uid] || {}),
        gameRoomId: recordRoomId,
        currInning: inning,
        ...seat?.captureReport?.({ table, players, results, uid, memberFor }),
        firstGameList: players,
        innerPlayerList: players.map((r) => ({ uid: r.uid, name: r.userName, icon: r.userIcon })),
        gameEndData: JSON.stringify({ playerList: players, resultList: players }),
        currentInningJoin: true,
        reportMsg: { currentInningJoin: true, innerReport: false, reportFree: 0, playerList: [] },
      };
      const native = seat?.nativeHistory?.capture(table, hand, players, uid, extra.publicResult);
      if (native) detail.nativeHistory = native;
      const id =
        table.kind === "slots"
          ? [table.agentId, table.gameId, extra.key, uid].join(":")
          : [
              table.agentId,
              table.gameId,
              table.roomId,
              table.userCenterCreatedAt,
              inning,
              uid,
            ].join(":");
      const r: UserCenterReport = {
        id,
        userId: uid,
        agentId: Number(table.agentId) || 0,
        currency: session?.currency || (table as ReportTable).mtt?.config?.currency || "CNY",
        gameId: table.gameId,
        roomType: Number(table.roomType),
        roomId: Number(recordRoomId),
        inning,
        endedAt,
        playMode: Number(table.playMode) || 0,
        privateRoom: table.cfg?.private_room === true || Number(table.cfg?.private_room) === 1,
        effectiveBet,
        net: result.score,
        name: session?.name || member?.name || String(uid),
        room: {
          ante: Number(table.ante) || 0,
          smallBlind: Number(table.smallBlind) || 0,
          bigBlind: Number(table.bigBlind) || 0,
          initialBet: Number(table.initialBet) || 0,
          createdAt: table.createdAt || table.userCenterCreatedAt,
          seeCardNo: table.roomRules?.seeCardNo,
          maxPeople: table.roomRules?.maxPeople || table.config?.maxPeople,
          maxBet: table.roomRules?.maxBet,
          forceShowCard: table.forceShowCard,
          ...(table.roomFeatures
            ? {
                maxBottomPool: table.roomFeatures.maxPot,
                totalTakeIn: [...table.roomFeatures.players.values()].reduce(
                  (n, p) => n + p.totalPoint,
                  0,
                ),
                roomResults: [...table.roomFeatures.players.values()].map((p) => ({
                  uid: p.uid,
                  score: p.winLostScore,
                  takeIn: p.totalPoint,
                  totalInningNum: p.totalHands,
                  userInfo: p.userInfo,
                })),
              }
            : {}),
        },
        takeIn: table.roomFeatures?.players?.get(uid)?.totalPoint,
        players: players.map((p) => ({ uid: p.uid, score: p.score, userInfo: p.userInfo })),
        detail,
      };
      const task = [...(table.smartTasks?.values() || [])].find(
        (t) => t.userId === uid && t.activeAttempt && t.activeAttempt.inning === inning,
      );
      if (task)
        r.smartTask = { taskId: task.taskId, attemptId: task.activeAttempt!.attemptId, inning };
      const balance =
        result.walletAmount ??
        (session && !result.banker
          ? Number(session.wallet) +
            (table.kind === "normal" && !member?.[carryKey] ? Number(member?.point) || 0 : 0)
          : undefined);
      if (isScore(balance)) r.balance = balance;
      records.push(r);
    }
    runtime.wallet?.stageFinalReports?.(table, records);
    remember(records);
  }
  function attach<T extends ReportTable>(table: T): T {
    if (!Number.isFinite(table.userCenterCreatedAt))
      Object.defineProperty(table, "userCenterCreatedAt", {
        value: table.createdAt || Date.now(),
        configurable: true,
      });
    if (table.mtt || Number(table.roomType) === 101) {
      delete table[tournamentReportsKey];
      Object.defineProperty(table, "userCenterReportsReady", {
        value: () => true,
        configurable: true,
      });
    }
    Object.defineProperty(table, "recordUserCenter", {
      value: (results: readonly ReportResult[], extra?: ReportExtra) => {
        try {
          record(table, results, extra);
        } catch (error: unknown) {
          const barrier = table[tournamentReportsKey];
          if (barrier) barrier.error = true;
          runtime.log.error("user-center record projection failed", messageOf(error));
        }
      },
      configurable: true,
    });
    return table;
  }
  state.originalSetTable ||= runtime.registry.setTable.bind(runtime.registry);
  runtime.registry.setTable = <T extends ReportTable>(...args: [number, T, number?, string?]): T =>
    attach(state.originalSetTable!(...args));
  for (const table of runtime.registry.tables.values()) attach(table);
  return {
    flush,
    query(query: ReportQuery) {
      prune();
      const records = [...state.records.values()].filter(
        (r) => r.userId === Number(query.userId) && r.agentId === Number(query.agentId),
      );
      return { records };
    },
    project: projectUserCenter,
  };
}
