import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { attachMatchMetadata, createMatchStore, createRoomStore } from "../../hall/src/store.ts";
import type {
  HallMatchRow,
  HallMatchPlayerRow,
  HallMatchTableRow,
  HallMetadataRow,
  HallMatchStore,
} from "../../hall/src/store-types.ts";
import type { RoomConfig } from "../../shared/types.ts";
import { historyFixture } from "../fixtures/hot-history.mts";

test("cache contracts retain raw identifiers and unknown fields while reading the original row and room references", () => {
  const store = createMatchStore(),
    row: HallMatchRow = { id: "7", state: "2", extra: { trusted: false } },
    player: HallMatchPlayerRow = { match_id: "7", player_id: "42", points: "900" },
    table: HallMatchTableRow = { match_id: "7", room_id: "700001" };
  store.replaceMatches([row]);
  store.replacePlayers([player]);
  store.replaceTables([table]);
  assert.equal(store.getMatch(7), row);
  assert.equal(store.getMatch(7)!.id, "7");
  assert.equal(store.getPlayer("7", "42"), player);
  assert.equal(store.getTables(7)[0], table);
  const rooms = createRoomStore(),
    rows: RoomConfig[] = [{ game_room_config_id: 70, room_type: 19 }];
  rooms.replace(rows);
  assert.equal(rooms.list(), rows);
  rows.push({ game_room_config_id: 71 });
  assert.equal(rooms.list().length, 2);
  const verify = (cache: HallMatchStore) => {
    // @ts-expect-error A converted cache key does not normalize the source ID.
    const id: number = cache.getMatch(7)!.id;
    // @ts-expect-error Additional stored JSON has no trusted property shape.
    const trusted: boolean = cache.getMatch(7)!.extra.trusted;
    // @ts-expect-error Replacement tables must remain an iterable row collection.
    cache.replaceTables(42);
    void id;
    void trusted;
  };
  void verify;
});

test("snapshot sequence and delete behavior retain same-sequence replacement and scope other matches independently", () => {
  const store = createMatchStore();
  const apply = (id: number, sequence: unknown, player: number) =>
    store.applyEnvelope({
      event: "match_snapshot",
      data: {
        sequence,
        match: { id, state: 2 },
        players: [{ match_id: id, player_id: player }],
        tables: [{ match_id: id, room_id: id * 10000 }],
      },
    });
  apply(7, 4, 42);
  apply(8, 2, 43);
  const original = store.getMatch(7),
    tables = store.getTables(7);
  apply(7, 3, 99);
  assert.equal(store.getMatch(7), original);
  assert.equal(store.getTables(7), tables);
  assert.equal(store.getPlayer(7, 99), null);
  apply(7, "4", 44);
  assert.notEqual(store.getMatch(7), original);
  assert.equal(store.getPlayer(7, 42), null);
  assert.ok(store.getPlayer(7, 44));
  assert.ok(store.getPlayer(8, 43));
  store.applyEnvelope(JSON.stringify({ event: "match_delete", data: JSON.stringify({ id: 7 }) }));
  assert.equal(store.getMatch(7), null);
  assert.deepEqual(store.getTables(7), []);
  assert.deepEqual(store.getPlayers(7), []);
  assert.ok(store.getPlayer(8, 43));
  apply(7, 1, 45);
  assert.ok(store.getPlayer(7, 45), "delete retains the original sequence reset");
  store.applyEnvelope({
    event: "match_sign",
    data: { match_id: 7, player_id: 46, id: 7, championship_name: "signed" },
  });
  assert.ok(store.getPlayer(7, 46));
  assert.equal(store.getMatch(7)!.championship_name, "signed");
});

test("metadata replacement preserves absent sets, original row references and legacy callback ownership across module versions", async () => {
  const hot = historyFixture([fileURLToPath(new URL("../../hall/src/store.ts", import.meta.url))]);
  const forwarded: unknown[] = [],
    base = {
      owner: "resident",
      applyEnvelope(this: { owner: string }, raw: unknown) {
        assert.equal(this.owner, "resident");
        forwarded.push(raw);
      },
    };
  try {
    hot.write(0);
    const old: typeof import("../../hall/src/store.ts") = await hot.load(0, 0),
      store = old.attachMatchMetadata(base),
      apply = store.applyEnvelope;
    const award: HallMetadataRow = { id: "1", detail: { original: true } },
      blind: HallMetadataRow = { id: 2, data: "original" };
    store.replaceMetadata({ awards: [award], blinds: [blind] });
    hot.write(1);
    const next: typeof import("../../hall/src/store.ts") = await hot.load(0, 1);
    assert.notEqual(next.attachMatchMetadata, old.attachMatchMetadata);
    assert.equal(next.attachMatchMetadata(store), base);
    assert.equal(store.applyEnvelope, apply);
    assert.equal(store.getAward(1), award);
    assert.equal(store.getBlinds(2), blind);
    store.replaceMetadata({ awards: [] });
    assert.equal(store.getAward(1), undefined);
    assert.equal(store.getBlinds(2), blind);
    const input = { event: "match_state", data: { id: 7 } };
    store.applyEnvelope(input);
    assert.equal(forwarded[0], input);
    store.applyEnvelope({
      event: "match_metadata",
      data: { kind: "blinds", row: { id: "2", deleted: true } },
    });
    assert.equal(store.getBlinds(2), undefined);
    assert.equal(forwarded.length, 1);
    const resident = old.createMatchStore();
    resident.applyEnvelope({
      event: "match_snapshot",
      data: { sequence: 5, match: { id: 9, state: 2 } },
    });
    const original = resident.getMatch(9);
    next.attachMatchMetadata(resident);
    resident.applyEnvelope({
      event: "match_snapshot",
      data: { sequence: 4, match: { id: 9, state: 1 } },
    });
    assert.equal(resident.getMatch(9), original);
  } finally {
    hot.close();
  }
});

test("malformed envelopes keep the working cache and missing lookups and cleared replacements retain original values", () => {
  const store = createMatchStore(),
    row = { id: 7, state: 1 };
  store.replaceMatches([row]);
  store.replaceMetadata({ awards: [{ id: 1, detail: "original" }] });
  for (const raw of [
    "{",
    null,
    undefined,
    {},
    JSON.stringify({ event: "match_snapshot", data: "{" }),
    JSON.stringify({ event: "match_metadata", data: "{" }),
    { event: "match_metadata", data: { kind: "unsupported", row: { id: 1 } } },
  ])
    store.applyEnvelope(raw);
  assert.equal(store.getMatch(7), row);
  assert.equal(store.getAward(1)!.detail, "original");
  assert.equal(store.getPlayer(7, 42), null);
  assert.equal(store.getMatch(99), null);
  assert.equal(store.getBlinds(99), undefined);
  store.replaceMatches(null);
  store.replacePlayers(undefined);
  store.replaceTables(null);
  assert.deepEqual(store.listMatches(), []);
  assert.deepEqual(store.getPlayers(7), []);
  assert.deepEqual(store.getTables(7), []);
  const rooms = createRoomStore();
  rooms.replace(null);
  assert.deepEqual(rooms.list(), []);
});
