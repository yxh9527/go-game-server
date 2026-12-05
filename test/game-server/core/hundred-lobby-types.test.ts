import assert from "node:assert/strict";
import test from "node:test";
import {
  hundredLobbySnapshot,
  listHundredLobbyRooms,
} from "../../../game-server/src/core/hundred/lobby";
import type {
  HundredLobbyGame,
  HundredLobbyTable,
  HundredLobbyCard,
  HundredLobbySelection,
} from "../../../game-server/src/core/hundred/types";
import { createRegistry } from "../../../game-server/src/registry";
import type { GameRuntime, RoomState, RoomConfig } from "../../../shared/types";
import * as hundredLobbyModule from "../../../game-server/src/core/hundred/lobby";
import bcbm from "../../../game-server/src/games/arcade-bcbm/index";
import baccarat from "../../../game-server/src/games/baccarat/index";

const table = (patch: Partial<HundredLobbyTable> = {}): HundredLobbyTable => ({
  roomId: 53010000,
  roomType: 53,
  playMode: 0,
  phaseEndsAt: 2500,
  cfg: { game_room_config_id: 5301, room_type: 53 },
  ...patch,
});
const game = (snapshot: Record<string, unknown>): HundredLobbyGame => ({
  id: "wheel",
  kind: "hundred",
  config: {},
  enterSnapshot: () => snapshot,
});

test("hundred lobby contracts expose converted numeric card fields but preserve unknown public data and VIP settings", () => {
  const settings = { bg: { unvalidated: true }, dealer: "223" },
    source = {
      ...table({ roomType: 58, playMode: 4 }),
      config: baccarat.config,
      baccaratOwnerSettings: settings,
      baccaratOwner: { uid: "42" },
    };
  const card: HundredLobbyCard = hundredLobbySnapshot(
      { ...game({ state: "2" }), lobbyVipTableData: baccarat.lobbyVipTableData },
      source as RoomState,
      1000,
    ),
    duration: number = card.gameStatusDuration;
  assert.equal(duration, 1500);
  assert.equal(card.gameStatus, 2);
  assert.equal(card.vipTableData!.bg, settings.bg);
  assert.equal(card.vipTableData!.dealer, "223");
  assert.equal(card.vipTableData!.hostUid, "42");
  const input: HundredLobbySelection = { roomType: "58" };
  const verify = () => {
    // @ts-expect-error Raw request selectors are not normalized by a type declaration.
    const roomType: number = input.roomType;
    // @ts-expect-error Owner display settings still retain their original wire values.
    const bg: number = card.vipTableData!.bg;
    // @ts-expect-error Public card identities are actual numeric results.
    const id: string = card.roomId;
    void roomType;
    void bg;
    void id;
  };
  void verify;
});

test("public snapshot only reads original public fields and wheel road conversion preserves every source object", () => {
  const originalRoad = {
      max: 33,
      ways: [2, { innerValue: 2, outerValue: 4 }],
      extra: { retained: true },
    },
    ways = { 1: { ways: [1] }, 2: originalRoad },
    snapshot: Record<string, unknown> = {
      state: "6",
      inning: 9,
      ways,
      bankerCards: [-1, 0],
      countDown: 99999,
    };
  Object.defineProperty(snapshot, "privateDeck", {
    get() {
      assert.fail("private deck must not be read");
    },
  });
  Object.defineProperty(snapshot, "wallet", {
    get() {
      assert.fail("wallet must not be read");
    },
  });
  const before = structuredClone({ ways, bankerCards: snapshot.bankerCards }),
    card = hundredLobbySnapshot(
      { ...game(snapshot), lobbyWays: bcbm.lobbyWays },
      table() as RoomState,
      1000,
    ),
    info = JSON.parse(card.extendInfo);
  assert.deepEqual(info.ways[2].ways, [2, 8]);
  assert.deepEqual(info.ways[2].extra, { retained: true });
  assert.equal(info.countDown, 1500);
  assert.deepEqual(info.bankerCards, [-1, 0]);
  assert.equal(info.privateDeck, undefined);
  assert.equal(info.wallet, undefined);
  assert.equal(snapshot.countDown, 99999);
  assert.equal(ways[2], originalRoad);
  assert.deepEqual({ ways, bankerCards: snapshot.bankerCards }, before);
  assert.equal(
    hundredLobbySnapshot(
      game({ state: "invalid" }),
      table({ phaseEndsAt: "invalid" }) as RoomState,
      1000,
    ).gameStatus,
    0,
  );
  assert.equal(
    hundredLobbySnapshot(game({ state: 2 }), table() as RoomState, 3000).gameStatusDuration,
    0,
  );
});

