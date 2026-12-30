import { fixtureGameContext } from "../fixtures/game-context";
import type { PlayerSession, GameRuntime } from "../../shared/types";
import test from "node:test";
import assert from "node:assert/strict";
import { loadGames } from "../../game-server/src/games/catalog";
import { seedRooms } from "../../cache/rpc/seed";
import { createRegistry } from "../../game-server/src/registry";
import { installUserCenter } from "../../game-server/src/core/history/user-center";
import { beginHandStats } from "../../game-server/src/core/room/features";
import { beginPublicRound, openedRound } from "../../shared/public-round";
import * as hundredHistory from "../../game-server/src/core/hundred/room-history";
import type { HundredHistoryRow } from "../../game-server/src/core/hundred/types";
import { nativeHistory as niuniuHistory } from "../../game-server/src/games/niuniu/history";
import { queryGameHistoryDetail } from "../../shared/game-history-detail";
import { queryHoldemReplay } from "../../shared/holdem-replay-store";
import { recordRoomHistory, pruneRoomHistory } from "../../game-server/src/games/holdem/history";
import { SEND as COMMON_SEND } from "../../game-server/src/messages";
import { PROTOCOL as MAHJONG } from "../../game-server/src/games/mahjong/messages";
import { SEND as NN } from "../../game-server/src/games/niuniu/messages";
import { SEND as SSS } from "../../game-server/src/games/sss/messages";
import { SEND as BJ } from "../../game-server/src/games/blackjack/messages";
import { SEND as SG } from "../../game-server/src/games/sgay/messages";
import { ZJH_SEND } from "../../game-server/src/games/zjh/messages";

const games = loadGames(),
  configs = seedRooms();
function fixture(game, roomType) {
  const cfg = configs.find((r) => Number(r.room_type) === roomType) || { room_type: roomType };
  const table = game.createTable(700000 + roomType, roomType, cfg);
  table.agentId = 7;
  table.currentInning = 3;
  table.inning = 3;
  table.smallBlind ||= 5;
  table.bigBlind ||= 10;
  const session: PlayerSession = {
    userId: 42,
    agentId: 7,
    currency: "CNY",
    name: "original-user",
    wallet: 1000,
  };
  const members = [42, 43].map((uid, pos) => ({
    uid,
    pos,
    name: "p" + uid,
    icon: "1",
    point: 1000,
    openingPoint: 1000,
    totalBet: 100,
    hole: roomType === 25 ? [0, 1, 2] : [0, 1],
    state: 1,
  }));
  table.members = members;
  const results = members.map((p, i) => ({
    uid: p.uid,
    pos: p.pos,
    isWin: i === 0,
    score: i ? -100 : 100,
    point: i ? 900 : 1100,
    xiaZhuData: 100,
    cardTypeId: 0,
    insuranceBet: 0,
    insuranceProfit: 0,
    handPais: p.hole.slice(),
    showCards: i ? [] : p.hole.slice(),
    handCardListWithLaiZi: [],
    handCards: [0, 1],
    groupCards: [],
    handResults: [{ handCards: [0, 1], xiaZhuData: 100, score: i ? -100 : 100 }],
    userName: p.name,
  }));
  const registry = createRegistry(),
    persisted = [],
    roomHistories = [];
  const runtime: GameRuntime = {
    env: "prod",
    registry,
    wallet: {
      stageFinalReports: (_table, records) => {
        persisted.push(...structuredClone(records));
      },
    },
    gateway: {
      writeUserCenter: async (rows) => ({ stored: rows.length, durable: true }),
      writeRoomHandHistory: async (rows) => {
        roomHistories.push(...structuredClone(rows));
        for (const report of persisted) {
          const room = roomHistories.find((entry) => entry.inningId === report.inningId);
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
          if (detail.replay) detail.replay.firstGameList = players;
          if (detail.nativeHistory?.row) {
            detail.nativeHistory.row.firstGameList = players;
            if (detail.nativeHistory.row.playerList) detail.nativeHistory.row.playerList = players;
          }
          report.players = players.map((player) => ({ uid: player.uid, score: player.score }));
          report.room = room.room;
          report.detail = detail;
        }
        return { stored: rows.length, durable: true, indexed: true };
      },
      getUserCenter: async (query) => ({
        records: structuredClone(
          persisted.filter(
            (r) =>
              r.userId === query.userId &&
              r.agentId === query.agentId &&
              r.currency === query.currency &&
              (!query.roomType || r.roomType === query.roomType) &&
              (!query.roomId || r.roomId === query.roomId) &&
              (!query.inning || r.inning === query.inning),
          ),
        ),
      }),
    },
    log: { error: (message) => assert.fail(String(message)) },
  };
  installUserCenter(runtime);
  registry.bind({}, session);
  registry.setTable(table.roomId, table, 7, game.id);
  table.hand = {
    participants: members,
    statsPlayers: members,
    players: members.map((p) => ({ ...p, member: p })),
    viewers: new Set([42, 43, 77]),
    board: [5, 6, 7],
    pot: 200,
    rules: table.roomRules,
    events: [{ uid: 42, operationType: 1, bet: 100 }],
    bankerPos: 0,
    comparison: { compareResults: [], scoreMap: { 42: 100, 43: -100 } },
    actionList: [{ banker: true, handResults: [{ handCards: [3, 4], score: 0 }] }],
    replayActions: [],
    replayEvents: [],
  };
  const publicResult =
    game.id === "mahjong"
      ? {
          resultList: results.map((r) => ({ ...r, name: r.userName, flowerFan: 0, gangFan: 0 })),
          winUid: 42,
          bankerPos: 0,
        }
      : undefined;
  const messages = [];
  const ctx = {
    table,
    session,
    runtime,
    send: (id, payload) => messages.push({ id, payload }),
    io: {},
  };
  return { table, session, runtime, registry, results, publicResult, persisted, messages, ctx };
}

