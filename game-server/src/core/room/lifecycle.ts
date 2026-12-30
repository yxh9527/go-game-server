import type {
  RoomTickContext,
  TickRuntime,
  TickTable,
  TickResult,
  ExpiryTable,
  ExpirySession,
  ExpiryClosure,
  RoomExpiryContext,
  RoomLifecycle,
  RoomPerson,
  RoomClosure,
  RoomClosurePayout,
} from "./types";
import type { RoomState, FaultRoom } from "../../../../shared/types";
import type { TableContext } from "../game-types";
const finiteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
// Cash-table capacity and lifetime policy. The creation clock belongs to the room.
export const ROOM_LIFETIME_MS = 8 * 60 * 60 * 1000;
export const ROOM_LIFETIME_SECONDS = ROOM_LIFETIME_MS / 1000;
export const EMPTY_ROOM_SETTLED_HANDS = 3;
export const OCCUPANCY_THRESHOLD = 0.8;
export const EXPANSION_RATIO = 0.05;

export function initializeLifetime<T extends RoomLifecycle>(
  table: T,
  now = Date.now(),
): T & { createdAt: number; expiresAt: number } {
  if (!finiteNumber(table.createdAt)) {
    table.createdAt = finiteNumber(table.roomFeatures?.startedAt)
      ? table.roomFeatures.startedAt
      : now;
  }
  table.expiresAt = table.createdAt + ROOM_LIFETIME_MS;
  // Both dates have been initialized on the original resident object above.
  return table as T & { createdAt: number; expiresAt: number };
}

export function isExpired(table: RoomLifecycle, now = Date.now()): boolean {
  // Competition lifetime belongs to match, never to the eight-hour cash pool.
  if (Number(table.roomType) === 101) return table.closing === true;
  const timed = initializeLifetime(table, now);
  return table.closing === true || now >= timed.expiresAt;
}

export function remainingSeconds(table: RoomLifecycle, now = Date.now()): number {
  const timed = initializeLifetime(table, now);
  return Math.max(0, Math.ceil((timed.expiresAt - now) / 1000));
}

export function hasHumanPresence(table: RoomLifecycle): boolean {
  return (
    (table.members || []).some((member) => !member.bot && !member.pendingDeparture && !member.disconnected) ||
    (table.observers || []).some((member) => !member.bot)
  );
}

// Only gameplay clocks pause. Expiry, ranking and wallet persistence use real time.
export function syncActivity(table: RoomLifecycle, now = Date.now()): boolean {
  if (table.kind !== "normal" || Number(table.roomType) === 101) return true;
  if (table.closing) return false;
  const hasHuman = hasHumanPresence(table);
  const completed = table.roomFeatures?.totalHands || 0;
  // Never-started reserves wait for their first real visitor.
  if (table.humanPresenceSeen === undefined) {
    table.humanPresenceSeen =
      hasHuman || completed > 0 || (table.currentInning ?? 0) > 0 || Boolean(table.robotTraffic);
  }
  if (hasHuman) {
    table.humanPresenceSeen = true;
    delete table.emptySinceHands;
  } else if (table.humanPresenceSeen && !finiteNumber(table.emptySinceHands)) {
    table.emptySinceHands = completed;
  }
  const finishedEmptyRun =
    finiteNumber(table.emptySinceHands) &&
    completed - table.emptySinceHands >= EMPTY_ROOM_SETTLED_HANDS;
  if (
    !hasHuman &&
    (!table.humanPresenceSeen || (finishedEmptyRun && table.phase !== "playing" && !table.hand))
  ) {
    if (!finiteNumber(table.suspendedAt)) table.suspendedAt = now;
    return false;
  }
  if (finiteNumber(table.suspendedAt)) {
    const elapsed = Math.max(0, now - table.suspendedAt);
    const shift = (target: object | null | undefined, keys: readonly string[]): void => {
      if (!target) return;
      for (const key of keys) {
        const clocks = target as Record<string, unknown>,
          value = clocks[key];
        if (finiteNumber(value) && value > 0) clocks[key] = value + elapsed;
      }
    };
    shift(table, ["startAt"]);
    shift(table.hand, ["deadline", "botActAt"]);
    shift(table.robotTraffic, ["nextCheckAt"]);
    for (const profile of table.robotTraffic?.profiles.values() || []) {
      shift(profile, ["seatedAt", "waitingAt", "canSitAt", "carryAt"]);
    }
    for (const member of table.members || []) {
      if (member.bot) shift(member, ["carryDeadline"]);
    }
    delete table.suspendedAt;
  }
  return true;
}