test("configuration previews never start games and one agent live room overrides only its own duplicate mode", () => {
  const configs: RoomConfig[] = [
    {
      state: 1,
      room_type: 58,
      game_type: 1002,
      game_room_config_id: 5801,
      room_index: 0,
      play_mode: 0,
      sort_index: 0,
    },
    {
      state: 1,
      room_type: 58,
      game_type: 1002,
      game_room_config_id: 5802,
      room_index: 0,
      play_mode: 0,
      sort_index: 1,
    },
    {
      state: 1,
      room_type: 58,
      game_type: 1002,
      game_room_config_id: 5803,
      room_index: 0,
      play_mode: 1,
      sort_index: 2,
    },
  ];
  const registry = createRegistry(),
    runtime: GameRuntime = { registry, configs },
    outer = [1, 2],
    inner = [3, 4];
  let snapshots = 0,
    rules = 0;
  const config = {
      defaultPlayMode: 0,
      initialWays() {
        assert.equal(this, config);
        return { 1: { ways: [] }, 2: { ways: [] } };
      },
    },
    preview: HundredLobbyGame = {
      id: "baccarat",
      kind: "hundred",
      config,
      enterSnapshot() {
        assert.fail("the release for new rooms must not inspect a running room");
      },
      lobbyPreview(row) {
        assert.equal(this, preview);
        assert.ok(configs.includes(row));
        rules++;
        return { defaultOuter: outer, defaultInner: inner, privateDeck: [99] };
      },
    };
  const cold = listHundredLobbyRooms(runtime, () => preview, 17, { gameType: "1002" });
  assert.deepEqual(
    cold.map((row) => row.gameRoomConfigId),
    [5801, 5803],
  );
  assert.equal(snapshots, 0);
  assert.equal(registry.tables.size, 0);
  assert.equal(registry.sessions.size, 0);
  assert.equal(rules, 2);
  assert.deepEqual(JSON.parse(cold[0].extendInfo).defaultOuter, outer);
  assert.equal(JSON.parse(cold[0].extendInfo).privateDeck, undefined);
  assert.deepEqual(outer, [1, 2]);
  assert.deepEqual(inner, [3, 4]);
  const live = {
    ...table({ roomId: 58020000, roomType: 58, cfg: configs[1] }),
    agentId: 17,
    kind: "hundred" as const,
    gameId: "baccarat",
  };
  registry.setTable(live.roomId, live as RoomState, 17, "baccarat");
  const bound = {
    ...preview,
    enterSnapshot() {
      snapshots++;
      return { state: 2 };
    },
  };
  const select = (_roomType: number, resident?: RoomState) => resident === live ? bound : preview;
  const own = listHundredLobbyRooms(runtime, select, 17),
    other = listHundredLobbyRooms(runtime, select, 18);
  assert.deepEqual(
    own.map((row) => row.gameRoomConfigId),
    [5802, 5803],
  );
  assert.equal(own[0].gameStatus, 2);
  assert.deepEqual(
    other.map((row) => row.gameRoomConfigId),
    [5801, 5803],
  );
  assert.ok(other.every((row) => row.gameStatus === 0));
  assert.equal(registry.tables.size, 1);
  assert.equal(registry.getTable(live.roomId, 17, "baccarat"), live);
  assert.equal(registry.sessions.size, 0);
  assert.equal(snapshots, 1);
});

test("lobby discovery reads the live snapshot without adopting visitors or mutating private state", async () => {
  const registry = createRegistry(),
    cfg: RoomConfig = {
      state: 1,
      game_type: 1002,
      room_type: 58,
      game_room_config_id: 5801,
      play_mode: 0,
    };
  const source = table({ roomId: 58010000, roomType: 58, cfg }),
    snapshot = { state: 2, inning: 7, bankerCards: [-1], playerCards: [0], privateDeck: [99] },
    before = structuredClone({ source, snapshot });
  registry.setTable(source.roomId, source as RoomState, 17, "baccarat");
  const runtime: GameRuntime = { registry, configs: [cfg] },
    provider = { ...game(snapshot), id: "baccarat" };
  {
    const old: typeof import("../../../game-server/src/core/hundred/lobby") = hundredLobbyModule;
    const next: typeof import("../../../game-server/src/core/hundred/lobby") = hundredLobbyModule;
    for (const module of [old, next]) {
      const result = module.hundredLobbySnapshot(provider, source as RoomState, 1000),
        info = JSON.parse(result.extendInfo);
      assert.equal(info.privateDeck, undefined);
      assert.deepEqual(info.playerCards, [0]);
      assert.deepEqual(info.bankerCards, [-1]);
      assert.equal(
        module.listHundredLobbyRooms(runtime, () => provider, 17)[0].roomId,
        source.roomId,
      );
    }
    assert.deepEqual(snapshot, before.snapshot);
    assert.equal(source.phaseEndsAt, before.source.phaseEndsAt);
    assert.equal(registry.getTable(source.roomId, 17, "baccarat"), source);
    assert.equal(registry.sessions.size, 0);
  }
});
