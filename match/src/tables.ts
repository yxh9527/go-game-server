import type { GameRuntime, ServiceConfig } from "../../shared/types.ts";
import type { MatchCheckpointContext } from "./checkpoint-types.ts";
import type {
  MatchLifecycleRow,
  MatchLifecycleState,
  MatchLifecycleError,
  MatchStartTables,
  MatchVoidContext,
  MatchStartContext,
  MatchInvalidationContext,
  MatchCleanupContext,
  MatchTableRequestContext,
  MatchTableOperation,
  MatchLifecycleResponse,
  MatchTableCall,
} from "./lifecycle-types.ts";
import type { TournamentTermination } from "../../shared/tournament-projection-types.ts";
import { rel } from "./rel.ts";
import type {
  TournamentTableRuntime,
  TournamentTableRow,
  TournamentTablePlayer,
  TournamentBlindLevel,
  TournamentTablesService,
  TournamentTableResponse,
  TournamentTablePlacement,
  TournamentPlacementList,
  TournamentControlExports,
  TournamentRoutingExports,
  TournamentBlindExports,
  TournamentDistributedExports,
} from "./table-service-types.ts";

export async function createTournamentTables(
  runtime: GameRuntime,
): Promise<TournamentTablesService> {
  const { requestControl, controlError } = await rel<TournamentControlExports>(
    import.meta.url,
    "../../shared/tournament-control.ts",
    runtime.hotVersion as string | number,
  );
  const { selectGameServer, normalizeGameServers } = await rel<TournamentRoutingExports>(
    import.meta.url,
    "../../shared/game-server-routing.ts",
    runtime.hotVersion as string | number,
  );
  const { normalizeTournamentLevels } = await rel<TournamentBlindExports>(
    import.meta.url,
    "../../shared/tournament-blinds.ts",
    runtime.hotVersion as string | number,
  );
  const secret =
    runtime.config?.match_control_secret ||
    (runtime.env === "dev"
      ? (
          await rel<{ devControlSecret: string }>(
            import.meta.url,
            "../../cache/match/control.ts",
            runtime.hotVersion as string | number,
          )
        ).devControlSecret
      : "");
  async function request(
    action: string,
    row: TournamentTableRow,
    more: Record<string, unknown> = {},
    instanceId = "",
  ): Promise<TournamentTableResponse> {
    const agentId = Number(row.agent_id || (runtime.env === "dev" ? 1 : 0)),
      matchId = Number(row.id);
    const nodes = normalizeGameServers(runtime.config);
    const node = instanceId
      ? nodes.find((item) => item.id === instanceId)
      : selectGameServer({ game_servers: nodes }, `tournament:${agentId}:${matchId}`);
    if (!node) throw controlError(503, "比赛所属游戏服实例不存在");
    return requestControl<TournamentTableResponse>(node.address, secret, {
      action,
      agentId,
      matchId,
      ...more,
    });
  }
  async function blindPlan(row: TournamentTableRow): Promise<TournamentBlindLevel[]> {
    const config = row.blinds_id
      ? (
          await (
            runtime.store as unknown as NonNullable<TournamentTableRuntime["store"]>
          ).listBlinds()
        ).find((b: { id?: unknown; data?: string }) => Number(b.id) === Number(row.blinds_id))
      : null;
    const list = config ? (JSON.parse(config.data || "[]") as unknown[]) : [];
    const levels = list.length
      ? list
      : [
          {
            min: row.small_blind,
            max: row.big_blind,
            bet: 0,
            interval: row.increase_bind_time || 0,
          },
        ];
    try {
      return normalizeTournamentLevels(levels);
    } catch (error) {
      throw controlError(400, (error as Error).message);
    }
  }
  if (runtime.config?.game_server_directory && runtime.config?.distributed_tournaments !== false) {
    const { createDistributedTournamentTables } = await rel<TournamentDistributedExports>(
      import.meta.url,
      "./distributed-tables.ts",
      runtime.hotVersion as string | number,
    );
    return createDistributedTournamentTables(runtime as GameRuntime & { config: ServiceConfig }, {
      requestControl,
      blindPlan,
    });
  }
  return {
    request,
    blindPlan,
    async start(
      row: TournamentTableRow,
      players: TournamentTablePlayer[],
      frozenLevels?: unknown[],
    ): Promise<TournamentPlacementList | undefined> {
      const levels = (frozenLevels as TournamentBlindLevel[] | undefined) || (await blindPlan(row));
      const result = await request("start", row, {
        config: {
          initPoint: Number(row.init_point),
          forceShowCard: Number(row.force_show_card) !== 0,
          currency: row.currency || "CNY",
          name: row.championship_name || "[]",
          levels,
          startedAt: Number(row.start_time),
          rebuyLimit: Number(row.rebuy_time || 0),
          lateLevel: Number(row.delay_register_level || 0),
          lateSeconds: Number(row.delay_register_time || 0),
        },
        players: players.map((p) => ({
          uid: p.userId,
          name: p.name,
          icon: p.avatar,
          point: p.points,
        })),
      });
      if (Array.isArray(result.tables)) {
        const agentId = Number(row.agent_id || (runtime.env === "dev" ? 1 : 0)),
          node = selectGameServer(
            { game_servers: normalizeGameServers(runtime.config) },
            `tournament:${agentId}:${Number(row.id)}`,
          );
        Object.defineProperties(result.tables as TournamentPlacementList, {
          processId: { value: result.processId },
          gameServerId: { value: result.gameServerId || node.id },
        });
      }
      return result.tables as TournamentPlacementList | undefined;
    },
    status: (row: TournamentTableRow, instanceId?: string) =>
      request("status", row, {}, instanceId),
    pause: (row: TournamentTableRow, command: Record<string, unknown>, instanceId?: string) =>
      request("pause", row, command, instanceId),
    advance: (row: TournamentTableRow, checkpoint: Record<string, unknown>, instanceId?: string) =>
      request("advance", row, checkpoint, instanceId),
    awards: (row: TournamentTableRow, results: unknown[], instanceId?: string) =>
      request("awards", row, { results, deliveryVersion: 2 }, instanceId),
    cleanup: (row: TournamentTableRow, instanceId?: string) =>
      request("cleanup", row, {}, instanceId),
    invalidate: (row: TournamentTableRow, instanceId?: string) =>
      request("invalidate", row, {}, instanceId),
  } satisfies TournamentTablesService;
}