export function noteDeparture(
  table: RoomLifecycle,
  person: { bot?: boolean } | null | undefined,
  completedBeforeLeave: number,
  now = Date.now(),
): boolean {
  if (
    table.kind === "normal" &&
    Number(table.roomType) !== 101 &&
    person &&
    !person.bot &&
    !hasHumanPresence(table)
  ) {
    table.humanPresenceSeen = true;
    // Leaving can fold the last human and settle the current hand. That
    // settlement is the first of the three, not a reason to reset the count.
    table.emptySinceHands = completedBeforeLeave;
  }
  return syncActivity(table, now);
}

export function capacityGroupKey(table: RoomLifecycle): string {
  return JSON.stringify([
    Number(table.agentId) || 0,
    table.gameId,
    Number(table.roomType),
    Number(table.cfg?.game_room_config_id) || Math.floor(Number(table.roomId) / 10000),
    Number(table.playMode ?? table.cfg?.play_mode) || 0,
  ]);
}

export function capacitySnapshot<T extends RoomLifecycle>(
  tables: readonly T[],
  capacityOf: (table: T) => unknown,
) {
  let seats = 0;
  let occupied = 0;
  let fullRooms = 0;
  for (const table of tables) {
    const capacity = Math.max(0, Math.floor(Number(capacityOf(table)) || 0));
    seats += capacity;
    const positions = new Set(
      (table.members || [])
        .filter(
          (member) =>
            typeof member.pos === "number" &&
            Number.isInteger(member.pos) &&
            member.pos >= 0 &&
            member.pos < capacity,
        )
        .map((member) => member.pos),
    );
    occupied += positions.size;
    if (capacity > 0 && positions.size === capacity) fullRooms += 1;
  }
  return {
    rooms: tables.length,
    fullRooms,
    seats,
    occupied,
    occupancy: tables.length ? fullRooms / tables.length : 0,
  };
}

export function expansionCount<T extends RoomLifecycle>(
  tables: readonly T[],
  capacityOf: (table: T) => unknown,
): number {
  const stats = capacitySnapshot(tables, capacityOf);
  return stats.rooms > 0 && stats.fullRooms * 100 >= stats.rooms * 80
    ? Math.max(1, Math.ceil(stats.rooms * EXPANSION_RATIO))
    : 0;
}

export function prepareClosure(table: RoomLifecycle, now = Date.now()): RoomClosure {
  if (table.closure) return table.closure;
  if (table.phase === "playing" && table.hand)
    throw new Error("An active hand must settle before room closure");
  const payouts = new Map<number, RoomClosurePayout>();
  const add = (member: RoomPerson, value: unknown): void => {
    if (member.bot) return;
    const uid = Number(member.uid);
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount < 0) throw new Error("Invalid room closure balance");
    if (!payouts.has(uid)) payouts.set(uid, { uid, amount: 0, credited: false, persisted: false });
    payouts.get(uid)!.amount += amount;
  };
  for (const member of table.members || []) add(member, member.point ?? 0);
  table.closing = true;
  table.phase = "closed";
  table.startAt = 0;
  table.closure = { closedAt: now, payouts };
  return table.closure;
}

