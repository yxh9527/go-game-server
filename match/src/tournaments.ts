import type { GameRuntime } from "../../shared/types.ts";
import type {
  MatchOrchestrationRepository,
  MatchOrchestrationRow,
  MatchOrchestrationState,
  MatchOrchestrationWork,
  MatchFlushContext,
  MatchSaveScheduleContext,
  MatchTickContext,
  MatchScheduleInput,
} from "./orchestration-types.ts";
import type { MatchAwardContext } from "./award-types.ts";
import type { MatchCheckpointContext } from "./checkpoint-types.ts";
import type { MatchManagementContext, MatchManagementActor } from "./management-types.ts";
import type {
  MatchLifecycleRow,
  MatchLifecycleState,
  MatchLifecycleRuntime,
  MatchLifecycleResponse,
  MatchTableOperation,
} from "./lifecycle-types.ts";
import type { TournamentTermination } from "../../shared/tournament-projection-types.ts";
import type {
  MatchRegistrationUser,
  MatchPaymentEntry,
  MatchRegistrationRow,
  MatchRegistrationState,
  MatchRegistrationTransaction,
  MatchPaymentAuthority,
  DevelopmentRegistrationPayments,
} from "./registration-types.ts";
import type {
  MatchMainRuntime,
  MatchIdentifyInput,
  MatchHistoryInput,
} from "./tournament-service-types.ts";
import type {
  UserCenterSource,
  UserCenterMatchRow,
  TournamentDisplayState,
  UserCenterQuery,
} from "../../shared/user-center-types.ts";
import type { MatchLifecycleError } from "./lifecycle-types.ts";
import type { DevelopmentTournamentExports } from "../../shared/rpc/types/tournament-store-types.ts";
import { rel } from "./rel.ts";