export async function processTournamentCheckpoint(
  id: unknown,
  context: MatchCheckpointContext,
): Promise<void> {
  const {
    runtime,
    withMatch,
    tableRequest,
    notify,
    flush,
    drain,
    now,
    participant,
    entryPayments,
    paymentEntry,
    tournamentEliminationOrder,
    integrityFailure,
  } = context;
  if (!runtime.tournamentTables?.status || !runtime.tournamentTables?.advance) return;
  const current = await withMatch(id, (r, s) =>
    Number(r.state) === 2
      ? { checkpoint: s.checkpoint || null, paused: Boolean(s.manualPause?.paused) }
      : null,
  );
  if (!current) return;
  if (!current.checkpoint && runtime.tournamentTables?.release) {
    const row = await runtime.store.getMatch(Number(id));
    if ((await tableRequest(id, "release", row)) === null) return;
  }
  if (current.paused) {
    const row = await runtime.store.getMatch(Number(id)),
      result = await tableRequest(id, "status", row);
    if (result?.clock)
      await withMatch(id, (r, s) => {
        if (Number(r.state) === 2 && s.manualPause?.paused) {
          s.clock = result.clock;
          notify(r, s);
        }
      });
    return;
  }
  let checkpoint = current.checkpoint;
  if (!checkpoint) {
    const row = await runtime.store.getMatch(Number(id));
    const result = await tableRequest(id, "status", row);
    if (!result) return;
    if (result.clock) {
      const changed = await withMatch(id, (r, s) => {
        if (Number(r.state) !== 2 || JSON.stringify(s.clock) === JSON.stringify(result.clock))
          return false;
        s.clock = result.clock;
        notify(r, s);
        return true;
      });
      if (changed) await flush(id);
    }
    if (!result.ready) return;
    checkpoint = await withMatch(id, (r, s) => {
      if (Number(r.state) !== 2 || s.invalidated) return null;
      if (s.checkpoint) return s.checkpoint;
      const playing = Object.values(s.registrations).filter((e) => e.status === "playing");
      const ids = new Set<number>(result.players!.map((p) => p.uid));
      if (
        result.players!.length !== playing.length ||
        ids.size !== result.players!.length ||
        playing.some((e) => !ids.has(e.userId)) ||
        result.players!.some((p) => !Number.isSafeInteger(p.point) || p.point < 0)
      )
        throw integrityFailure("比赛结算名单或积分无效");
      if (
        playing.reduce((n, e) => n + e.points, 0) !==
        result.players!.reduce((n, p) => n + p.point, 0)
      )
        throw integrityFailure("比赛积分不守恒，暂停推进");
      const bust = tournamentEliminationOrder(result.players!.filter((p) => p.point === 0));
      for (const [index, p] of bust.entries()) {
        const e = s.registrations[p.uid];
        e.status = "eliminated";
        e.points = 0;
        e.rank = playing.length - index;
      }
      const alive = result
        .players!.filter((p) => p.point > 0)
        .sort((a, b) => b.point - a.point || a.uid - b.uid);
      for (const [index, p] of alive.entries()) {
        const e = s.registrations[p.uid];
        e.points = p.point;
        e.rank = index + 1;
        e.roomId = p.roomId;
      }
      s.checkpoint = {
        revision: result.revision,
        ranks: Object.fromEntries(
          Object.values(s.registrations)
            .filter(participant)
            .map((e) => [e.userId, e.rank]),
        ),
        admissions: Object.values(s.registrations)
          .flatMap(entryPayments)
          .filter((e) => e.late && e.status === "registered")
          .map((e) => ({
            uid: e.userId,
            name: e.name,
            icon: e.avatar,
            point: e.points,
            key: e.plan.key,
            ...(e.reentry ? { reentry: true, reentryNumber: e.reentryNumber } : {}),
          })),
      };
      notify(r, s);
      return s.checkpoint;
    });
  }
  if (!checkpoint) return;
  const row = await runtime.store.getMatch(Number(id)),
    result = await tableRequest(id, "advance", row, checkpoint);
  if (!result) return;
  await withMatch(id, (r, s) => {
    if (Number(r.state) !== 2 || s.invalidated) return;
    if (s.checkpoint?.revision !== checkpoint.revision) return;
    const expected = new Map<number, number>(
      Object.values(s.registrations)
        .filter((e) => e.status === "playing")
        .map((e) => [e.userId, e.points]),
    );
    for (const admission of checkpoint.admissions || [])
      expected.set(admission.uid, admission.point);
    if (
      !Array.isArray(result.players) ||
      result.players!.length !== expected.size ||
      new Set<number>(result.players!.map((p) => p.uid)).size !== expected.size ||
      result.players!.some(
        (p) =>
          !expected.has(p.uid) ||
          !Number.isSafeInteger(p.point) ||
          p.point !== expected.get(p.uid) ||
          !Number.isSafeInteger(p.roomId) ||
          p.roomId! <= 0,
      ) ||
      Boolean(result.finished) !== (expected.size <= 1 && !result.waitingForReentry)
    )
      throw integrityFailure("比赛分桌确认名单或积分不一致，暂停推进");
    if (
      !Array.isArray(result.tables) ||
      new Set<number>(result.tables.map((t) => t.room_id)).size !== result.tables.length
    )
      throw integrityFailure("比赛分桌确认房间无效");
    const assigned = new Map<number, number>();
    for (const table of result.tables) {
      if (
        !Number.isSafeInteger(table.room_id) ||
        table.room_id <= 0 ||
        !Array.isArray(table.players)
      )
        throw integrityFailure("比赛分桌确认房间无效");
      for (const uid of table.players) {
        if (assigned.has(uid) || !expected.has(uid))
          throw integrityFailure("比赛分桌玩家重复或未知");
        assigned.set(uid, table.room_id);
      }
    }
    if (
      assigned.size !== expected.size ||
      result.players!.some((p) => assigned.get(p.uid) !== p.roomId)
    )
      throw integrityFailure("比赛分桌房号与名单不一致");
    s.tables = result.tables;
    for (const admission of checkpoint.admissions || []) {
      const e = s.registrations[admission.uid],
        payment = paymentEntry(s, admission.uid, admission.key),
        p = result.players!.find((p) => p.uid === admission.uid);
      if (
        !e ||
        !payment ||
        payment.status !== "registered" ||
        !p ||
        (payment.reentry && e.status !== "eliminated")
      )
        throw integrityFailure("比赛入桌凭证不匹配");
      if (payment.reentry) {
        payment.status = "admitted";
        payment.admittedAt = now();
      }
      e.status = "playing";
      e.points = admission.point;
      e.roomId = p.roomId;
      e.admittedAt = now();
    }
    // Late entrants increase the total field size. Shift every prior bust
    // exactly once, after the admission checkpoint is confirmed.
    const eliminated = Object.values(s.registrations)
      .filter((e) => e.status === "eliminated")
      .sort((a, b) => b.rank! - a.rank! || a.userId - b.userId);
    const field = Object.values(s.registrations).filter((e) =>
      ["playing", "eliminated"].includes(e.status),
    ).length;
    for (const [index, entry] of eliminated.entries()) entry.rank = field - index;
    const survivors = Object.values(s.registrations)
      .filter((e) => e.status === "playing")
      .sort((a, b) => b.points - a.points || a.userId - b.userId);
    for (const [index, entry] of survivors.entries()) entry.rank = index + 1;
    for (const p of result.players) {
      const e = s.registrations[p.uid];
      if (e) e.roomId = p.roomId;
    }
    if (result.finished) {
      r.state = 3;
      r.end_time = now();
      for (const e of Object.values(s.registrations))
        if (e.status === "playing") e.status = "winner";
      for (const e of Object.values(s.registrations).flatMap(entryPayments))
        if (e.late && ["registered", "pending"].includes(e.status)) e.status = "refund_pending";
      // Keep a visible, durable pending award state until authority confirms payment.
      s.awardsPending = Boolean(
        r.award_json && (JSON.parse(r.award_json) as { length?: unknown }).length,
      );
    }
    delete s.checkpoint;
    notify(r, s);
  });
  await flush(id);
  if (runtime.tournamentTables?.release) await tableRequest(id, "release", row);
  await drain(id);
}