const historyRequest = {
  24: NN.HISTORY,
  25: ZJH_SEND.GAME_BACK,
  27: SSS.HISTORY,
  31: BJ.HISTORY,
  32: SG.HISTORY,
  26: MAHJONG.jsmj.history,
  28: MAHJONG.csmj.history,
  30: MAHJONG.hzxl.history,
};

for (const game of games.list.filter((g) => g.kind === "hundred"))
  test(game.id + " completes a replay with no players connected", async (t) => {
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const roomType = game.roomTypes[0];
    const cfg = configs.find((row) => Number(row.room_type) === roomType);
    assert.ok(cfg);
    const table = game.createTable(700000 + roomType, roomType, cfg) as ReturnType<
      typeof game.createTable
    > & { hundredHistory?: HundredHistoryRow[] };
    table.agentId = 7;
    const registry = createRegistry();
    let allocated = 0;
    installUserCenter({ env: "prod", registry, bus: {
      redis: { async eval() { allocated++; return ["120"]; } },
    }, log: { error: (err) => assert.fail(String(err)) } });
    registry.setTable(table.roomId, table, 7, game.id);
    const io = { broadcast() {}, sendUser() {}, send() {}, forEachPlayer() {} };
    for (let i = 0; i < 12 && !table.hundredHistory?.length; i++) {
      await game.tick({ table, io });
      now = Math.max(now + 1000, table.phaseEndsAt || 0);
    }
    assert.equal(table.hundredHistory?.length, 1);
    const row = table.hundredHistory[0];
    assert.equal(allocated, 1);
    assert.equal(await openedRound(table, row.inning)?.ready, String(table.roomId) + "120");
    assert.deepEqual(row.viewers, []);
    const replay = hundredHistory.detail(
      { roomId: 700000 + roomType, hundredHistory: table.hundredHistory },
      42,
      row.inning,
    );
    assert.ok(Array.isArray(replay?.winAreaIds) && replay.winAreaIds.length);
  });

