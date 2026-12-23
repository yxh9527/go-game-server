import type { GameRuntime } from "../../../../shared/types";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { BlackjackGame } from "../../../../game-server/src/games/blackjack/BlackjackGame";
import * as engine from "../../../../game-server/src/games/blackjack/engine";
import { makeShoe } from "../../../../game-server/src/games/blackjack/hand";
import { SEND } from "../../../../game-server/src/games/blackjack/messages";
import { createRegistry } from "../../../../game-server/src/registry";
import { installUserCenter } from "../../../../game-server/src/core/history/user-center";
import { nativeHistory } from "../../../../game-server/src/games/blackjack/history";

function settled(mode = 1, observe?: any) {
  const game = new BlackjackGame(),
    table = game.createTable(31100000, 31, { play_mode: mode, ante: 100 });
  table.members = Array.from({ length: mode ? 5 : 3 }, (_, pos) => ({
    uid: pos + 1,
    pos,
    name: "player-" + pos,
    icon: "1",
    point: 5000,
    state: 2,
    bot: false,
  }));
  table.observers = [{ uid: 99, name: "observer" }];
  const io = { env: "dev", broadcast() {} };
  observe?.(table);
  engine.begin(io, table, 1000, makeShoe());
  for (const p of table.hand.players)
    assert.ok(engine.act(io, table, p.uid, SEND.BET, { betAmount: 100 }, 1001));
  for (let i = 0; i < 100 && !table.hand.settled; i++) engine.tick(io, table, table.hand.deadline);
  assert.ok(table.hand.settled);
  return { table, io };
}

// Exercise the shipped renderer itself. A string setter matches cc.Label's
// conversion, so an omitted field reproduces the literal 'undefined' bug.
function nativeItem() {
  const source = fs
    .readFileSync(
      new URL("../../../../static/client/2.0.1279/assets/main/index.88f4e.js", import.meta.url),
      "utf8",
    )
    .replace(/\['([A-Za-z_$][\w$]*)'\]/g, ".$1")
    .replace(/,([a-zA-Z]\w*\.prototype\.)/g, ";\n$1");
  const section = source.slice(source.indexOf("'LiveBjkHistoryItem':[function"));
  const line = section.split("\n").find((l) => l.startsWith("H.prototype.updateObject="));
  const update = vm.runInNewContext(
    "(" + line.slice(line.indexOf("=") + 1).replace(/;$/, "") + ")",
    {
      x: {
        default: {
          limitLabelCharacters(label, value) {
            label.string = value;
          },
          colorFromHex: (x) => x,
        },
      },
      y: { default: { keepDecimal: (x) => x } },
      z: {
        default: {
          loadSpriteFrame() {},
          transformLmCoinTrue: (x) => String(x / 100),
          formatText: (...x) => x.join(":"),
        },
      },
      A: { default: { userData: { uid: 99 } } },
    },
  );
  const label = () => ({
    node: { parent: {} },
    get string() {
      return this.value;
    },
    set string(v) {
      this.value = String(v);
    },
  });
  const item = {
    areaLb: label(),
    mName: label(),
    mWinLose: label(),
    node_banker: {},
    sp_head: {},
    node_insurance: {},
    main: { updateObject() {} },
    split: { node: {}, updateObject() {} },
    SetWinLose(v) {
      this.mWinLose.string = v;
    },
    setSectionActiveByLabel() {},
    setBetAndProfit() {},
  };
  return (row) => {
    update.call(item, row);
    return item;
  };
}

test("casino replay renders all five original area numbers from settled seats, without undefined", () => {
  const { table } = settled(),
    render = nativeItem();
  const payload = engine.historyPayload(table, {}, 99);
  const rows = payload.gameBackInfo.inningInfo[0].filter((p) => !p.banker);
  assert.deepEqual(
    rows.map((p) => p.pos),
    [0, 1, 2, 3, 4],
  );
  assert.deepEqual(
    rows.map((p) => p.displaySeat),
    [1, 2, 3, 5, 6],
  );
  for (const row of rows) {
    const item = render(row);
    assert.equal(item.areaLb.string, String(row.displaySeat));
    assert.ok(!/undefined|NaN/.test(item.areaLb.string + item.mName.string + item.mWinLose.string));
    assert.ok(
      row.handResults.every((h) => h.handCards.length >= 2 && Number.isFinite(h.xiaZhuData)),
    );
  }
  engine.tick({ broadcast() {} }, table, table.hand.deadline);
  table.members.reverse().forEach((m, pos) => {
    m.pos = pos;
    m.name = "changed";
  });
  rows[0].displaySeat = 88;
  rows[0].handResults[0].handCards.length = 0;
  const saved = engine
    .historyPayload(table, {}, 99)
    .gameBackInfo.inningInfo[0].filter((p) => !p.banker);
  assert.deepEqual(
    saved.map((p) => p.displaySeat),
    [1, 2, 3, 5, 6],
  );
  assert.equal(saved[0].name, "player-0");
  assert.ok(saved[0].handResults[0].handCards.length >= 2);
});

