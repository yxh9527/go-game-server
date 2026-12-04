import assert from "node:assert/strict";
import test from "node:test";
import { createTournamentControl } from "../../../game-server/src/core/tournament.ts";
import type {
  TournamentGame,
  TournamentGameIoOf,
  TournamentGameRuntime,
  TournamentGameMatch,
  TournamentDevPayment,
  TournamentDevSecret,
} from "../../../game-server/src/core/tournament-types.ts";
import { tournamentRuntime, tournamentFixture } from "../../fixtures/hot-tournament.mts";
import { signControl } from "../../../shared/tournament-control.ts";
import * as devWallet from "../../../cache/match/wallet.ts";
import * as devSecret from "../../../cache/match/control.ts";

type Controller = Awaited<ReturnType<typeof createTournamentControl>>;
async function call(control: Controller, secret: string, payload: unknown) {
  let reply!: { code: number; data?: unknown; reason?: unknown; error?: string };
  await control.handle(
    {
      readyState: 1,
      send(raw) {
        reply = JSON.parse(raw) as typeof reply;
      },
    },
    signControl(secret, payload),
  );
  return reply;
}
const runtimeView = (x: ReturnType<typeof tournamentRuntime>) =>
  x.runtime as unknown as TournamentGameRuntime;
const gameOf = (x: ReturnType<typeof tournamentRuntime>) => () =>
  x.game as unknown as TournamentGame;
const ioOf = (x: ReturnType<typeof tournamentRuntime>) => x.io as TournamentGameIoOf;
const payload = (action: string, more: Record<string, unknown> = {}) => ({
  action,
  agentId: 7,
  matchId: 99,
  ...more,
});

test("tournament contracts expose resident numeric progress and actual development capabilities without trusting arbitrary request JSON", async () => {
  const wallet: TournamentDevPayment = devWallet,
    secret: TournamentDevSecret = devSecret;
  assert.equal(typeof wallet.createDevTournamentWallet, "function");
  assert.equal(typeof secret.devControlSecret, "string");
  const x = tournamentRuntime();
  try {
    const control = await createTournamentControl(x.runtime, gameOf(x), ioOf(x)),
      response = await call(control, x.secret, x.start());
    assert.equal(response.code, 200);
    const match: TournamentGameMatch = runtimeView(x).tournamentRooms!.matches.get("7:99")!,
      revision: number = match.revision;
    assert.equal(revision, 0);
    assert.equal(match.tables[0].members[0].point, 100);
    const view = control.snapshot(match);
    assert.equal(view.players[0].point, 100);
    assert.equal(view.reportingPending, false);
    const verify = () => {
      // @ts-expect-error Resident checkpoint progress remains numeric.
      match.revision = "1";
      // @ts-expect-error Registry-owned tournament members cannot receive arbitrary chip strings.
      match.tables[0].members[0].point = "100";
      // @ts-expect-error Concrete game lookup must provide its original table factory.
      createTournamentControl(x.runtime, () => ({ id: "fake" }), ioOf(x));
    };
    void verify;
  } finally {
    x.close();
  }
});

test("faulted matches reject snapshots and invalidation preserves the tombstone across real module replacement", async () => {
  const x = tournamentRuntime(),
    hot = tournamentFixture();
  try {
    hot.write(0);
    const old: typeof import("../../../game-server/src/core/tournament.ts") = await hot.load(
        "core/tournament.ts",
        0,
      ),
      first = await old.createTournamentControl(x.runtime, gameOf(x), ioOf(x));
    assert.equal((await call(first, x.secret, x.start())).code, 200);
    const owner = runtimeView(x).tournamentRooms!,
      match = owner.matches.get("7:99")!,
      table = match.tables[0];
    table.mtt.fault = { event: "original-failure" };
    const fault = await call(first, x.secret, payload("status"));
    assert.equal(fault.code, 503);
    assert.equal(fault.reason, "MATCH_STATE_LOST");
    assert.equal(owner.matches.get("7:99"), match);
    assert.equal((await call(first, x.secret, payload("invalidate"))).code, 200);
    const tombstone = owner.tombstones!.get("7:99");
    assert.ok(tombstone);
    assert.equal(owner.matches.size, 0);
    assert.equal(x.runtime.registry!.tables.size, 0);
    hot.write(1);
    const module: typeof import("../../../game-server/src/core/tournament.ts") = await hot.load(
        "core/tournament.ts",
        1,
      ),
      next = await module.createTournamentControl(x.runtime, gameOf(x), ioOf(x));
    const late = await call(next, x.secret, {
      ...x.start(),
      players: [
        { uid: 44, point: 100 },
        { uid: 45, point: 100 },
      ],
    });
    assert.equal(late.code, 409);
    assert.equal(late.reason, "MATCH_STATE_LOST");
    assert.equal(runtimeView(x).tournamentRooms, owner);
    assert.equal(owner.tombstones!.get("7:99"), tombstone);
    assert.equal(x.runtime.registry!.tables.size, 0);
  } finally {
    x.close();
    hot.close();
  }
});