for (const game of games.list.filter((g) => g.kind === "normal" && g.id !== "holdem"))
  for (const roomType of game.roomTypes)
    test(
      "production " +
        game.id +
        " " +
        roomType +
        " keeps the room review available after settlement independently of the player report",
      async (t) => {
        let now = Date.now();
        t.mock.method(Date, "now", () => now);
        assert.ok(game.kind === "normal");
        const f = fixture(game, roomType);
        f.table.recordUserCenter(f.results, { publicResult: f.publicResult });
        await f.runtime.userCenterState.writeTask;
        assert.equal(f.persisted.length, 2);
        assert.ok(
          f.persisted.every((r) => r.detail.nativeHistory?.row && r.detail.nativeHistory?.events),
        );
        const hand = f.table.hand;
        const room = await import("../../game-server/src/games/" + game.id + "/room-history");
        if (game.id === "zjh") {
          room.recordHand(f.table, hand, f.results, { ctjhParams: {} });
        } else {
          room.record(f.table, hand, f.publicResult || f.results);
        }
        const getUserCenter = f.runtime.gateway.getUserCenter;
        f.runtime.gateway.getUserCenter = () => assert.fail("room menu queried player records");
        f.table.hand = null;
        f.table.members = [];
        assert.equal(
          await game.onMessage(fixtureGameContext(f.ctx), historyRequest[roomType], {}),
          true,
        );
        const payload = f.messages.at(-1).payload;
        if (roomType === 24 || roomType === 27) assert.equal(payload.dataInfo.currentInningNum, 3);
        else if (roomType === 31) {
          assert.equal(payload.currentInning, 3);
          assert.equal(payload.gameBackInfo.inningInfo[0][0].banker, true);
          assert.deepEqual(payload.gameBackInfo.inningInfo[0][0].handResults[0].handCards, [3, 4]);
        } else assert.equal(payload.playBackList[0].currentInningNum, 3);
        if (roomType === 24)
          for (const player of payload.dataInfo.firstGameList) {
            assert.equal(player.seeCardNo, payload.dataInfo.seeCardNo);
            assert.equal(player.posType, player.banker ? 1 : 0);
            assert.deepEqual(player.cardTypePokers, player.handPais);
          }
        if (game.developmentHistory) {
          assert.ok(
            game.developmentHistory.read(f.table, 3, 77),
            "spectator present at settlement",
          );
          assert.equal(game.developmentHistory.read(f.table, 3, 99), null);
        }
        now += 8 * 3600000;
        await game.onMessage(fixtureGameContext(f.ctx), historyRequest[roomType], {});
        const expired = f.messages.at(-1).payload;
        assert.equal(expired.totalNum ?? expired.total, 0);
        if (game.developmentHistory)
          assert.equal(game.developmentHistory.read(f.table, 3, 42), null);
        f.runtime.gateway.getUserCenter = getUserCenter;
        const http = await queryGameHistoryDetail(f.runtime, f.session, {
          gameRoomId: f.table.roomId,
          inningNum: 3,
          roomType,
        });
        assert.ok(http.exploitsInfoMsgs[0].roundList);
        assert.equal(
          JSON.parse(http.exploitsInfoMsgs[0].inningResults).length,
          roomType === 31 ? 3 : 2,
        );
        assert.equal(http.exploitsInfoMsgs[0].memberResults.length, 2);
        assert.ok(game.kind === "normal" && game.nativeHistory);
        const history = game.nativeHistory;
        await assert.rejects(
          () => history.query({ ...f.ctx, session: { ...f.session, agentId: 8 } }),
          /账户/,
        );
        await assert.rejects(() => history.query(f.ctx, { inningNum: 1.5 }), /范围/);
      },
    );

for (const game of games.list.filter((g) => g.kind === "hundred"))
  test(game.id + " room menu only serves the latest 100 settled innings from memory", async (t) => {
    const f = fixture(game, game.roomTypes[0]);
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    f.runtime.gateway.getUserCenter = () => assert.fail("room menu queried player records");
    const visible = new Map([[42, {}]]);
    for (let inning = 1; inning <= 101; inning++) {
      f.table.inning = inning;
      hundredHistory.record(f.table, { winAreaIds: [1] }, visible, new Map());
    }
    const request = async (id, body = {}) => {
      await game.onMessage(fixtureGameContext(f.ctx), id, body);
      return f.messages.at(-1).payload;
    };
    const expected = Array.from({ length: 100 }, (_, i) => i + 2);
    assert.deepEqual((await request(COMMON_SEND.REQUEST_100_RECORD)).list, expected);
    assert.deepEqual(
      (await request(COMMON_SEND.REQUEST_ONE_RECORD, { currInning: 1 })).list,
      expected,
    );
    assert.equal((await request(COMMON_SEND.REQUEST_ONE_RECORD, { currInning: 2 })).currInning, 2);
    f.session.userId = 99;
    assert.deepEqual((await request(COMMON_SEND.REQUEST_100_RECORD)).list, []);
    f.session.userId = 42;
    now += 24 * 3600000;
    assert.deepEqual((await request(COMMON_SEND.REQUEST_100_RECORD)).list, expected);
    assert.equal((await request(COMMON_SEND.REQUEST_ONE_RECORD, { currInning: 2 })).currInning, 2);
    f.table.inning++;
    hundredHistory.record(f.table, { winAreaIds: [1] }, visible, new Map());
    assert.deepEqual(
      (await request(COMMON_SEND.REQUEST_ONE_RECORD, { currInning: 2 })).list,
      Array.from({ length: 100 }, (_, i) => i + 3),
    );
    for (let i = 0; i < 101; i++) {
      f.table.inning++;
      hundredHistory.record(
        f.table,
        { winAreaIds: [1] },
        new Map([[91000001, { bot: true }]]),
        new Map(),
      );
    }
    assert.deepEqual(
      (await request(COMMON_SEND.REQUEST_100_RECORD)).list,
      Array.from({ length: 100 }, (_, i) => f.table.inning - 99 + i),
    );
    const unattended = await request(COMMON_SEND.REQUEST_ONE_RECORD, {
      currInning: f.table.inning,
    });
    assert.deepEqual(unattended.betDetailTableMap, {});
    assert.deepEqual(unattended.winAreaIds, [1]);
    f.registry.removeTable(f.table.roomId, 7, game.id);
    assert.deepEqual(f.table.hundredHistory, []);
  });

