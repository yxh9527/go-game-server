import type { GameRuntime } from "../../../../shared/types";
import { randomUUID } from "node:crypto";
import { roundEndTime } from "../../../../shared/round-time";
import { allocatePublicRound, beginPublicRound, bindPublicRounds, openedRound } from "../../../../shared/public-round";
import type {
  ReportSession,
  ReportMember,
  ReportPlayer,
  ReportResult,
  ReportExtra,
  UserCenterReport,
  RoomHandHistoryReport,
  ReportTable,
  ReportRuntime,
  ReportGateway,
  ReportQuery,
  UserCenterReportState,
} from "./user-center-report-types";
import { projectUserCenter } from "../../../../shared/user-center";
import { boundRoomGame } from "../../game-release";
import { userInfoOf } from "../room/member";

const carryKey = Symbol.for("gogame.cash.carry.member"),
  TTL = 30 * 86400000;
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
    roomOutgoing: new Map<string, RoomHandHistoryReport>(),
    writeTask: null,
  });
  // Older resident versions may have initialized only the local records map.
  state.records ||= new Map<string, UserCenterReport>();
  state.outgoing ||= new Map<string, UserCenterReport>();
  state.roomOutgoing ||= new Map<string, RoomHandHistoryReport>();
  const isTournamentRecord = (r: UserCenterReport) => r.replayOnly || Number(r.roomType) === 101;
  // Drop unsent legacy per-hand tournament output; never touch cash records.
  for (const map of [state.records, state.outgoing])
    for (const [id, r] of map) if (isTournamentRecord(r)) map.delete(id);
  function prune() {
    const now = Date.now();
    for (const [id, r] of state.records) if (now - r.endedAt > TTL) state.records.delete(id);
    while (state.records.size > 50000) state.records.delete(state.records.keys().next().value!);
    while (state.roomOutgoing.size > 50000)
      state.roomOutgoing.delete(state.roomOutgoing.keys().next().value!);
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
  function holdemRoomHighlights(
    rows: readonly {
      uid: number;
      score: number;
      takeIn: number;
      totalInningNum: number;
      winHands: number;
      voluntaryHands?: number;
      voluntaryKnownHands?: number;
      userInfo: unknown;
    }[],
  ) {
    const topScore = rows.reduce<(typeof rows)[number] | undefined>(
        (best, row) => (!best || row.score > best.score ? row : best),
        undefined,
      ),
      topTakeIn = rows.reduce<(typeof rows)[number] | undefined>(
        (best, row) => (!best || row.takeIn > best.takeIn ? row : best),
        undefined,
      ),
      lowScore = rows.reduce<(typeof rows)[number] | undefined>(
        (best, row) => (!best || row.score < best.score ? row : best),
        undefined,
      );
    const highlights = new Map<
      number,
      (typeof rows)[number] & {
        winRate: number;
        joinPercent: number;
        tableJoinPercent: number;
        manualBetNum: number;
        walksNum: number;
      }
    >();
    for (const row of [topScore, topTakeIn, lowScore]) {
      if (!row || !Number.isSafeInteger(row.uid)) continue;
      highlights.set(row.uid, {
        ...row,
        winRate: row.totalInningNum ? Math.round((row.winHands / row.totalInningNum) * 100) : 0,
        joinPercent: row.voluntaryKnownHands
          ? Math.round(((row.voluntaryHands || 0) / row.voluntaryKnownHands) * 10000) / 100
          : 0,
        tableJoinPercent: row.voluntaryKnownHands
          ? Math.round(((row.voluntaryHands || 0) / row.voluntaryKnownHands) * 10000) / 100
          : 0,
        // The deployed user-center page calculates the displayed entry rate
        // from these legacy room-summary fields.
        manualBetNum: row.voluntaryHands || 0,
        walksNum: Math.max(0, row.totalInningNum - (row.voluntaryKnownHands || 0)),
      });
    }
    return [...highlights.values()];
  }
  async function flush() {
    if (
      runtime.env !== "prod" ||
      (!state.outgoing.size && !state.roomOutgoing.size) ||
      state.writeTask
    )
      return state.writeTask;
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
    const roomBatch: RoomHandHistoryReport[] = [];
    let roomBytes = 0;
    for (const room of state.roomOutgoing.values()) {
      const length = Buffer.byteLength(JSON.stringify(room));
      if (roomBatch.length && (roomBatch.length >= 100 || roomBytes + length > 8 * 1024 * 1024))
        break;
      roomBatch.push(room);
      roomBytes += length;
    }
    const task = Promise.resolve()
      .then(async () => {
        // One missing or synchronously failing adapter must not prevent
        // the other write. Record the failed destination independently.
        async function writePlayers() {
          if (!batch.length) return;
          if (!gateway?.writeUserCenter) throw new Error("玩家统计写入入口未配置");
          const receipt = await gateway.writeUserCenter(batch);
          if (receipt?.durable !== true || receipt.stored !== batch.length)
            throw new Error("玩家统计持久化回执未确认");
        }
        async function writeRooms() {
          if (!roomBatch.length) return;
          if (!gateway?.writeRoomHandHistory) throw new Error("房间详情写入入口未配置");
          const receipt = await gateway.writeRoomHandHistory(roomBatch);
          if (receipt?.durable !== true || receipt.indexed !== true || receipt.stored !== roomBatch.length)
            throw new Error("房间详情 ES 回执未确认");
        }
        const [players, rooms] = await Promise.allSettled([writePlayers(), writeRooms()]);
        if (rooms.status === "rejected")
          runtime.log.error("room history ES write failed; no retry", {
            message: messageOf(rooms.reason),
            roomRecordIds: roomBatch.map((r) => r.id),
          });
        if (players.status === "rejected")
          runtime.log.error("user-center player statistics write failed; no retry", {
            message: messageOf(players.reason),
            recordIds: batch.map((r) => r.id),
          });
      })
      .finally(() => {
        for (const r of batch) if (state.outgoing.get(r.id) === r) state.outgoing.delete(r.id);
        for (const r of roomBatch)
          if (state.roomOutgoing.get(r.id) === r) state.roomOutgoing.delete(r.id);
      });
    state.writeTask = task;
    task.finally(() => {
      if (state.writeTask === task) state.writeTask = null;
    });
    return task;
  }
  function remember(
    table: ReportTable,
    records: readonly UserCenterReport[],
    roomHistory?: RoomHandHistoryReport,
    personalReports: readonly UserCenterReport[] = records,
  ): void {
    const save = () => {
      prune();
      for (const r of records) {
        if (isTournamentRecord(r)) continue;
        if (!state.records.has(r.id) && !state.outgoing.has(r.id)) {
          state.records.set(r.id, r);
        }
      }
      if (runtime.env === "prod")
        for (const r of personalReports)
          if (state.records.has(r.id) && !state.outgoing.has(r.id)) state.outgoing.set(r.id, r);
      if (roomHistory && !state.roomOutgoing.has(roomHistory.id))
        state.roomOutgoing.set(roomHistory.id, roomHistory);
      void flush();
    };
    const publish = () => {
      // Queue confirmed history immediately. Never hold a write behind Redis.
      save();
      const first = records[0];
      if (!first) return;
      if (table.kind === "slots") {
        const redis = runtime.bus?.redis || runtime.rpc?.bus?.redis;
        if (redis?.eval && first.detail?.serialFull)
          void allocatePublicRound(redis, first.roomId, "ticket:" + first.agentId + ":" + first.detail.serialFull)
            .then((id) => { first.publicRoundId = id; })
            .catch((error: unknown) => runtime.log.error("Ticket number allocation failed", error));
        return;
      }
      const inning = first.inning;
      const round = openedRound(table, inning);
      if (!round) return;
      const show = (publicRoundId?: string) => {
        if (!publicRoundId) return;
        for (const row of records) row.publicRoundId = publicRoundId;
        for (const row of [
          table.history?.findLast((r) => (r.inning ?? r.currentInningNum) === inning),
          table.hundredHistory?.findLast((r) => r.inning === inning),
          table.mahjongHistory?.findLast((r) => r.inning === inning),
          table.fairCodes?.get(inning),
        ]) if (row) Object.assign(row, { publicRoundId });
      };
      if (round.id) show(round.id);
      else void round.ready.then(show).catch((error: unknown) => runtime.log.error("Round display failed", error));
    };
    if (runtime.wallet?.deliver) runtime.wallet.deliver(publish);
    else publish();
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
    const inning = Number(extra.inning ?? table.currentInning ?? table.inning) || 1;
    const publicRoundId = openedRound(table, inning)?.id;
    const endedAt = table.kind === "slots"
      ? (isScore(extra.endedAt) && extra.endedAt > 0 ? extra.endedAt : Date.now())
      : roundEndTime(table, inning);
    const game = boundRoomGame(table);
    const seat = game?.kind === "normal" ? game : undefined;
    const memberFor = (id: number) => ownMember(id).member;
    const profileOf = (result: ReportResult, member: ReportMember | undefined) => {
      const resultInfo = result.userInfo as { name?: unknown; icon?: unknown } | undefined;
      const memberInfo = (
        member as (ReportMember & { userInfo?: { name?: unknown; icon?: unknown } }) | undefined
      )?.userInfo;
      const nested = resultInfo || memberInfo;
      return userInfoOf({
        uid: Number(result.uid),
        name: result.userName || result.name || nested?.name || member?.name || String(result.uid),
        icon: result.userIcon || result.icon || nested?.icon || member?.icon,
      });
    };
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
          const profile = profileOf(r, owner.member);
          return {
            ...publicResult,
            userName: profile.name,
            userIcon: profile.icon,
            ...(Number(r.uid) === uid && Array.isArray(owner.p?.hole || owner.member?.hole)
              ? { handPais: (owner.p?.hole || owner.member!.hole)!.slice() }
              : {}),
            operateList: structuredClone(r.operateList || []),
            userInfo: {
              uid: Number(r.uid),
              name: profile.name,
              icon: profile.icon,
            },
          };
        });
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
      if (publicRoundId) {
        detail.publicRoundId = publicRoundId;
        if (detail.replay && typeof detail.replay === "object")
          Object.assign(detail.replay, { publicRoundId });
        if (native?.row) native.row.publicRoundId = publicRoundId;
      }
      const roomInstanceId = table.userCenterRoomInstanceId || randomUUID(),
        inningId = `${roomInstanceId}:${inning}`;
      const id =
        table.kind === "slots"
          ? [table.agentId, table.gameId, extra.key, uid].join(":")
          : [table.agentId, table.gameId, inningId, uid].join(":");
      const r: UserCenterReport = {
        id,
        userId: uid,
        agentId: Number(table.agentId) || 0,
        currency: session?.currency || (table as ReportTable).mtt?.config?.currency || "CNY",
        roomInstanceId,
        inningId,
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
                insuranceProfit: table.roomFeatures.insuranceProfit || 0,
                ...(table.roomFeatures.totalInsurance != null
                  ? { totalInsurance: table.roomFeatures.totalInsurance }
                  : {}),
                totalTakeIn: [...table.roomFeatures.players.values()].reduce(
                  (n, p) => n + p.totalPoint,
                  0,
                ),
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
    let roomHistory: RoomHandHistoryReport | undefined;
    if (table.kind === "normal" && records.length) {
      const latest = records[0];
      const roomPlayers: ReportPlayer[] = results
        .filter((result) => Number(result.uid) > 0)
        .map((result) => {
          const uid = Number(result.uid),
            { p, member } = ownMember(uid),
            { walletAmount, wallet, balance, ...publicResult } = structuredClone(result),
            hole = p?.hole || member?.hole || [];
          const profile = profileOf(result, member);
          return {
            ...publicResult,
            // The client renders the seat abbreviation from posName. The
            // settlement result omits it, so copy it from the hand participant.
            posName: p?.posName ?? member?.posName ?? publicResult.posName,
            userName: profile.name,
            userIcon: profile.icon,
            isBot: Boolean(member?.bot || uid >= 90000000),
            handPais: Array.isArray(hole) ? hole.slice() : [],
            operateList: structuredClone(result.operateList || []),
            userInfo: {
              uid,
              name: profile.name,
              icon: profile.icon,
            },
          };
        });
      for (const report of records) {
        const nativeHistory = report.detail?.nativeHistory as
          { row?: { firstGameList?: unknown } } | undefined;
        const nativePlayers = nativeHistory?.row?.firstGameList;
        if (!Array.isArray(nativePlayers)) continue;
        for (const value of nativePlayers) {
          if (!value || typeof value !== "object") continue;
          const player = value as ReportPlayer,
            uid = Number(player.uid),
            existing = roomPlayers.find((item) => Number(item.uid) === uid);
          if (!existing) roomPlayers.push(structuredClone(player));
          else if (uid === report.userId) Object.assign(existing, structuredClone(player));
        }
      }
      roomPlayers.sort((a, b) => Number(Boolean(b.banker)) - Number(Boolean(a.banker)));
      const detailsByUser: RoomHandHistoryReport["detailsByUser"] = {};
      for (const report of records) {
        const playerDetail = structuredClone(report.detail || {});
        delete playerDetail.firstGameList;
        delete playerDetail.innerPlayerList;
        delete playerDetail.gameEndData;
        const replay = playerDetail.replay as Record<string, unknown> | undefined;
        if (replay) delete replay.firstGameList;
        const nativeHistory = playerDetail.nativeHistory as
          { row?: Record<string, unknown> } | undefined;
        if (nativeHistory?.row) delete nativeHistory.row.firstGameList;
        detailsByUser[String(report.userId)] = playerDetail;
      }
      roomHistory = {
        id: latest.inningId,
        agentId: latest.agentId,
        gameId: String(latest.gameId || table.gameId || ""),
        roomType: latest.roomType,
        playMode: latest.playMode || 0,
        roomId: latest.roomId,
        roomInstanceId: latest.roomInstanceId,
        inningId: latest.inningId,
        inning: latest.inning,
        createdAt: Number(table.createdAt || table.userCenterCreatedAt || latest.endedAt),
        endedAt: latest.endedAt,
        currency: latest.currency,
        privateRoom: latest.privateRoom || false,
        room: {
          ...structuredClone(latest.room || {}),
          ...(publicRoundId ? { publicRoundId } : {}),
          ...(Number(table.roomType) === 19 && table.roomFeatures
            ? {
                roomResults: holdemRoomHighlights(
                  [...table.roomFeatures.players.values()].map((p) => ({
                    uid: p.uid,
                    score: p.winLostScore,
                    takeIn: p.totalPoint,
                    totalInningNum: p.totalHands,
                    winHands: p.winHands,
                    voluntaryHands: p.voluntaryHands,
                    voluntaryKnownHands: p.voluntaryKnownHands,
                    userInfo: p.userInfo,
                  })),
                ),
              }
            : {}),
        },
        players: roomPlayers,
        publicResult: structuredClone((extra.publicResult || {}) as Record<string, unknown>),
        detailsByUser,
      };
    }
    // The settlement can become visible before the shared hand. Retain the
    // public scoreboard only (at most three highlights), never table hands.
    const summary = roomHistory?.room;
    const holdemSummary = table.roomType === 19 && summary && Array.isArray(summary.roomResults)
      ? {
          createdAt: summary.createdAt,
          smallBlind: summary.smallBlind,
          bigBlind: summary.bigBlind,
          initialBet: summary.initialBet,
          ante: summary.ante,
          maxBottomPool: summary.maxBottomPool,
          totalTakeIn: summary.totalTakeIn,
          totalInsurance: summary.totalInsurance,
          roomResults: summary.roomResults,
        }
      : undefined;
    const personalReports = records.map((report) => {
      const { players, room, detail: fullDetail, ...personal } = report;
      const full = structuredClone(fullDetail || {});
      const handPlayers = Array.isArray(full.firstGameList)
        ? (full.firstGameList as ReportPlayer[])
        : [];
      const ownPlayer = handPlayers.find((player) => Number(player.uid) === report.userId);
      delete full.firstGameList;
      delete full.innerPlayerList;
      delete full.gameEndData;
      delete full.replay;
      delete full.nativeHistory;
      return {
        ...personal,
        detail: {
          ...full,
          ...(holdemSummary ? { roomSummary: holdemSummary } : {}),
          ...(table.kind === "normal" && ownPlayer ? { personalPlayer: ownPlayer } : {}),
          gameRoomId: report.roomId,
          currInning: report.inning,
          roomInstanceId: report.roomInstanceId,
          inningId: report.inningId,
        },
      };
    });
    runtime.wallet?.stageFinalReports?.(table, personalReports);
    remember(table, records, roomHistory, personalReports);
  }
  function attach<T extends ReportTable>(table: T): T {
    if (!Number.isFinite(table.userCenterCreatedAt))
      Object.defineProperty(table, "userCenterCreatedAt", {
        value: table.createdAt || Date.now(),
        configurable: true,
      });
    if (!table.userCenterRoomInstanceId)
      Object.defineProperty(table, "userCenterRoomInstanceId", {
        value: randomUUID(),
        configurable: true,
      });
    if (!table.mtt && Number(table.roomType) !== 101 && table.kind !== "slots") {
      bindPublicRounds(table, async (inning) => {
        const redis = runtime.bus?.redis || runtime.rpc?.bus?.redis;
        if (!redis?.eval) return;
        const identity = "hand:" + table.userCenterRoomInstanceId + ":" + inning;
        try {
          return await allocatePublicRound(redis, Number(table.roomId), identity);
        } catch (error) {
          runtime.log.error("Opening public round allocation failed", identity, error);
        }
      });
      // Card-shoe tables can already be open to bets on registration.
      if (table.roomType === 58 || table.roomType === 59)
        beginPublicRound(table, Number(table.inning));
    }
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
    async drain() {
      if (runtime.env !== "prod") return;
      while (state.writeTask || state.outgoing.size || state.roomOutgoing.size) await flush();
    },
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
