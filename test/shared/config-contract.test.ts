import test from "node:test";
import assert from "node:assert/strict";
import type {
  RoomConfig,
  GameDefinition,
  RoomPoolSelection,
  PlayerCredentials,
} from "../../shared/types.ts";
import { GameBase } from "../../game-server/src/core/GameBase.ts";
import { ZjhGame } from "../../game-server/src/games/zjh/ZjhGame.ts";
import { hundredMode, canonicalHundredRows } from "../../shared/game-server-routing.ts";

test("configuration and credential contracts preserve unknown extensions without permitting unchecked property use", () => {
  const marker = { enabled: true },
    config: RoomConfig = {
      game_room_config_id: 70,
      room_type: 25,
      payload: { ctjhParams: { ante: 10 } },
      robot_behavior: marker,
    };
  const definition: GameDefinition = {
    id: "example",
    kind: "normal",
    roomTypes: [25],
    confRoomType: "ctjh",
    customPolicy: marker,
  };
  const selection: RoomPoolSelection = { roomType: 25, roomIndex: 0, customRoute: marker },
    credentials: PlayerCredentials = { userId: "42", token: "native", deviceId: marker };
  assert.equal(config.robot_behavior, marker);
  assert.equal(definition.customPolicy, marker);
  assert.equal(selection.customRoute, marker);
  assert.equal(credentials.deviceId, marker);
  const verify = () => {
    // @ts-expect-error Game-specific configuration is interpreted by its existing parser.
    config.robot_behavior.enabled;
    // @ts-expect-error Object payloads retain unknown nested fields.
    (config.payload as Record<string, unknown>).ctjhParams.ante;
    // @ts-expect-error Unknown game settings cannot be invoked without a capability contract.
    definition.customPolicy();
    // @ts-expect-error Additional route fields are not implicitly strings.
    const address: string = selection.customRoute;
    void address;
    // @ts-expect-error Additional credentials do not imply a string device identity.
    const device: string = credentials.deviceId;
    void device;
    // @ts-expect-error Client room type identity remains numeric.
    config.room_type = "25";
    // @ts-expect-error The native client configuration room type is a string or number.
    definition.confRoomType = {};
  };
  void verify;
});

test("base and real seat-game factories keep original configuration references and the existing string-payload precedence", () => {
  const metadata = { name: "unchanged" },
    definition: GameDefinition = {
      id: "example",
      kind: "normal",
      roomTypes: [25],
      confRoomType: "native-room",
      metadata,
    };
  const row: RoomConfig = {
    game_room_config_id: 70,
    room_type: 25,
    play_mode: 0,
    robot_behavior: '{"enabled":false}',
  };
  const game = new GameBase(definition),
    table = game.createTable(700000, 25, row);
  assert.equal(table.cfg, row);
  assert.equal(table.config, definition);
  assert.equal(table.config.metadata, metadata);
  assert.deepEqual(game.buildConf(table), { roomType: "native-room", playMode: 0 });
  const zjh = new ZjhGame(),
    source: RoomConfig = {
      game_room_config_id: 70,
      room_type: 25,
      ante: 30,
      carry_min: 1000,
      play_mode: 3,
      payload: JSON.stringify({ ante: 10, ctjhParams: { ante: 20, maxRounds: 15 } }),
      robot_behavior: { joinProbability: 0 },
    };
  const before = structuredClone(source),
    room = zjh.createTable(700000, 25, source);
  assert.equal(room.cfg, source);
  assert.equal(room.ante, 30);
  assert.equal(room.maxRounds, 15);
  assert.deepEqual(source, before);
  const objectPayload: RoomConfig = {
    ...source,
    payload: { ctjhParams: { ante: 999, maxRounds: 999 } },
    ante: 40,
  };
  const objectRoom = zjh.createTable(710000, 25, objectPayload);
  assert.equal(objectRoom.ante, 40);
  assert.notEqual(objectRoom.maxRounds, 999, "original parser reads only string payload JSON");
  assert.equal(objectRoom.cfg, objectPayload);
});

test("unknown configuration extensions do not change hundred mode fallback, canonical selection or original row identity", () => {
  const first: RoomConfig = {
      game_room_config_id: 62,
      room_type: 62,
      play_mode: 0,
      room_index: 0,
      state: 1,
      opaque: { kept: true },
    },
    duplicate: RoomConfig = { ...first, game_room_config_id: 63, play_mode: 1 };
  const mode2: RoomConfig = { ...first, game_room_config_id: 64, play_mode: 2 };
  assert.equal(hundredMode(first), 0);
  assert.equal(hundredMode(duplicate), 0);
  assert.equal(hundredMode(mode2), 2);
  assert.equal(hundredMode({ roomType: 62, cfg: { play_mode: 1 } }), 0);
  assert.equal(hundredMode({ roomType: 58, cfg: { play_mode: 4 } }), 4);
  const before = structuredClone([first, duplicate, mode2]),
    rows = canonicalHundredRows([first, duplicate, mode2], [], 7);
  assert.deepEqual(rows, [first, mode2]);
  assert.equal(rows[0], first);
  assert.equal(rows[1], mode2);
  assert.deepEqual([first, duplicate, mode2], before);
});