test("all player reports and the replay share the hand timestamp across a second boundary", async (t) => {
  const f = fixture(games.byRoomType.get(19), 19);
  let now = 1798453993999;
  t.mock.method(Date, "now", () => now);
  recordRoomHistory(f.table, f.table.hand, f.results);
  now += 50;
  f.table.recordUserCenter(f.results);
  await f.runtime.userCenterState.writeTask;
  assert.equal(f.table.history[0].innerEndTime, 1798453993999);
  assert.equal(f.persisted.length, 2);
  for (const row of f.persisted) assert.equal(row.endedAt, f.table.history[0].innerEndTime);
  f.table.currentInning++;
  recordRoomHistory(f.table, f.table.hand, f.results);
  assert.equal(f.table.history[1].innerEndTime, now);
});

test("one opening allocation supplies the room and both owners, including serial zero", async () => {
  const f = fixture(games.byRoomType.get(19), 19);
  const calls: unknown[][] = [];
  f.runtime.bus = { redis: {
    async eval(_script: string, ...args: unknown[]) {
      calls.push(args);
      return ["0"];
    },
  } };
  beginHandStats(f.table, f.table.members);
  beginHandStats(f.table, f.table.members);
  assert.equal(calls.length, 1);
  await openedRound(f.table, 3)!.ready;
  assert.equal(openedRound(f.table, 3)?.id, String(f.table.roomId) + "0");
  installUserCenter(f.runtime);
  beginPublicRound(f.table, 3);
  assert.equal(calls.length, 1);
  f.results[0].insuranceBet = 18;
  f.results[0].insuranceProfit = 108;
  f.table.hand.insurance = {
    offers: new Map([[42, { fullPool: 53, outs: [11, 12] }]]),
    purchases: new Map([[42, { amount: 18, profit: 108, hit: true }]]),
  };
  recordRoomHistory(f.table, f.table.hand, f.results);
  f.table.recordUserCenter(f.results);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await f.runtime.userCenterState.writeTask;
  assert.deepEqual(calls, [[2, "gogame:{public-round}:counter",
    "gogame:{public-round}:hand:" + f.table.userCenterRoomInstanceId + ":3"]]);
  const id = String(f.table.roomId) + "0";
  assert.equal(f.table.history[0].publicRoundId, id);
  assert.equal(f.persisted.length, 2);
  for (const row of f.persisted) {
    assert.equal(row.detail.replay.publicRoundId, id);
    assert.equal(row.inning, 3);
    assert.equal(row.detail.pot, 200);
    assert.equal(row.detail.totalInsurance, 18);
    assert.equal(row.detail.insurePot, row.userId === 42 ? 53 : undefined);
    assert.equal(row.detail.insuranceBet, row.userId === 42 ? 18 : undefined);
    assert.equal(row.detail.insuranceProfit, row.userId === 42 ? 108 : undefined);
    assert.equal(row.detail.insuranceHit, row.userId === 42 ? true : undefined);
    assert.equal(row.detail.outs, undefined);
  }
  const replay = await queryHoldemReplay(f.runtime, f.session, { roomId: f.table.roomId, roomType: 19 });
  assert.equal(replay.playBackList[0].publicRoundId, id);
  assert.equal(replay.playBackList[0].insurance, 18);
  assert.equal(calls.length, 1);
  f.table.currentInning++;
  beginHandStats(f.table, f.table.members);
  assert.equal(calls.length, 2);
});

