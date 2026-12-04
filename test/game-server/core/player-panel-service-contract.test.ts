import assert from "node:assert/strict";
import test from "node:test";
import type { GameRuntime } from "../../../shared/types.ts";
import type {
  PanelServiceTable,
  PanelSession,
  MemoryPlayerNotes,
} from "../../../game-server/src/core/player-panel-service-types.ts";
import { createPlayerPanel } from "../../../game-server/src/core/player-panel.ts";

function fixture(agentId = 7) {
  const table: PanelServiceTable = {
    roomId: 700000,
    roomType: 19,
    gameId: "holdem",
    agentId,
    members: [{ uid: 42 }, { uid: 43 }, { uid: 44 }],
    observers: [],
  };
  const session: PanelSession & { wallet: number } = {
    userId: 42,
    agentId,
    gameId: "holdem",
    roomId: 700000,
    authenticated: true,
    inRoom: true,
    currency: "CNY",
    wallet: 5000,
  };
  return { table, session };
}

test("resident notes and daily gift usage survive service recreation and remain scoped to the original agent", async () => {
  const runtime: GameRuntime = { env: "dev" },
    panel = await createPlayerPanel(runtime),
    { session, table } = fixture();
  await panel.remark(session, table, { targetId: 43, remark: "first agent" });
  assert.equal(
    (await panel.gift(session, table, { type: 5, content: { toId: 43, propId: 1 } })).remaining,
    19,
  );
  assert.equal(
    (await panel.gift(session, table, { type: 5, content: { toId: 44, propId: 1 } })).remaining,
    18,
  );
  const store = runtime.playerPanelLocalNotes as MemoryPlayerNotes,
    recreated = await createPlayerPanel(runtime);
  assert.equal(runtime.playerPanelLocalNotes, store);
  assert.equal(await recreated.quota(session, table), 18);
  const other = fixture(8);
  assert.equal(await recreated.quota(other.session, other.table), 20);
  const otherNote = await recreated.remark(other.session, other.table, { targetId: 43, mark: 3 });
  assert.equal(otherNote.remarkName, "");
  const original = await store.get({ agentId: 7, userId: 42, targetId: 43, currency: "CNY" });
  assert.equal(original.remarkName, "first agent");
  original.remarkName = "changed returned copy";
  assert.equal(
    (await store.get({ agentId: 7, userId: 42, targetId: 43, currency: "CNY" })).remarkName,
    "first agent",
  );
  assert.equal(session.wallet, 5000);
});

test("a failed remote note write retains the viewer cache and invalid gifts do not consume remote quota", async () => {
  const { table, session } = fixture(),
    original = { remarkName: "confirmed" },
    calls: string[] = [];
  session.playerPanelNotes = new Map([[43, original]]);
  const runtime: GameRuntime = {
    env: "prod",
    gateway: {
      async playerPanel(action: string) {
        calls.push(action);
        throw new Error("note storage unavailable");
      },
    },
  };
  const panel = await createPlayerPanel(runtime);
  await assert.rejects(
    panel.remark(session, table, { targetId: 43, remark: "unconfirmed" }),
    /note storage unavailable/,
  );
  assert.equal(session.playerPanelNotes.get(43), original);
  await assert.rejects(
    panel.gift(session, table, { type: 5, sendUid: 44, content: { toId: 43, propId: 1 } }),
    { status: 403 },
  );
  await assert.rejects(panel.gift(session, table, { type: 5, content: { toId: 43, propId: 99 } }), {
    status: 400,
  });
  assert.deepEqual(calls, ["noteSet"]);
  assert.equal(session.wallet, 5000);
});