export async function startTournament(id: unknown, context: MatchStartContext): Promise<void> {
  const {
    withMatch,
    now,
    active,
    runtime,
    fail,
    voidRunningMatch,
    drain,
    closeInvalidTables,
    notify,
  } = context;
  await withMatch(id, async (row, state) => {
    if (Number(row.state) !== 1 || now() < Number(row.start_time)) return;
    const players = Object.values(state.registrations).filter(active);
    if (players.length < Number(row.min_player || 2)) {
      row.state = 4;
      row.end_time = now();
      state.cancelReason = "insufficient_players";
      for (const e of Object.values(state.registrations))
        if (["registered", "pending"].includes(e.status)) e.status = "refund_pending";
    } else {
      if (!runtime.tournamentTables?.start) throw fail(503, "比赛牌桌调度尚未就绪");
      let tables: MatchStartTables | undefined;
      try {
        tables = await runtime.tournamentTables.start(row, players, state.frozenBlinds);
        if (
          !Array.isArray(tables) ||
          !tables.length ||
          players.some((e) => tables!.filter((t) => t.players?.includes(e.userId)).length !== 1)
        )
          throw fail(503, "比赛分桌未完成");
      } catch (error) {
        // The authority transaction persists the void decision before any
        // cleanup/refund. A partially created competition is never restarted.
        row.state = 2;
        voidRunningMatch(row, state, "GAME_START_FAILED", (error as MatchLifecycleError).message);
        runtime.log.error(
          "tournament start failed; void and refund",
          JSON.stringify({
            matchId: row.id,
            agentId: row.agent_id,
            message: (error as MatchLifecycleError).message,
            stack: (error as MatchLifecycleError).stack,
          }),
        );
        return;
      }
      state.tables = tables;
      if ((tables as MatchStartTables).processId)
        state.gameServerProcessId = (tables as MatchStartTables).processId;
      if ((tables as MatchStartTables).gameServerId)
        state.gameServerInstanceId = (tables as MatchStartTables).gameServerId;
      for (const e of players) {
        const t = tables!.find((t) => t.players?.includes(e.userId));
        if (!t) throw fail(503, "玩家未分桌");
        e.roomId = t.room_id;
        e.status = "playing";
      }
      row.state = 2;
      state.startedAt = now();
    }
    notify(row, state);
  });
  await drain(id);
  const row = await runtime.store.getMatch(Number(id));
  if (Number(row.state) === 4) await closeInvalidTables(id);
  if (Number(row.state) === 2 && runtime.tournamentTables?.release)
    await runtime.tournamentTables.release(row);
}