export async function createTournaments(
  rawRuntime: GameRuntime,
  matches: Pick<
    Awaited<ReturnType<typeof import("./services/match.ts").createMatchService>>,
    "prepare"
  >,
) {
  const runtime = rawRuntime as unknown as MatchMainRuntime;
  const version = runtime.hotVersion as string | number;
  const { tournamentStore } = await rel<typeof import("../../shared/rpc/tournaments.ts")>(
    import.meta.url,
    "../../shared/rpc/tournaments.ts",
    version,
  );
  const {
    scheduleSlot,
    notifyTournament,
    runMatchTransaction,
    flushTournamentOutbox,
    saveTournamentSchedule,
    tickTournaments,
  } = await rel<typeof import("./schedule.ts")>(import.meta.url, "./schedule.ts", version);
  const { tournamentSnapshot, isTournamentParticipant: participant } = await rel<
    typeof import("../../shared/tournament-snapshot.ts")
  >(import.meta.url, "../../shared/tournament-snapshot.ts", version);
  const repo = tournamentStore(rawRuntime) as unknown as MatchOrchestrationRepository;
  if (runtime.env === "dev") {
    const { createDevTournamentStore } = await rel<DevelopmentTournamentExports>(
      import.meta.url,
      "../../cache/match/store.ts",
      version,
    );
    Object.assign(repo, createDevTournamentStore(rawRuntime));
  }
  const { userCenterMatch } = await rel<typeof import("../../shared/user-center-matches.ts")>(
    import.meta.url,
    "../../shared/user-center-matches.ts",
    version,
  );
  const { lateRegistrationOpen, registrationOpen } = await rel<
    typeof import("../../shared/tournament-registration.ts")
  >(import.meta.url, "../../shared/tournament-registration.ts", version);
  const { verifyTournamentCharge, tournamentPaymentMode } = await rel<
    typeof import("../../shared/tournament-payment.ts")
  >(import.meta.url, "../../shared/tournament-payment.ts", version);
  const { terminationRequest } = await rel<typeof import("./termination-request.ts")>(
    import.meta.url,
    "./termination-request.ts",
    version,
  );
  const { tournamentEliminationOrder, validateTournamentFinalRanks } = await rel<
    typeof import("../../shared/tournament-ranking.ts")
  >(import.meta.url, "../../shared/tournament-ranking.ts", version);
  const {
    adminMatch,
    cancelTournament,
    drainTournamentPayments,
    syncTournamentPause,
    setTournamentPause,
    archiveTournament,
    removeTournamentDraft,
    terminateTournament,
  } = await rel<typeof import("./admin-match.ts")>(import.meta.url, "./admin-match.ts", version);
  const local =
    runtime.env === "dev"
      ? await rel<DevelopmentRegistrationPayments>(
          import.meta.url,
          "../../cache/match/payments.ts",
          version,
        )
      : null;
  const { createMatchPayments, processRegistrationPayment, processTournamentAwards } = await rel<
    typeof import("./payments.ts")
  >(import.meta.url, "./payments.ts", version);
  const {
    processTournamentCheckpoint,
    startTournament,
    voidTournament,
    invalidateTournament,
    closeInvalidTournamentTables,
    requestTournamentTable,
  } = await rel<typeof import("./tables.ts")>(import.meta.url, "./tables.ts", version);
  const payments: MatchPaymentAuthority | undefined =
    runtime.matchPayments ||
    local?.createDevMatchPayments(rawRuntime) ||
    (runtime.rpc?.common?.matchPayment
      ? createMatchPayments(
          runtime.rpc
            .common as import("../../shared/tournament-payment-types.ts").TournamentPaymentAuthority,
        )
      : undefined);
  const now = () => (runtime.clock ? runtime.clock() : Date.now());
  const failureTimeout = Number(runtime.config?.tournament_failure_timeout_ms ?? 60000);
  if (!Number.isSafeInteger(failureTimeout) || failureTimeout < 1000 || failureTimeout > 3600000)
    throw new Error("Invalid tournament failure timeout");
  const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
  const integrityFailure = (message: string) =>
    Object.assign(fail(503, message), { reason: "MATCH_INTEGRITY_FAILURE" });
  const active = (e: { status: string }): boolean =>
    e.status === "registered" || e.status === "playing";
  const amount = (value: unknown, name: string): number => {
    const n = Number(value ?? 0);
    if (!Number.isSafeInteger(n) || n < 0) throw fail(400, name + " must be a nonnegative integer");
    return n;
  };
  function notify(row: MatchRegistrationRow, state: MatchRegistrationState): void {
    return notifyTournament(row as MatchOrchestrationRow, state as MatchOrchestrationState, {
      tournamentSnapshot,
    });
  }
  function withMatch<T>(id: unknown, work: MatchOrchestrationWork<T>): Promise<T> {
    return runMatchTransaction(id, work, { repo, fail });
  }
  const registrationTransaction: MatchRegistrationTransaction = withMatch;
  function managementContext(): MatchManagementContext {
    return {
      withMatch,
      now,
      runtime: runtime as unknown as MatchManagementContext["runtime"],
      notify,
      fail,
      flush,
      drain,
      syncPause,
      closeInvalidTables,
      tableRequest,
      adminMatch,
      terminationRequest,
      authorized,
      voidRunningMatch,
      entryPayments,
      processEntry,
    };
  }
  function flush(id: unknown): Promise<void> {
    return flushTournamentOutbox(id, {
      withMatch,
      runtime: runtime as unknown as MatchFlushContext["runtime"],
    });
  }
  async function identify(params: MatchIdentifyInput) {
    const uid = Number(params.userId),
      token = params.token || params.userToken;
    if (!Number.isSafeInteger(uid) || uid <= 0 || !token) throw fail(401, "缺少登录凭证");
    const auth = await runtime.rpc.gateway.authenticate(String(token), uid);
    if (!auth.success || Number(auth.userId) !== uid) throw fail(401, "登录凭证无效");
    const profile = await runtime.rpc.gateway.getLoginData(uid);
    const agentId = Number(profile.agentId);
    if (!Number.isSafeInteger(agentId) || agentId <= 0) throw fail(403, "代理身份无效");
    return {
      userId: uid,
      agentId,
      name: profile.userName || String(uid),
      avatar: profile.avatar || "",
    };
  }
  function authorized(row: { agent_id?: unknown }, user: { agentId: number }): void {
    const agent = Number(row.agent_id || (runtime.env === "dev" ? 1 : 0));
    if (agent !== user.agentId) throw fail(403, "无权访问该比赛");
  }
  const entryPayments = (e: MatchPaymentEntry | null | undefined): MatchPaymentEntry[] =>
    e ? [e, ...(e.reentries || [])] : [];
  function paymentEntry(
    state: MatchRegistrationState,
    uid: number,
    key?: string,
  ): MatchPaymentEntry | undefined {
    const entry = state.registrations[uid];
    return key ? entryPayments(entry).find((e) => e.plan.key === key) : entry;
  }
  function processEntry(
    id: unknown,
    uid: number,
    paymentKey?: string,
  ): Promise<MatchPaymentEntry | null | undefined> {
    return processRegistrationPayment(id, uid, paymentKey, {
      registrationTransaction,
      payments,
      now,
      registrationOpen,
      verifyTournamentCharge,
      notify,
      fail,
      paymentEntry,
    });
  }
  async function snapshot(user: Pick<MatchRegistrationUser, "agentId">) {
    const rows = await runtime.store.listMatches(),
      result = [];
    for (const row of rows) {
      if (Number(row.agent_id || (runtime.env === "dev" ? 1 : 0)) !== user.agentId) continue;
      result.push(await withMatch(row.id, (r, s) => tournamentSnapshot(r, s)));
    }
    return result;
  }
  async function register(id: unknown, user: MatchRegistrationUser, paymentType = 2) {
    if (![1, 2].includes(paymentType)) throw fail(400, "无效的报名支付方式");
    const initial = await runtime.store.getMatch(Number(id));
    let live: MatchLifecycleResponse | null | undefined;
    if (initial && Number(initial.state) === 2) {
      authorized(initial, user);
      live = await tableRequest(id, "status", initial);
      if (!live) throw fail(409, "比赛已停止报名");
    }
    await registrationTransaction(id, async (row, state) => {
      authorized(row, user);
      const late = Number(row.state) === 2;
      if (state.manualPause?.paused) throw fail(409, "比赛暂停中，暂不可报名");
      if (late && live?.clock) state.clock = live.clock;
      if (
        late
          ? !lateRegistrationOpen(row, state.clock, now())
          : Number(row.state) !== 1 || now() >= Number(row.start_time)
      )
        throw fail(409, "本场报名已截止");
      const limit = Number(row.register_time_limit || 0) * 1000;
      if (limit > 0 && now() < Number(row.start_time) - limit) throw fail(409, "尚未到报名时间");
      const old = state.registrations[user.userId];
      if (old && ["pending", "registered", "playing"].includes(old.status)) {
        return;
      }
      if (late && old && ["eliminated", "winner"].includes(old.status))
        throw fail(409, "比赛重入功能尚未开放");
      if (old?.status === "refund_pending") throw fail(409, "上一笔退款尚未完成");
      const entries = Object.values(state.registrations).filter(
        (e) =>
          active(e) ||
          e.status === "pending" ||
          (late && ["eliminated", "winner"].includes(e.status)),
      );
      if (entries.length >= Math.min(Number(row.max_player) || 5000, 5000))
        throw fail(409, "比赛报名人数已满");
      if (!state.frozenBlinds && runtime.tournamentTables?.blindPlan)
        state.frozenBlinds = await runtime.tournamentTables.blindPlan(row as MatchLifecycleRow);
      const gold = amount(row.register_gold, "register_gold"),
        service = amount(row.service_gold, "service_gold");
      if (!Number.isSafeInteger(gold + service)) throw fail(400, "报名金额超出范围");
      if ((gold + service > 0 || Number(row.register_ticket) > 0) && !payments)
        throw fail(503, "比赛权威扣退款接口尚未接入");
      const attempt = (old?.attempt || 0) + 1;
      if (runtime.env === "dev" && Number(row.register_ticket) > 0 && !runtime.matchPayments)
        throw fail(503, "本地门票支付尚未配置");
      state.registrations[user.userId] = {
        ...user,
        attempt,
        late,
        status: "pending",
        points: amount(row.init_point, "init_point"),
        createdAt: now(),
        plan: tournamentPaymentMode(
          {
            key: "match:" + user.agentId + ":" + row.id + ":" + user.userId + ":" + attempt,
            userId: user.userId,
            agentId: user.agentId,
            matchId: Number(row.id),
            gold,
            service,
            total: gold + service,
            currency: row.currency || "CNY",
            ticketId: Number(row.ticket_id || 0),
            ticketCount: amount(row.register_ticket, "register_ticket"),
          },
          row,
          paymentType,
        ),
      };
    });
    const e = await processEntry(id, user.userId);
    await flush(id);
    if (!active(e!))
      throw fail(e!.status === "failed" ? 409 : 503, e!.lastError || "报名未完成，请稍后查询");
    return { registered: true };
  }
  async function unregister(id: unknown, user: MatchRegistrationUser) {
    await registrationTransaction(id, (row, state) => {
      authorized(row, user);
      if (Number(row.state) !== 1 || now() >= Number(row.start_time))
        throw fail(409, "本场已停止退赛");
      const e = state.registrations[user.userId];
      if (e && ["pending", "registered"].includes(e.status)) e.status = "refund_pending";
      notify(row as MatchOrchestrationRow, state as MatchOrchestrationState);
    });
    const e = await processEntry(id, user.userId);
    await flush(id);
    if (e?.status === "refund_pending") throw fail(503, "退赛退款处理中");
    return { registered: false };
  }
  async function reenter(id: unknown, user: MatchRegistrationUser, paymentType = 2) {
    if (![1, 2].includes(paymentType)) throw fail(400, "无效的报名支付方式");
    const row = await runtime.store.getMatch(Number(id));
    if (!row) throw fail(404, "比赛不存在");
    authorized(row, user);
    const live = Number(row.state) === 2 ? await tableRequest(id, "status", row) : null;
    if (!live) throw fail(409, "本场已停止复活");
    if (Number(live.rebuyLimit || 0) !== Number(row.rebuy_time || 0))
      throw fail(503, "游戏服未确认本场复活配置，暂不扣费");
    const key = await registrationTransaction(id, (r, s) => {
      if (s.manualPause?.paused) throw fail(409, "比赛暂停中，暂不可复活");
      authorized(r, user);
      if (live.clock) s.clock = live.clock;
      const e = s.registrations[user.userId];
      if (!e) throw fail(409, "首次参赛请使用报名入口");
      const last = e.reentries?.at(-1);
      if (
        last &&
        (["pending", "registered"].includes(last.status) ||
          (e.status === "playing" && last.status === "admitted"))
      ) {
        return last.plan.key;
      }
      if (!lateRegistrationOpen(r, s.clock, now())) throw fail(409, "本场复活窗口已截止");
      const limit = Number(r.rebuy_time || 0),
        used = (e.reentries || []).filter((x) => x.status === "admitted").length;
      if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 100 || used >= limit)
        throw fail(409, "本场复活次数已用完");
      if (e.status !== "eliminated" || e.points !== 0)
        throw fail(409, "只有已确认淘汰的玩家可以复活");
      if (last?.status === "refund_pending") throw fail(409, "上一笔复活退款尚未完成");
      if ((e.reentries?.length || 0) >= 200) throw fail(409, "本场复活请求已达上限");
      const attempt = Math.max(e.attempt, ...(e.reentries || []).map((x) => x.attempt)) + 1;
      const request: MatchPaymentEntry = {
        userId: e.userId,
        agentId: e.agentId,
        name: e.name,
        avatar: e.avatar,
        attempt,
        late: true,
        reentry: true,
        reentryNumber: used + 1,
        points: amount(r.init_point, "init_point"),
        status: "pending",
        createdAt: now(),
        plan: tournamentPaymentMode(
          { ...e.plan, key: `match:${user.agentId}:${r.id}:${user.userId}:${attempt}` },
          r,
          paymentType,
        ),
      };
      (e.reentries ||= []).push(request);
      return request.plan.key;
    });
    const entry = await processEntry(id, user.userId, key);
    await flush(id);
    if (!(["registered", "admitted"] as readonly unknown[]).includes(entry?.status))
      throw fail(entry?.status === "failed" ? 409 : 503, entry?.lastError || "复活支付尚未确认");
    return { registered: true, reentered: true };
  }
  function cancel(id: unknown, reason = "admin_cancelled") {
    return cancelTournament(id, reason, managementContext());
  }
  function drain(id: unknown): Promise<void> {
    return drainTournamentPayments(id, managementContext());
  }
  function start(id: unknown): Promise<void> {
    return startTournament(id, {
      withMatch,
      now,
      active,
      runtime: runtime as unknown as MatchLifecycleRuntime,
      fail,
      voidRunningMatch,
      drain,
      closeInvalidTables,
      notify,
    });
  }
  function saveSchedule(id: unknown, body: MatchScheduleInput) {
    return saveTournamentSchedule(id, body, {
      amount,
      repo,
      matches: matches as MatchSaveScheduleContext["matches"],
      scheduleSlot,
      now,
      fail,
    });
  }
  async function update(id: unknown, body: Record<string, unknown>) {
    const saved = await withMatch(id, async (row, state) => {
      if (body.agent_id !== undefined && Number(body.agent_id) !== Number(row.agent_id))
        throw fail(403, "不能修改比赛所属代理");
      const locked =
        Number(row.state) >= 2 ||
        Object.values(state.registrations).some(
          (e) => active(e) || e.status === "pending" || e.status === "refund_pending",
        );
      if (body.state !== undefined && Number(body.state) !== Number(row.state))
        throw fail(409, "请使用比赛状态接口");
      if (locked) {
        const allowed = ["championship_name", "consults"];
        if (Object.keys(body).some((k) => !allowed.includes(k)))
          throw fail(409, "已有报名或已开赛，费用、筹码、盲注和奖励结构已锁定");
        for (const k of allowed) if (body[k] !== undefined) row[k] = body[k];
      } else Object.assign(row, await matches.prepare({ ...row, ...body }));
      notify(row, state);
      return row;
    });
    await flush(id);
    return saved;
  }
  async function openRegistration(id: unknown) {
    const saved = await withMatch(id, async (row, state) => {
      if (Number(row.state) !== 0) throw fail(409, "只有草稿比赛可以开放报名");
      if (Number(row.start_time) <= now()) throw fail(409, "比赛开赛时间已过");
      Object.assign(row, await matches.prepare(row), { state: 1 });
      notify(row, state);
      return row;
    });
    await flush(id);
    return saved;
  }
  function syncPause(id: unknown): Promise<void> {
    return syncTournamentPause(id, managementContext());
  }
  function setPause(id: unknown, paused: unknown, actor: MatchManagementActor) {
    return setTournamentPause(id, paused, actor, managementContext());
  }
  function archive(id: unknown, actor: MatchManagementActor) {
    return archiveTournament(id, actor, managementContext());
  }
  function removeDraft(id: unknown) {
    return removeTournamentDraft(id, managementContext());
  }
  async function listAdmin(agentId: number) {
    const rows = [];
    for (const row of await runtime.store.listMatches())
      if (Number(row.agent_id) === agentId) {
        const saved = await repo.readMatch(row.id);
        if (saved && Number(saved.row.agent_id) === agentId)
          rows.push(adminMatch(saved.row, saved.state, now()));
      }
    return rows;
  }
  async function poll(id: unknown) {
    try {
      return await pollChecked(id);
    } catch (error) {
      if ((error as MatchLifecycleError).reason !== "MATCH_INTEGRITY_FAILURE") throw error;
      await invalidate(id, "GAME_INTEGRITY_FAILURE", error);
    }
  }
  function pollChecked(id: unknown): Promise<void> {
    return processTournamentCheckpoint(id, {
      runtime: runtime as unknown as MatchCheckpointContext["runtime"],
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
    });
  }
  function voidRunningMatch(
    row: MatchLifecycleRow,
    state: MatchLifecycleState,
    reason: string,
    message: unknown,
    termination?: TournamentTermination,
  ): boolean {
    return voidTournament(row, state, reason, message, termination, { now, notify });
  }
  function terminate(id: unknown, scope: unknown, reason: unknown) {
    return terminateTournament(id, scope, reason, managementContext());
  }
  function invalidate(id: unknown, reason: string, error: unknown): Promise<boolean> {
    return invalidateTournament(id, reason, error, {
      withMatch,
      voidRunningMatch,
      runtime: runtime as unknown as MatchLifecycleRuntime,
      flush,
      closeInvalidTables,
      drain,
    });
  }
  function closeInvalidTables(id: unknown): Promise<void> {
    return closeInvalidTournamentTables(id, {
      withMatch,
      runtime: runtime as unknown as MatchLifecycleRuntime,
      notify,
      now,
    });
  }
  function tableRequest(
    id: unknown,
    operation: MatchTableOperation,
    row: MatchLifecycleRow,
    ...args: unknown[]
  ) {
    return requestTournamentTable(id, operation, row, args, {
      withMatch,
      runtime: runtime as unknown as MatchLifecycleRuntime,
      invalidate,
      now,
      failureTimeout,
    });
  }
  function awards(id: unknown): Promise<void> {
    return processTournamentAwards(id, {
      withMatch,
      runtime: runtime as unknown as MatchAwardContext["runtime"],
      payments,
      participant,
      validateTournamentFinalRanks,
      fail,
      notify,
    });
  }
  function tick(): Promise<void> {
    return tickTournaments({
      repo,
      runtime: runtime as unknown as MatchTickContext["runtime"],
      scheduleSlot,
      now,
      withMatch,
      notify,
      start,
      syncPause,
      poll,
      drain,
      awards,
      closeInvalidTables,
      flush,
      invalidate,
    });
  }
  async function history(
    user: Pick<MatchRegistrationUser, "userId" | "agentId">,
    query: MatchHistoryInput | null | undefined,
  ): Promise<UserCenterSource> {
    if (
      !query ||
      !(["matches", "match"] as readonly unknown[]).includes(query.kind) ||
      !Number.isFinite(query.startTime) ||
      !Number.isFinite(query.endTime) ||
      (query.startTime as number) > (query.endTime as number) ||
      (query.endTime as number) - (query.startTime as number) > 31 * 86400000
    )
      throw fail(400, "Invalid tournament history query");
    const profile = await runtime.rpc.gateway.getLoginData(user.userId);
    const scope = {
        ...query,
        userId: user.userId,
        agentId: user.agentId,
        currency: (profile.currency as { symbol?: string } | undefined)?.symbol || "CNY",
      },
      records: UserCenterMatchRow[] = [];
    if (runtime.env !== "dev") return runtime.rpc.gateway.getUserCenter(scope);
    for (const row of await runtime.store.listMatches()) {
      if (Number(row.agent_id) !== user.agentId) continue;
      const saved = await repo.readMatch(row.id),
        record =
          saved &&
          userCenterMatch(
            saved.row,
            saved.state as unknown as TournamentDisplayState,
            scope as Pick<
              UserCenterQuery,
              "userId" | "agentId" | "currency" | "startTime" | "endTime" | "kind" | "roomId"
            >,
          );
      if (record) records.push(record);
    }
    records.sort((a, b) => b.startDate - a.startDate || b.id - a.id);
    return query.kind === "match"
      ? { match: records[0] || null }
      : { matches: records, totalScore: records.reduce((n, r) => n + r.net, 0) };
  }
  return {
    identify,
    snapshot,
    history,
    register,
    reenter,
    unregister,
    cancel,
    terminate,
    start,
    tick,
    poll,
    saveSchedule,
    update,
    openRegistration,
    awards,
    setPause,
    archive,
    removeDraft,
    listAdmin,
    listSchedules: () => repo.listSchedules(),
    inspect: (id: unknown) => withMatch(id, (row, state) => ({ row, state })),
    flush,
  };
}