test("a slow opening allocation cannot delay the confirmed room write or change the next hand", async () => {
  const f = fixture(games.byRoomType.get(19), 19);
  const pending = Promise.withResolvers<string[]>();
  let calls = 0, writes = 0;
  f.runtime.bus = { redis: { eval: () => ++calls === 1 ? pending.promise : Promise.resolve(["121"]) } };
  const write = f.runtime.gateway.writeRoomHandHistory;
  f.runtime.gateway.writeRoomHandHistory = (batch) => { writes++; return write(batch); };
  beginHandStats(f.table, f.table.members);
  recordRoomHistory(f.table, f.table.hand, f.results);
  f.table.recordUserCenter(f.results);
  await f.runtime.userCenterState.writeTask;
  assert.equal(writes, 1);
  assert.equal(calls, 1);
  f.table.currentInning++;
  beginHandStats(f.table, f.table.members);
  await openedRound(f.table, 4)!.ready;
  pending.resolve(["120"]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(openedRound(f.table, 4)?.id, String(f.table.roomId) + "121");
  assert.equal(f.table.history[0].publicRoundId, String(f.table.roomId) + "120");
  assert.equal(writes, 1);
});

test("production holdem replay preserves own holes and masks folded opponent cards after original report persistence", async () => {
  const f = fixture(games.byRoomType.get(19), 19);
  f.table.members[0].icon = 15;
  f.table.recordUserCenter(f.results);
  await f.runtime.userCenterState.writeTask;
  const ownerReport = f.persisted.find((r) => r.userId === 42)!;
  const ownerReplay = ownerReport.detail.replay.firstGameList.find((p) => p.uid === 42)!;
  assert.equal(
    ownerReplay.userIcon,
    "/avator/90013.png",
    "numeric native avatar ids use the client avatar path",
  );
  f.table.hand = null;
  const payload = await queryHoldemReplay(f.runtime, f.session, {
    roomId: f.table.roomId,
    roomType: 19,
    beginNum: -1,
    endNum: -1,
  });
  const players = payload.playBackList[0].firstGameList;
  assert.deepEqual(players.find((p) => p.uid === 42).handPais, [0, 1]);
  assert.ok(players.find((p) => p.uid === 43).handPais.every((card) => card === -1));
  assert.deepEqual(
    ownerReport.detail.replay.firstGameList.find((p) => p.uid === 43).handPais,
    [-1, -1],
  );
});

test("holdem room review stores all players' hands with hidden cards masked and an eight-hour bound", () => {
  const f = fixture(games.byRoomType.get(19), 19);
  f.results[0].insuranceBet = 25;
  f.results[0].insuranceProfit = -25;
  recordRoomHistory(f.table, f.table.hand, f.results, 10 * 60 * 60 * 1000);
  assert.equal(f.table.history.length, 1);
  const [hand] = f.table.history;
  assert.deepEqual(
    hand.firstGameList.map((player) => player.uid),
    [42, 43],
  );
  assert.deepEqual(hand.firstGameList[0].showCards, [0, 1]);
  assert.deepEqual(hand.firstGameList[1].showCards, [-1, -1]);
  assert.equal(hand.firstGameList[0].insuranceBet, 25);
  assert.equal(hand.firstGameList[0].insuranceProfit, -25);
  assert.equal(hand.firstGameList[0].winInsurance, -25);
  assert.equal(hand.firstGameList[0].totalInsuranceAmount, 25);
  assert.equal(hand.firstGameList[0].winInsuranceScore, -25);
  assert.equal(hand.gameRoomId, f.table.roomId);

  recordRoomHistory(f.table, f.table.hand, f.results, 20 * 60 * 60 * 1000);
  assert.equal(f.table.history.length, 1, "hands older than eight hours are pruned");
  assert.equal(f.table.history[0].innerEndTime, 20 * 60 * 60 * 1000);
  pruneRoomHistory(f.table, 29 * 60 * 60 * 1000);
  assert.deepEqual(f.table.history, [], "an expired replay is removed when the room is queried");
});

test("a native request for an older inning fetches its own ES range and preserves the latest inning header", async () => {
  const game = games.byRoomType.get(24),
    f = fixture(game, 24),
    queries = [];
  f.table.recordUserCenter(f.results);
  await f.runtime.userCenterState.writeTask;
  const original = f.persisted.find((r) => r.userId === 42),
    old = {
      ...original,
      inning: 1,
      detail: {
        ...original.detail,
        nativeHistory: {
          ...original.detail.nativeHistory,
          row: { ...original.detail.nativeHistory.row, currentInningNum: 1 },
        },
      },
    };
  f.runtime.gateway.getUserCenter = async (q) => {
    queries.push(q);
    return { records: [q.inning === 1 ? old : original] };
  };
  f.table.hand = null;
  const result = await niuniuHistory.query(f.ctx, { inningNum: 1 });
  assert.ok("dataInfo" in result && result.dataInfo);
  assert.equal(result.dataInfo.currentInningNum, 1);
  assert.equal(result.totalNum, 3);
  assert.equal(queries.length, 2);
  assert.equal(queries[1].inning, 1);
});