export function voidTournament(
  row: MatchLifecycleRow,
  state: MatchLifecycleState,
  reason: string,
  message: unknown,
  termination: TournamentTermination | undefined,
  context: MatchVoidContext,
): boolean {
  const { now, notify } = context;
  if (Number(row.state) !== 2 || state.invalidated) return false;
  const at = now();
  state.invalidated = {
    reason,
    at,
    gameServerProcessId: state.gameServerProcessId || "",
    message: String(message || reason).slice(0, 300),
    tables: structuredClone(state.tables || []),
    checkpoint: state.checkpoint || null,
  };
  if (termination) state.termination = { ...termination, at };
  row.state = 4;
  row.end_time = at;
  state.cancelReason = termination ? "admin_terminated" : "game_server_failure";
  delete state.checkpoint;
  delete state.clock;
  state.tables = [];
  state.tablesReleased = false;
  state.awardsPending = false;
  for (const e of Object.values(state.registrations))
    if (["pending", "registered", "playing", "eliminated", "winner"].includes(e.status)) {
      e.invalidated = true;
      e.invalidRank = e.rank || 0;
      e.rank = 0;
      e.status = "refund_pending";
      for (const request of e.reentries || [])
        if (["pending", "registered", "admitted"].includes(request.status))
          request.status = "refund_pending";
    }
  for (const prize of state.prizes || []) if (prize.status !== "paid") prize.status = "cancelled";
  notify(row, state);
  return true;
}

