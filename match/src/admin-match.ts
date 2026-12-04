import { lateRegistrationOpen } from "../../shared/tournament-registration.ts";
import type {
  TournamentProjectionRow,
  TournamentProjectionState,
  TournamentAdminEntry,
} from "../../shared/tournament-projection-types.ts";
import type { MatchManagementContext, MatchManagementActor } from "./management-types.ts";

// A read-only projection; financial receipts stay in the existing runtime record.
export function adminMatch<T extends TournamentProjectionRow>(
  row: T,
  state: TournamentProjectionState<TournamentAdminEntry> = {},
  at = Date.now(),
) {
  const clock = state.clock || {},
    entries = Object.values(state.registrations || {});
  const payments = entries.flatMap((e) => [e, ...(e.reentries || [])]),
    prizes = state.prizes || [];
  const late = lateRegistrationOpen(row, clock, at),
    seconds = Number(row.delay_register_time || 0);
  return {
    ...row,
    tournament_clock: clock,
    admin: {
      serverNow: at,
      lateOpen: late,
      lateLevel: Number(row.delay_register_level || 0),
      lateDeadline:
        seconds > 0
          ? Number(row.start_time) + seconds * 1000 + Number(clock.registrationDelayMs || 0)
          : 0,
      pause: state.manualPause || null,
      archived: Boolean(state.archived),
      locked:
        Number(row.state) >= 2 ||
        payments.some((e) =>
          (["registered", "playing", "pending", "refund_pending"] as readonly unknown[]).includes(
            e.status,
          ),
        ),
      invalidated: state.invalidated || null,
      cancelReason: state.cancelReason || "",
      refundsPending: payments.filter((e) => e.status === "refund_pending").length,
      refundsCompleted: payments.filter((e) => e.status === "refunded").length,
      paymentsPending: payments.filter((e) => e.status === "pending").length,
      prizesPending: prizes.filter((e) => e.status !== "paid").length,
      prizesPaid: prizes.filter((e) => e.status === "paid").length,
      errors: [...payments, ...prizes]
        .filter((e) => e.lastError)
        .map((e) => ({
          userId: e.userId || e.plan?.userId,
          status: e.status,
          message: e.lastError,
        }))
        .slice(0, 100),
    },
  };
}

export async function cancelTournament(
  id: unknown,
  reason: string,
  context: MatchManagementContext,
) {
  const { withMatch, now, fail, notify, drain, runtime } = context;
  await withMatch(id, (row, state) => {
    if (Number(row.state) === 4) return;
    if (![0, 1, 4].includes(Number(row.state))) throw fail(409, "进行中的比赛不能按赛前退款取消");
    row.state = 4;
    row.end_time = now();
    state.cancelReason = reason;
    for (const e of Object.values(state.registrations))
      if (["registered", "pending"].includes(e.status)) e.status = "refund_pending";
    notify(row, state);
  });
  await drain(id);
  return runtime.store.getMatch(Number(id));
}

export async function drainTournamentPayments(id: unknown, context: MatchManagementContext) {
  const { withMatch, entryPayments, processEntry, flush } = context;
  const users = await withMatch(id, (_r, s) =>
    Object.values(s.registrations)
      .flatMap(entryPayments)
      .filter((e) => ["pending", "refund_pending"].includes(e.status))
      .map((e) => ({ uid: e.userId, key: e.plan.key })),
  );
  for (const { uid, key } of users) await processEntry(id, uid, key);
  await flush(id);
}

export async function syncTournamentPause(id: unknown, context: MatchManagementContext) {
  const { withMatch, runtime, fail, tableRequest, notify, flush } = context;
  const command = await withMatch(id, (row, state) =>
    Number(row.state) === 2 &&
    state.manualPause &&
    state.manualPause.ackVersion !== state.manualPause.version
      ? {
          row,
          version: state.manualPause.version,
          paused: state.manualPause.paused,
          gameServerInstanceId: state.gameServerInstanceId,
        }
      : null,
  );
  if (!command) return;
  if (!runtime.tournamentTables?.pause) throw fail(503, "游戏服尚不支持人工暂停");
  const result = await tableRequest(id, "pause", command.row, {
    paused: command.paused,
    pauseVersion: command.version,
  });
  if (!result) return;
  if (
    !result?.clock ||
    result.clock.pauseVersion !== command.version ||
    Boolean(result.clock.pauseRequested) !== command.paused
  )
    throw fail(503, "游戏服暂停回执不匹配");
  await withMatch(id, (row, state) => {
    if (Number(row.state) !== 2 || state.manualPause?.version !== command.version) return;
    state.manualPause!.ackVersion = command.version;
    state.clock = result.clock;
    notify(row, state);
  });
  await flush(id);
}

