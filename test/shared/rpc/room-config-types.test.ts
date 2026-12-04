import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import { createMemoryStore } from "../../../cache/rpc/store.ts";
import type { GameRuntime, RoomConfig } from "../../../shared/types.ts";
import type { DevelopmentRoomConfigRuntime } from "../../../cache/rpc/room-config-types.ts";

test("actual config refresh reuses one watcher, replaces only seed projections and logs callback failures", async (t) => {
  const hot = historyFixture(
    ["cache/rpc/room-configs.ts", "cache/rpc/seed.ts"].map((file) =>
      fileURLToPath(new URL("../../../" + file, import.meta.url)),
    ),
  );
  let callback!: () => void,
    watches = 0,
    unrefs = 0,
    closed = 0,
    refreshes = 0,
    notified: (() => void) | undefined;
  const watcher = Object.assign(new EventEmitter(), {
    close() {
      closed++;
    },
    unref() {
      unrefs++;
      return this;
    },
    ref() {
      return this;
    },
  }) as unknown as fs.FSWatcher;
  // Capture the real module's listener while retaining its original fs.stat
  // and versioned import against fixture-owned source copies.
  t.mock.method(fs, "watch", (_file, listener) => {
    watches++;
    callback = listener as () => void;
    return watcher;
  });
  const store = createMemoryStore(),
    wallet = { original: true },
    rows: RoomConfig[][] = [],
    errors: unknown[] = [];
  const runtime: GameRuntime & DevelopmentRoomConfigRuntime = {
    rpc: { lobby: { store } },
    wallet,
    configs: [],
    roomStore: {
      replace(value) {
        refreshes++;
        rows.push(value);
        notified?.();
      },
    },
    log: {
      error(_message, error) {
        errors.push(error);
        notified?.();
      },
    },
  };
  try {
    hot.write(0);
    const module: typeof import("../../../cache/rpc/room-configs.ts") = await hot.load(
      "room-configs.ts",
      0,
    );
    const match = await store.insertMatch({ state: 0 }),
      ticket = await store.insertTicket({ remain: 5 });
    await module.refreshRoomConfigs(runtime);
    const first = runtime.configs;
    assert.equal(watches, 1);
    assert.equal(unrefs, 1);
    assert.equal(runtime.devRoomConfigWatcher, watcher);
    assert.equal(runtime.configs, rows[0]);
    await module.refreshRoomConfigs(runtime);
    assert.equal(watches, 1);
    assert.equal(unrefs, 1);
    assert.notEqual(runtime.configs, first);
    const refreshed = new Promise<void>((resolve) => {
      notified = resolve;
    });
    callback();
    await refreshed;
    notified = undefined;
    assert.equal(refreshes, 3);
    assert.equal(runtime.configs, rows[2]);
    assert.equal(runtime.wallet, wallet);
    assert.equal((await store.getMatch(match.id))!.state, 0);
    assert.equal((await store.listTickets()).find((row) => row.id === ticket.id)!.remain, 5);
    const failure = Error("projection refresh failed");
    runtime.roomStore!.replace = () => {
      throw failure;
    };
    const logged = new Promise<void>((resolve) => {
      notified = resolve;
    });
    callback();
    await logged;
    notified = undefined;
    assert.equal(errors[0], failure);
    assert.equal(watches, 1);
    assert.equal(runtime.devRoomConfigWatcher, watcher);
    await module.refreshRoomConfigs({ env: "dev" });
    assert.equal(watches, 1);
  } finally {
    watcher.close();
    hot.close();
    assert.equal(closed, 1);
  }
});