export function createRoomExpiry({
  runtime,
  lifecycle,
  features,
  sessions,
  cashWallet,
  hasCarry,
  PUSH,
  pushPoint,
  send,
  logGameServerFault,
}: RoomExpiryContext) {
  function expireRoom(table: ExpiryTable, now = Date.now()) {
    if (table.phase === "playing") return Promise.resolve();
    if (table.closureTask) return table.closureTask;
    const closure = lifecycle.prepareClosure(table, now) as ExpiryClosure;
    if (!closure.sessions) {
      closure.sessions = [...runtime.registry.sessions].filter(
        ([, session]) =>
          session.inRoom !== false &&
          Number(session.roomId) === Number(table.roomId) &&
          Number(session.agentId || 0) === Number(table.agentId || 0) &&
          String(session.gameId || table.gameId) === String(table.gameId),
      );
      for (const [, session] of closure.sessions!) {
        session.inRoom = false;
        session.roomClosing = true;
      }
    }
    const task = (async () => {
      for (const [, session] of closure.sessions!) await sessions.updateRoom(session, table);
      for (const payout of closure.payouts.values()) {
        if (!payout.session) {
          payout.session =
            table.members.find((m) => m.uid === payout.uid)?.departureSession ||
            closure.sessions!.find(([, session]) => Number(session.userId) === payout.uid)?.[1] ||
            [...runtime.registry.sessions.values()].find(
              (session: ExpirySession) =>
                Number(session.userId) === payout.uid &&
                Number(session.agentId || 0) === Number(table.agentId || 0),
            );
          if (!payout.session) {
            const session = { userId: payout.uid, agentId: table.agentId, wallet: 0 };
            await runtime.wallet.load(session);
            payout.session = session;
          }
        }
        if (!payout.credited) {
          const member = table.members.find((item) => Number(item.uid) === payout.uid);
          const result = (
            hasCarry(member)
              ? (cashWallet.releaseCarry(payout.session, member), { ok: true })
              : runtime.wallet.credit
                ? await runtime.wallet.credit(payout.session, payout.amount, { operation: payout })
                : ((payout.session.wallet! += payout.amount), { ok: true })
          ) as { ok?: unknown } | null | undefined;
          if (result?.ok === false) throw new Error("Room refund rejected");
          payout.credited = true;
          if (member) features.recordCarryOut(table, member, payout.amount);
        }
        if (!payout.persisted) {
          await runtime.wallet.persist(payout.session);
          payout.persisted = true;
        }
      }
      for (const [socket, session] of closure.sessions!) {
        const payout = closure.payouts.get(Number(session.userId));
        if (payout) session.wallet = payout.session!.wallet;
        pushPoint(socket, session);
        send(socket, PUSH.ROOM_DISSMISS, { roomId: table.roomId });
        session.roomClosing = false;
      }
      // Clear only after every refund is recorded. Failures retain a retryable
      // closed table; no new hand or player action can change its balances.
      table.members = [];
      table.observers = [];
      table.hand = null;
      table.history = [];
      table.playerPanelHands?.clear();
      table.playerPanelBots?.clear();
      table.fairCodes?.clear();
      table.roomFeatures?.players.clear();
      delete table.roomFeatures;
      table.robotTraffic?.profiles.clear();
      delete table.robotTraffic;
      delete table.suspendedAt;
      delete table.emptySinceHands;
      delete table.humanPresenceSeen;
      if (runtime.registry.getTable(table.roomId, table.agentId, table.gameId) === table) {
        runtime.registry.removeTable(table.roomId, table.agentId, table.gameId);
      }
    })();
    table.closureTask = task;
    task
      .catch((error: unknown) =>
        logGameServerFault(runtime, error, { event: "room-expiry-cash-out-failed", table }),
      )
      .finally(() => {
        delete table.closureTask;
      });
    return task;
  }
  return { expireRoom };
}