test("legacy area recovery only uses the same hand; unrecoverable old seats stay explicitly unknown", () => {
  const { table, io } = settled();
  const legacy = table.history[0].players.filter((p) => !p.banker);
  for (const p of legacy) {
    delete p.pos;
    delete p.displaySeat;
  }
  assert.deepEqual(
    engine
      .historyPayload(table, {}, 99)
      .gameBackInfo.inningInfo[0].filter((p) => !p.banker)
      .map((p) => p.displaySeat),
    [1, 2, 3, 5, 6],
  );
  engine.tick(io, table, table.hand.deadline);
  table.currentInning++;
  const payload = engine.historyPayload(table, {}, 99);
  assert.ok(
    payload.gameBackInfo.inningInfo[0]
      .filter((p) => !p.banker)
      .every((p) => p.displaySeat === "未记录" && p.seatUnavailable),
  );
  assert.ok(
    legacy.every((p) => p.displaySeat === undefined),
    "query never mutates stored history",
  );
  assert.equal(nativeItem()(payload.gameBackInfo.inningInfo[0][1]).areaLb.string, "未记录");
});

test("ordinary blackjack replay retains its own coordinates, permissions and paging", () => {
  const { table } = settled(0);
  const payload = engine.historyPayload(table, { beginNum: 0 }, 99);
  assert.equal(payload.currentInning, 1);
  assert.equal(payload.total, 1);
  assert.deepEqual(
    payload.gameBackInfo.inningInfo[0].filter((p) => !p.banker).map((p) => p.pos),
    [0, 1, 2],
  );
  assert.equal(payload.gameBackInfo.bankerSettles, undefined);
  assert.equal(engine.historyPayload(table, {}, 100).total, 0);
  assert.equal(engine.historyPayload(table, { gameRoomId: 1 }, 99).total, 0);
  assert.deepEqual(engine.historyPayload(table, { beginNum: 1 }, 99).gameBackInfo.inningInfo, [[]]);
});

test("the original casino history renderer accepts the production snapshot captured from a real settled hand", async () => {
  const records = [],
    registry = createRegistry();
  const runtime: GameRuntime = {
    env: "prod",
    registry,
    wallet: { stageFinalReports: (_table, rows) => records.push(...structuredClone(rows)) },
    gateway: {
      writeUserCenter: async (rows) => ({ durable: true, stored: rows.length }),
      writeRoomHandHistory: async (rooms) => {
        for (const report of records) {
          const room = rooms.find((candidate) => candidate.inningId === report.inningId);
          if (!room) continue;
          const players = structuredClone(room.players),
            detail = { ...report.detail, ...room.detailsByUser[String(report.userId)] };
          for (const player of players) {
            if (Number(player.uid) !== Number(report.userId) && !player.showCards?.length)
              player.handPais = (player.handPais || []).map(() => -1);
          }
          detail.firstGameList = players;
          detail.innerPlayerList = players.map((player) => ({
            uid: player.uid,
            name: player.userName,
            icon: player.userIcon,
          }));
          detail.gameEndData = JSON.stringify({ playerList: players, resultList: players });
          if (detail.nativeHistory?.row) {
            detail.nativeHistory.row.firstGameList = players;
            if (detail.nativeHistory.row.playerList) detail.nativeHistory.row.playerList = players;
          }
          if (detail.replay) detail.replay.firstGameList = players;
          report.players = players;
          report.room = room.room;
          report.detail = detail;
        }
        return { durable: true, indexed: true, stored: rooms.length };
      },
      getUserCenter: async (query) => ({
        records: records.filter((r) => r.userId === query.userId),
      }),
    },
    log: { error: (message) => assert.fail(String(message)) },
  };
  installUserCenter(runtime);
  const { table } = settled(1, (table) => {
    table.agentId = 7;
    registry.setTable(table.roomId, table, 7, "blackjack");
  });
  await runtime.userCenterState.writeTask;
  assert.equal(records.length, 5);
  assert.ok(
    records.every((r) => r.detail.nativeHistory.row.firstGameList.some((player) => player.banker)),
  );
  table.hand = null;
  table.history = [];
  const payload = await nativeHistory.query(
      { runtime, table, session: { userId: 1, agentId: 7, currency: "CNY" } },
      {},
    ),
    render = nativeItem();
  const rows = payload.gameBackInfo.inningInfo[0].filter((row) => !row.banker);
  assert.deepEqual(
    rows.map((row) => row.displaySeat),
    [1, 2, 3, 5, 6],
  );
  for (const row of rows) {
    const item = render(row);
    assert.ok(!/undefined|NaN/.test(item.areaLb.string + item.mName.string + item.mWinLose.string));
    assert.ok(Array.isArray(row.handResults));
    assert.ok(
      row.handResults.every(
        (hand: unknown) =>
          hand !== null &&
          typeof hand === "object" &&
          "handCards" in hand &&
          Array.isArray(hand.handCards) &&
          hand.handCards.length >= 2,
      ),
    );
  }
});