export async function invalidateTournament(
  id: unknown,
  reason: string,
  rawError: unknown,
  context: MatchInvalidationContext,
): Promise<boolean> {
  const { withMatch, voidRunningMatch, runtime, flush, closeInvalidTables, drain } = context;
  const error = rawError as MatchLifecycleError | null | undefined;
  const changed = await withMatch(id, (row, state) =>
    voidRunningMatch(row, state, reason, error?.message),
  );
  if (changed) {
    runtime.log.error(
      "tournament void; original payments will be refunded",
      JSON.stringify({ matchId: id, reason, message: error?.message, stack: error?.stack }),
    );
    await flush(id);
    await closeInvalidTables(id);
    await drain(id);
  }
  return changed;
}

export async function closeInvalidTournamentTables(
  id: unknown,
  context: MatchCleanupContext,
): Promise<void> {
  const { withMatch, runtime, notify } = context;
  const saved = await withMatch(id, (row, state) =>
    state.invalidated && !state.tablesReleased
      ? { row: structuredClone(row), gameServerInstanceId: state.gameServerInstanceId }
      : null,
  );
  if (!saved || !runtime.tournamentTables?.invalidate) return;
  try {
    const response = await runtime.tournamentTables.invalidate(
      saved.row,
      saved.gameServerInstanceId,
    );
    if (response?.invalidated === true && response.released === true)
      await withMatch(id, (row, state) => {
        if (state.invalidated) {
          state.tablesReleased = true;
          notify(row, state);
        }
      });
  } catch (error) {
    runtime.log.error(
      "invalid tournament table cleanup pending",
      id,
      (error as MatchLifecycleError).message,
    );
  }
}

