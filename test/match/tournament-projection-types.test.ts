import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import type { RequestHandler } from "express";
import { historyFixture } from "../fixtures/hot-history.mts";
import {
  tournamentEliminationOrder,
  validateTournamentFinalRanks,
} from "../../shared/tournament-ranking.ts";
import { terminationRequest } from "../../match/src/termination-request.ts";
import type {
  TournamentSnapshotEntry,
  TournamentAdminActor,
  TournamentProjectionState,
  TournamentAdminRuntime,
  TournamentAdminRequest,
} from "../../shared/tournament-projection-types.ts";

test("tournament contracts preserve ranked object identity and reject invalid input without normalizing numeric strings", () => {
  const a = { uid: 10, point: 0, openingPoint: 100, owner: { key: "retained" } },
    b = { uid: 2, point: 0, openingPoint: 100, owner: { key: "second" } };
  const original = [a, b],
    ordered = tournamentEliminationOrder(original);
  const owner: typeof a.owner = ordered[1].owner;
  assert.equal(owner, a.owner);
  assert.equal(ordered[0], b);
  assert.equal(ordered[1], a);
  assert.deepEqual(original, [a, b]);
  const invalid: unknown = [{ uid: "2", point: 0, openingPoint: 100 }];
  assert.throws(() => tournamentEliminationOrder(invalid));
  assert.throws(() => validateTournamentFinalRanks([{ uid: 2, rank: "1" }]));
  const scope = { agentId: 7, kind: "agent", token: "private", extra: { key: "kept" } };
  assert.deepEqual(terminationRequest(scope, "  planned stop  "), {
    reason: "planned stop",
    actor: { agentId: 7, kind: "agent" },
  });
  assert.equal(scope.token, "private");
  const verify = (entry: TournamentSnapshotEntry, actor: TournamentAdminActor): void => {
    // @ts-expect-error Persisted participant points are numeric.
    entry.points = "100";
    // @ts-expect-error Payment display values retain the actual numeric plan.
    entry.plan.gold = "10";
    // @ts-expect-error Operational actors come from authenticated admin kinds.
    actor.kind = "player";
  };
  void verify;
});

test("real projection module replacement reads current registration status while retaining original state and receipt ownership", async () => {
  const hot = historyFixture(
    ["../../shared/tournament-snapshot.ts", "../../match/src/admin-match.ts"].map((file) =>
      fileURLToPath(new URL(file, import.meta.url)),
    ),
  );
  const receipt = { key: "original-charge", paidGold: 100 },
    entry = {
      userId: 11,
      name: "first",
      status: "playing",
      points: 100,
      rank: 1,
      roomId: 91,
      plan: { gold: 100, service: 10, currency: "CNY" },
      receipt,
    };
  const pending = {
    userId: 12,
    name: "second",
    status: "refund_pending",
    plan: { gold: 100, service: 10, currency: "CNY" },
    lastError: "awaiting authority",
  };
  const state: TournamentProjectionState = {
    seq: 4,
    registrations: { 11: entry, 12: pending },
    tables: [{ room_id: 91 }],
    clock: { currentBlindLv: 1, registrationDelayMs: 10 },
    frozenBlinds: [{ min: 5, max: 10 }],
  };
  const row = {
      id: 9,
      state: 2,
      start_time: 100,
      delay_register_time: 120,
      privateMarker: { retained: true },
    },
    registrations = state.registrations,
    tables = state.tables,
    clock = state.clock;
  try {
    hot.write(0);
    const old: typeof import("../../shared/tournament-snapshot.ts") = await hot.load(0, 0),
      oldAdmin: typeof import("../../match/src/admin-match.ts") = await hot.load(1, 0);
    assert.deepEqual(
      old.tournamentSnapshot(row, state).players.map((player) => player.player_id),
      [11],
    );
    assert.equal(oldAdmin.adminMatch(row, state, 200).admin.refundsPending, 1);
    hot.write(1);
    const next: typeof old = await hot.load(0, 1),
      nextAdmin: typeof oldAdmin = await hot.load(1, 1);
    assert.notEqual(old.tournamentSnapshot, next.tournamentSnapshot);
    entry.status = "refunded";
    pending.status = "registered";
    state.seq = 5;
    const current = next.tournamentSnapshot(row, state),
      retained = old.tournamentSnapshot(row, state);
    assert.deepEqual(current, retained);
    assert.deepEqual(
      current.players.map((player) => player.player_id),
      [12],
    );
    assert.equal(current.sequence, 5);
    assert.equal(current.tables, tables);
    assert.equal(current.match.tournament_clock, clock);
    assert.equal(current.match.privateMarker, row.privateMarker);
    assert.equal(nextAdmin.adminMatch(row, state, 200).admin.refundsPending, 0);
    assert.equal(oldAdmin.adminMatch(row, state, 200).admin.refundsCompleted, 1);
    assert.equal(state.registrations, registrations);
    assert.equal(state.registrations?.[11], entry);
    assert.equal(entry.receipt, receipt);
    assert.equal(row.state, 2);
    assert.equal("receipt" in current.players[0], false);
    assert.equal("tournament_clock" in row, false);
  } finally {
    hot.close();
  }
});

test("real admin-scope replacement keeps an accepted HTTP request scope while new requests use the new configured agent key", async () => {
  const hot = historyFixture([
    fileURLToPath(new URL("../../match/src/admin-scope.ts", import.meta.url)),
  ]);
  const config = { admin_agents: [{ agent_id: 7, token: "first-agent-key" }] },
    runtime: TournamentAdminRuntime = { env: "prod", config };
  let active!: RequestHandler,
    release!: () => void,
    accepted!: () => void,
    calls = 0;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    entered = new Promise<void>((resolve) => {
      accepted = resolve;
    });
  const app = express();
  app.use((req, res, next) => active(req, res, next));
  app.get("/matches", async (req, res) => {
    calls++;
    const scope = (req as TournamentAdminRequest).adminScope;
    if (req.get("X-Wait")) {
      accepted();
      await gate;
    }
    res.json(scope);
  });
  app.use(
    (error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) =>
      res.status((error as { status?: number }).status || 500).json({ denied: true }),
  );
  const server = http.createServer(app);
  try {
    hot.write(0);
    const old: typeof import("../../match/src/admin-scope.ts") = await hot.load(0, 0);
    active = old.createAdminScope(runtime);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const pending = fetch(origin + "/matches", {
      headers: { "X-Admin-Token": "first-agent-key", "X-Wait": "1" },
    });
    await entered;
    config.admin_agents = [{ agent_id: 8, token: "second-agent-key" }];
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createAdminScope, next.createAdminScope);
    active = next.createAdminScope(runtime);
    const current = await fetch(origin + "/matches", {
      headers: { "X-Admin-Token": "second-agent-key" },
    });
    assert.equal(current.status, 200);
    assert.deepEqual(await current.json(), { agentId: 8, kind: "agent" });
    assert.equal(
      (await fetch(origin + "/matches", { headers: { "X-Admin-Token": "first-agent-key" } }))
        .status,
      403,
    );
    release();
    const original = await pending;
    assert.equal(original.status, 200);
    assert.deepEqual(await original.json(), { agentId: 7, kind: "agent" });
    assert.equal(calls, 2);
  } finally {
    release();
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    hot.close();
  }
});