test("distributed checkpoint prepare and commit survive controller replacement and moves are sent only on the original release once", async () => {
  const x = tournamentRuntime(),
    hot = tournamentFixture();
  try {
    const start = x.start(),
      config = { ...start.config, distributed: true },
      tables = [
        { room_id: 81000001, room_index: 1, gameServerId: "game-server-1", players: start.players },
      ];
    hot.write(0);
    const old: typeof import("../../../game-server/src/core/tournament.ts") = await hot.load(
        "core/tournament.ts",
        0,
      ),
      first = await old.createTournamentControl(x.runtime, gameOf(x), ioOf(x));
    assert.equal(
      (
        await call(
          first,
          x.secret,
          payload("distributed-start", { config, roster: [42, 43], tables, controlVersion: 1 }),
        )
      ).code,
      200,
    );
    const owner = runtimeView(x).tournamentRooms!,
      match = owner.matches.get("7:99")!,
      table = match.tables[0],
      clock = match.clock;
    const checkpoint = {
      version: 1,
      digest: "original-checkpoint",
      roster: [42, 43],
      reentries: {},
      tables: [
        { ...tables[0], players: [{ uid: 43, point: 100 }] },
        {
          room_id: 81000002,
          room_index: 2,
          gameServerId: "another-node",
          players: [{ uid: 42, point: 100 }],
        },
      ],
    };
    assert.equal(
      (
        await call(
          first,
          x.secret,
          payload("distributed-prepare", { checkpoint, controlVersion: 1 }),
        )
      ).code,
      200,
    );
    assert.equal(match.revision, 0);
    assert.equal(match.preparedDigest, checkpoint.digest);
    hot.write(1);
    const module: typeof import("../../../game-server/src/core/tournament.ts") = await hot.load(
        "core/tournament.ts",
        1,
      ),
      next = await module.createTournamentControl(x.runtime, gameOf(x), ioOf(x));
    assert.equal(
      (await call(next, x.secret, payload("distributed-commit", { checkpoint, controlVersion: 2 })))
        .code,
      200,
    );
    assert.equal(match.revision, 1);
    assert.equal(match.tables[0], table);
    assert.equal(match.clock, clock);
    assert.deepEqual(
      table.members.map((member) => member.uid),
      [43],
    );
    assert.equal(x.events.filter((event) => event.id === 20004).length, 0);
    const release = payload("distributed-release", { checkpoint, controlVersion: 2 });
    assert.equal((await call(next, x.secret, release)).code, 200);
    assert.equal((await call(first, x.secret, release)).code, 200);
    assert.equal(x.events.filter((event) => event.id === 20004).length, 1);
    assert.equal(match.releasedRevision, 1);
    assert.equal(match.moves, undefined);
    assert.equal(runtimeView(x).tournamentRooms, owner);
    assert.equal(x.runtime.registry!.getTable(table.roomId, 7, "holdem"), table);
    assert.equal(
      (
        await call(
          next,
          x.secret,
          payload("distributed-commit", {
            checkpoint: { ...checkpoint, digest: "different" },
            controlVersion: 2,
          }),
        )
      ).code,
      409,
    );
  } finally {
    x.close();
    hot.close();
  }
});

test("invalid initial rosters and stale control versions create no extra tables or replay a checkpoint", async () => {
  const x = tournamentRuntime();
  try {
    const control = await createTournamentControl(x.runtime, gameOf(x), ioOf(x)),
      start = x.start();
    for (const players of [
      [
        { uid: 42, point: 100 },
        { uid: 42, point: 100 },
      ],
      [
        { uid: 42, point: 0 },
        { uid: 43, point: 100 },
      ],
    ])
      assert.equal((await call(control, x.secret, { ...start, players })).code, 400);
    assert.equal(x.runtime.registry!.tables.size, 0);
    assert.equal(runtimeView(x).tournamentRooms!.matches.size, 0);
    const row = {
      room_id: 81000001,
      room_index: 1,
      gameServerId: "game-server-1",
      players: start.players,
    };
    assert.equal(
      (
        await call(
          control,
          x.secret,
          payload("distributed-start", {
            config: { ...start.config, distributed: true },
            tables: [row],
            roster: [42, 43],
            controlVersion: 3,
          }),
        )
      ).code,
      200,
    );
    const match = runtimeView(x).tournamentRooms!.matches.get("7:99")!,
      before = match.tables[0];
    assert.equal(
      (
        await call(
          control,
          x.secret,
          payload("distributed-clock", { clock: { delayMs: 999 }, controlVersion: 2 }),
        )
      ).code,
      409,
    );
    assert.equal(match.clock.delayMs, 0);
    assert.equal(match.tables[0], before);
    assert.equal(match.controlVersion, 3);
  } finally {
    x.close();
  }
});