export async function requestTournamentTable(
  id: unknown,
  operation: MatchTableOperation,
  row: MatchLifecycleRow,
  args: unknown[],
  context: MatchTableRequestContext,
): Promise<MatchLifecycleResponse | null> {
  const { withMatch, runtime, invalidate, now, failureTimeout } = context;
  let result: MatchLifecycleResponse;
  const owner = await withMatch(id, (_row, state) => state.gameServerInstanceId || "");
  try {
    result = (await (runtime.tournamentTables![operation] as MatchTableCall)(
      row,
      ...args,
      owner,
    )) as MatchLifecycleResponse;
  } catch (error) {
    if (
      (["MATCH_STATE_LOST", "MATCH_INTEGRITY_FAILURE"] as readonly unknown[]).includes(
        (error as MatchLifecycleError).reason,
      )
    ) {
      await invalidate(
        id,
        (error as MatchLifecycleError).reason === "MATCH_STATE_LOST"
          ? "GAME_STATE_LOST"
          : "GAME_INTEGRITY_FAILURE",
        error,
      );
      return null;
    }
    if ([503, 504].includes(Number((error as MatchLifecycleError).status))) {
      const expired = await withMatch(id, (r, s) => {
        if (Number(r.state) !== 2 || s.invalidated) return false;
        const previous = s.gameServerFailure;
        s.gameServerFailure = {
          firstSeen: previous?.firstSeen ?? now(),
          lastSeen: now(),
          count: Math.min(1000, (previous?.count || 0) + 1),
          message: String((error as MatchLifecycleError).message).slice(0, 300),
        };
        return (
          s.gameServerFailure.count >= 3 && now() - s.gameServerFailure.firstSeen >= failureTimeout
        );
      });
      if (expired) {
        await invalidate(id, "GAME_SERVER_UNREACHABLE", error);
        return null;
      }
    }
    throw error;
  }
  if (operation === "release") {
    await withMatch(id, (_r, s) => {
      delete s.gameServerFailure;
    });
    return {};
  }
  const status = await withMatch(id, (r, s) => {
    if (Number(r.state) !== 2 || s.invalidated) return "closed";
    if (
      result.gameServerId &&
      s.gameServerInstanceId &&
      result.gameServerId !== s.gameServerInstanceId
    )
      return "changed";
    if (result.gameServerId) s.gameServerInstanceId = result.gameServerId;
    if (result.processId && s.gameServerProcessId && result.processId !== s.gameServerProcessId)
      return "changed";
    if (result.processId) s.gameServerProcessId = result.processId;
    delete s.gameServerFailure;
    return "ok";
  });
  if (status === "changed") {
    await invalidate(id, "GAME_SERVER_PROCESS_CHANGED", new Error("比赛游戏服进程已更换"));
    return null;
  }
  return status === "ok" ? result : null;
}