export async function setTournamentPause(
  id: unknown,
  paused: unknown,
  actor: MatchManagementActor,
  context: MatchManagementContext,
) {
  const { withMatch, fail, now, notify, flush, syncPause, adminMatch } = context;
  if (typeof paused !== "boolean") throw fail(400, "paused 必须为布尔值");
  await withMatch(id, (row, state) => {
    if (Number(row.state) !== 2 || state.invalidated)
      throw fail(409, "只有进行中的比赛可以暂停或恢复");
    if (
      state.manualPause?.paused === paused &&
      (state.manualPause.ackVersion !== state.manualPause.version ||
        !(paused === false && state.clock?.pauseRequested))
    )
      return;
    state.manualPause = {
      paused,
      version: Math.max(state.manualPause?.version || 0, state.clock?.pauseVersion || 0) + 1,
      at: now(),
      actor: { agentId: actor.agentId, kind: actor.kind },
    };
    state.pauseHistory = [...(state.pauseHistory || []), state.manualPause].slice(-100);
    if (paused) {
      state.clock ||= {};
      state.clock.pauseRequested = true;
    }
    notify(row, state);
  });
  await flush(id);
  await syncPause(id);
  return withMatch(id, (row, state) => adminMatch(row, state, now()));
}

export async function archiveTournament(
  id: unknown,
  actor: MatchManagementActor,
  context: MatchManagementContext,
) {
  const { withMatch, fail, now, notify, flush, adminMatch } = context;
  const saved = await withMatch(id, (row, state) => {
    if (![3, 4].includes(Number(row.state))) throw fail(409, "请先结束或取消比赛，再归档");
    state.archived ||= { at: now(), actor: { agentId: actor.agentId, kind: actor.kind } };
    notify(row, state);
    return adminMatch(row, state, now());
  });
  await flush(id);
  return saved;
}

export async function removeTournamentDraft(id: unknown, context: MatchManagementContext) {
  const { withMatch, fail, runtime } = context;
  // The storage implementation repeats all checks atomically at deletion.
  await withMatch(id, (row, state) => {
    if (
      Number(row.state) !== 0 ||
      Object.keys(state.registrations || {}).length ||
      state.tables?.length ||
      state.prizes?.length
    )
      throw fail(409, "只有没有报名和资金记录的草稿可以删除");
  });
  if (typeof runtime.store.deleteMatch !== "function") throw fail(503, "后端草稿删除接口尚未发布");
  const row = await runtime.store.deleteMatch(id);
  if (!row) throw fail(404, "比赛不存在");
  await runtime.bus.publish(
    "match",
    JSON.stringify({ event: "match_delete", data: JSON.stringify({ id }) }),
  );
  return { id, deleted: true };
}

export async function terminateTournament(
  id: unknown,
  scope: unknown,
  reason: unknown,
  context: MatchManagementContext,
) {
  const {
    terminationRequest,
    withMatch,
    authorized,
    fail,
    voidRunningMatch,
    closeInvalidTables,
    drain,
    entryPayments,
  } = context;
  const request = terminationRequest(scope, reason);
  await withMatch(id, (row, state) => {
    authorized(row, { agentId: request.actor.agentId });
    if (Number(row.state) === 4 && state.termination) {
      if (state.termination!.reason !== request.reason)
        throw fail(409, "本场已终止，原操作原因不可覆盖");
      return;
    }
    if (Number(row.state) !== 2 || state.invalidated)
      throw fail(409, "只有进行中的比赛可以强制终止");
    if (state.prizes?.some((p) => p.status === "paid"))
      throw fail(409, "本场已有已付奖励，不能按在局作废处理");
    voidRunningMatch(row, state, "ADMIN_TERMINATED", request.reason, request);
  });
  // The terminal decision is durable before touching the game process or
  // wallet. Both cleanup and original refunds remain retryable after errors.
  await closeInvalidTables(id);
  await drain(id);
  return withMatch(id, (row, state) => ({
    ...row,
    terminated: true,
    terminationReason: state.termination!.reason,
    terminationAt: state.termination!.at,
    refundsPending: Object.values(state.registrations)
      .flatMap(entryPayments)
      .filter((e) => e.status === "refund_pending").length,
    tableCleanupPending: !state.tablesReleased,
  }));
}