export function createRoomTick({
  runtime: rawRuntime,
  tournament,
  userCenter,
  smartBet,
  sessions,
  leaveTaskStatus,
  finishPendingLeave,
  leaveTable,
  gameOf,
  gameReleases,
  tableIo,
  lifecycle,
  fair,
  cashWallet,
  playerPanel,
  expireRoom,
  pool,
  logGameServerFault,
}: RoomTickContext) {
  const runtime = rawRuntime as unknown as TickRuntime;
  function tick(onlyTable?: TickTable): TickResult {
    if (!onlyTable) {
      tournament.tick();
      void userCenter.flush();
      void smartBet.flush();
      // Lease liveness is independent of a slow wallet batch, but overlapping
      // renewals must not pile up either. Never renew every user per table.
      if (runtime.bus?.gameSessions && !runtime.sessionRenewTask) {
        const renewal = sessions
          .renewAll()
          .catch((error: unknown) =>
            runtime.log.error(
              "game session lease renewal failed",
              (error as { message?: unknown }).message,
            ),
          );
        runtime.sessionRenewTask = renewal;
        const done = () => {
          if (runtime.sessionRenewTask === renewal) delete runtime.sessionRenewTask;
        };
        renewal.then(done, done);
      }
    }
    if (runtime.wallet.authoritative && !runtime.wallet.managed()) {
      if (runtime.cashTickTask) return runtime.cashTickTask;
      const batch = Promise.allSettled(
        [...runtime.registry.tables.values()].map((table: TickTable) =>
          runtime.wallet
            .run(() => tick(table), rawRuntime)
            .catch((error: unknown) => {
              logGameServerFault(rawRuntime, error, {
                event: "cash-tick-failed",
                table: table as unknown as FaultRoom,
              });
              throw error;
            }),
        ),
      );
      runtime.cashTickTask = batch;
      const done = () => {
        if (runtime.cashTickTask === batch) delete runtime.cashTickTask;
      };
      batch.then(done, done);
      return batch;
    }
    const closing: unknown[] = [];
    let pendingLeaves: Set<object> | undefined;
    for (const [ws, session] of runtime.registry.sessions) {
      if (!session.roomLeave) continue;
      const table = session.roomLeave.table;
      if (onlyTable && table !== onlyTable) continue;
      if (gameReleases) (pendingLeaves ??= new Set()).add(table);
      if (session.leaveTask) {
        const status = leaveTaskStatus.get(session.leaveTask);
        if (status?.settled) delete session.leaveTask;
        else {
          // Observe an unknown legacy/restored tail once. Do not make the
          // resident tick await it or attach another waiter on every tick.
          if (!status)
            void finishPendingLeave(session).catch((error: unknown) =>
              runtime.log?.error?.(
                "original room leave failed",
                (error as { message?: unknown }).message,
              ),
            );
          continue;
        }
      }
      closing.push(
        leaveTable(ws, session, table, gameOf(table.roomType, table))
          .then(() => {
            if (ws.readyState !== 1) runtime.registry.drop(ws);
          })
          .catch((error: unknown) =>
            logGameServerFault(rawRuntime, error, {
              event: "room-cash-out-failed",
              session,
              table: table as unknown as FaultRoom,
            }),
          ),
      );
    }
    for (const table of [...runtime.registry.tables.values()]) {
      if (onlyTable && table !== onlyTable) continue;
      if (table.mtt?.fault) continue;
      try {
        if (runtime.gameServerDraining && table.kind === "normal" && !table.mtt)
          table.expiresAt = Math.min(table.expiresAt || Date.now(), Date.now());
        const previous = gameOf(table.roomType, table);
        const context: TableContext<RoomState> = {
          runtime: rawRuntime,
          io: tableIo(table as unknown as RoomState),
          table: table as unknown as RoomState,
        };
        const currentTable = () =>
          runtime.registry.getTable(table.roomId, table.agentId, table.gameId) === table;
        // Keep accepted hands settling, but stop adding new reporting work if
        // data-center has not durably acknowledged the existing backlog.
        if (runtime.env === "prod" && table.fairPersistence?.pending.size) {
          void fair.flushFairProof(table as unknown as import("../fair/types").FairTable);
          continue;
        }
        try {
          cashWallet.guardCashTable(table as import("../../wallet/types").CarryTable);
        } catch (error) {
          logGameServerFault(rawRuntime, error, {
            event: "cash-table-paused",
            table: table as unknown as FaultRoom,
          });
          continue;
        }
        const admission = previous?.afterRound?.(context);
        if (admission) {
          closing.push(admission);
          continue;
        }
        if (table.kind === "normal" && lifecycle.isExpired(table) && table.phase !== "playing") {
          closing.push(expireRoom(table as unknown as RoomState));
          continue;
        }
        if (
          runtime.env === "prod" &&
          ((runtime.userCenterState?.outgoing.size as number) || 0) +
            ((runtime.userCenterState?.roomOutgoing?.size as number) || 0) >=
            50000 &&
          table.kind === "normal" &&
          !table.hand
        )
          continue;
        const game = gameReleases && !pendingLeaves?.has(table)
          ? gameReleases.atBoundary(context.table, Date.now())
          : previous;
        if (table.kind === "normal" && table.phase === "playing" && gameReleases?.pending(context.table)) {
          // Blackjack can re-enter the seat tick from inside its settlement.
          // Adopt on the next transaction, after the old payout commits.
          context.deferReleaseStart = true;
        }
        if (game) {
          if (table.smartTasks?.size) {
            closing.push(
              (async () => {
                const placed = await smartBet.tick(table as unknown as RoomState);
                // The wallet submits staged bets only after this action returns. Let the
                // next tick advance the clock, after every receipt in this batch commits.
                if (placed && runtime.wallet.authoritative) return;
                if (!currentTable()) return;
                await game.tick(context);
                if (!currentTable()) return;
                playerPanel.syncRoomBots(
                  table as unknown as import("../history/player-panel-types").PanelServiceTable,
                );
                await game.afterRound?.(context);
                if (currentTable() && table.retired)
                  runtime.registry.removeTable(table.roomId, table.agentId, table.gameId);
              })(),
            );
            continue;
          }
          const ticking = game.tick(context);
          if ((ticking as PromiseLike<unknown> | undefined)?.then) {
            closing.push(
              Promise.resolve(ticking).then(
                async () => {
                  if (!currentTable()) return;
                  playerPanel.syncRoomBots(
                    table as unknown as import("../history/player-panel-types").PanelServiceTable,
                  );
                  const settled = game.afterRound?.(context);
                  if (settled) {
                    await settled;
                    return;
                  }
                  if (
                    table.kind === "normal" &&
                    lifecycle.isExpired(table) &&
                    table.phase !== "playing"
                  )
                    await expireRoom(table as unknown as RoomState);
                  if (currentTable() && table.kind !== "normal" && table.retired)
                    runtime.registry.removeTable(table.roomId, table.agentId, table.gameId);
                },
                (error: unknown) => {
                  logGameServerFault(rawRuntime, error, {
                    event: "game-tick-failed",
                    table: table as unknown as FaultRoom,
                  });
                  if (runtime.wallet.authoritative) throw error;
                },
              ),
            );
            continue;
          }
          playerPanel.syncRoomBots(
            table as unknown as import("../history/player-panel-types").PanelServiceTable,
          );
          const settled = game.afterRound?.(context);
          if (settled) {
            closing.push(settled);
            continue;
          }
        }
        if (table.kind === "normal" && lifecycle.isExpired(table) && table.phase !== "playing") {
          closing.push(expireRoom(table as unknown as RoomState));
        }
        if (table.kind !== "normal" && table.retired)
          runtime.registry.removeTable(table.roomId, table.agentId, table.gameId);
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
          gameTable: table,
        });
      }
    }
    pool.expand();
    return Promise.allSettled(closing).then((results) => {
      if (runtime.wallet.authoritative) {
        const rejected = results.find((result) => result.status === "rejected");
        if (rejected) throw rejected.reason;
      }
      return results;
    });
  }

  return { tick };
}
