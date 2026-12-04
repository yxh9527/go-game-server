import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { toClientMatch, toClientRoom } from "../../hall/src/to-client.ts";
import type {
  HallClientRoom,
  HallMatchDisplayOptions,
  HallDisplayPrize,
} from "../../hall/src/client-display-types.ts";
import type { HallMatchRow } from "../../hall/src/store-types.ts";
import { historyFixture } from "../fixtures/hot-history.mts";

test("client display contracts distinguish converted numbers from original names, payload flags and extension JSON", () => {
  const row: HallMatchRow = {
    id: "7",
    state: "1",
    championship_name: { unvalidated: true },
    start_time: "1791964800",
  };
  const result = toClientMatch(row)!;
  const id: number = result.id,
    start: number = result.startTime;
  assert.equal(id, 7);
  assert.equal(start, 1791964800000);
  assert.equal(result.championshipName, row.championship_name);
  const room: HallClientRoom = toClientRoom({
    room_type: "19",
    payload: '{"forceShowCard":"0","extension":{"original":true}}',
  });
  assert.equal(room.roomType, 19);
  assert.equal(room.forceShowCard, "0");
  assert.deepEqual(room.extension, { original: true });
  const verify = () => {
    // @ts-expect-error Original names were not normalized by a numeric ID conversion.
    const name: string = result.championshipName;
    // @ts-expect-error The original payload flag is passed through by nullish selection.
    const force: boolean = room.forceShowCard;
    // @ts-expect-error Extra room payload fields are not validated JSON structures.
    const extension: boolean = room.extension.original;
    // @ts-expect-error Concrete player collections cannot be replaced by scalar IDs.
    const options: HallMatchDisplayOptions = { players: 42 };
    void name;
    void force;
    void extension;
    void options;
  };
  void verify;
});

test("displaying configured prizes, rankings and frozen blinds preserves input arrays and original item fields", () => {
  const prizes: HallDisplayPrize[] = [
    {
      rank: "2",
      items: [
        { kind: "money", currency: "USD", amount: "999" },
        { kind: "ticket", amount: "3", extension: { kept: true } },
      ],
    },
    {
      rank: "1",
      items: [
        { kind: "money", currency: "CNY", amount: "100" },
        { kind: "money", currency: "CNY", amount: "25" },
      ],
    },
  ];
  const row = {
      id: 7,
      state: 1,
      currency: "CNY",
      award_json: prizes,
      blind_config: [{ min: "5", max: "10", interval: "180" }],
    },
    players = [
      { player_id: "43", status: "2", rank: "3", points: "0", name: "finished" },
      { player_id: "42", status: "4", rank: 0, points: "900", name: "active" },
      { player_id: "44", status: "1", rank: 0, points: "700", name: "registered" },
    ];
  const original = structuredClone({ row, players });
  const result = toClientMatch(row, {
    players,
    blinds: { data: '[{"min":500,"max":1000,"interval":600}]' },
  })!;
  assert.deepEqual(
    result.MTTRankPrices.map((price) => [price.rank, price.price, price.ticketNums]),
    [
      ["1/1", 125, 0],
      ["2/2", 0, 3],
    ],
  );
  assert.equal(result.MTTRankPrices[1].items, prizes[0].items);
  assert.deepEqual(result.MTTRankPrices[1].items[1].extension, { kept: true });
  assert.deepEqual(
    result.MTTUserRanks.map((player) => player.userId),
    [42, 44, 43],
  );
  assert.equal(result.avgPoint, 800);
  assert.equal(result.maxPoint, 900);
  assert.equal(result.minPoint, 700);
  assert.deepEqual(result.blindConfig, ["1/5/10"]);
  assert.equal(result.increaseBindTime, 3);
  assert.deepEqual({ row, players }, original);
});

test("room payload fallback and invalid display configuration retain their original conversion and failure boundaries", () => {
  const row = {
    room_type: "19",
    game_room_config_id: "70",
    play_mode: "1",
    small_blind: "5",
    big_blind: "10",
    carry_min: "500",
    force_show_card: "1",
  };
  const result = toClientRoom({
    ...row,
    payload:
      '{"roomType":0,"smallBlind":"invalid","carryMin":null,"totalPeople":"4","forceShowCard":false}',
  });
  assert.equal(result.roomType, 0);
  assert.equal(result.smallBlind, 0);
  assert.equal(result.carryMin, 500);
  assert.equal(result.totalPeople, 4);
  assert.equal(result.forceShowCard, false);
  assert.equal(toClientRoom({ ...row, payload: "{" }).smallBlind, 5);
  assert.equal(toClientRoom({ ...row, payload: { roomType: 99 } }).roomType, 19);
  assert.throws(() => toClientRoom({ ...row, payload: "null" }), TypeError);
  assert.throws(() => toClientMatch({ award_json: "{" }), SyntaxError);
  assert.throws(() => toClientMatch({ award_json: "{}" }), /比赛展示配置必须是数组/);
  assert.throws(() => toClientMatch({ blind_config: "null" }), /比赛展示配置必须是数组/);
  assert.deepEqual(toClientMatch({ award_json: 0 })!.MTTRankPrices, []);
});

test("real display module replacement preserves older callers and renders current clock and room input without mutation", async () => {
  const hot = historyFixture([
    fileURLToPath(new URL("../../hall/src/to-client.ts", import.meta.url)),
  ]);
  const row = {
      id: 7,
      state: 2,
      start_time: Date.now() - 1000,
      delay_register_level: 2,
      tournament_clock: {
        currentBlindLv: 1,
        nextBlindAt: Date.now() + 60000,
        restUntil: Date.now() + 30000,
      },
      small_blind: 5,
      big_blind: 10,
    },
    snapshot = structuredClone(row);
  try {
    hot.write(0);
    const old: typeof import("../../hall/src/to-client.ts") = await hot.load(0, 0),
      earlier = old.toClientMatch;
    hot.write(1);
    const next: typeof import("../../hall/src/to-client.ts") = await hot.load(0, 1);
    assert.notEqual(earlier, next.toClientMatch);
    for (const project of [earlier, next.toClientMatch]) {
      const result = project(row)!;
      assert.equal(result.rest, true);
      assert.equal(result.startRestTime, Math.floor(row.tournament_clock.restUntil / 1000));
      assert.equal(result.lateRegistrationOpen, true);
      assert.equal(project({ ...row, state: 3 })!.rest, false);
    }
    const paused = { ...row, tournament_clock: { ...row.tournament_clock, pauseRequested: true } };
    assert.equal(next.toClientMatch(paused)!.lateRegistrationOpen, false);
    const room = { room_type: 19, payload: '{"gameRoomConfigId":"70","forceShowCard":0}' },
      before = old.toClientRoom(room),
      after = next.toClientRoom(room);
    assert.ok(Number.isFinite(before.serverNow));
    assert.ok(after.serverNow >= before.serverNow);
    assert.deepEqual({ ...before, serverNow: 0 }, { ...after, serverNow: 0 });
    assert.deepEqual(row, snapshot);
    assert.equal(hot.loader.stats().pendingEntries, 0);
  } finally {
    hot.close();
  }
});
