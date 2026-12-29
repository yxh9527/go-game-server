import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import {
  createTexasTable,
  texasHistoryDetail,
  texasHistoryPayload,
} from "../../game-server/src/games/holdem/engine";
import { evaluate7 } from "../../game-server/src/games/holdem/cards";
import { adaptHoldemReplayResponse } from "../../hall/src/client/holdem-replay-response";

// The current historyContent prefab uses these main-bundle components, not
// DzpkHistoryDetail in the older Holdem-bundle panel. Exercise the real parser
// and renderer together with the server's actual detail/list payloads.
const bundle = adaptHoldemReplayResponse(
  fs.readFileSync(
    new URL("../../static/client/2.0.1279/assets/main/index.88f4e.js", import.meta.url),
    "utf8",
  ),
);

function method(module, anchor, next, context) {
  const moduleStart = bundle.indexOf("'" + module + "':[");
  const start = bundle.indexOf(anchor, moduleStart);
  const end = bundle.indexOf(next, start);
  assert.ok(moduleStart >= 0 && start >= moduleStart && end > start);
  return vm.runInNewContext("(" + bundle.slice(start + anchor.length, end) + ")", context);
}

function label() {
  return { string: "", node: {}, setString() {}, clean() {} };
}

function list() {
  return {
    cards: [],
    updateList(cards, bestFive = []) {
      this.cards = Array.from(cards);
      this.bestFive = Array.from(bestFive);
    },
    clear() {
      this.cards = [];
    },
  };
}

function rowRenderer(model) {
  const row: {
    node_titles: any[];
    lb_positionType: any;
    lb_name: any;
    lb_type: any;
    lb_totalWin: any;
    commonNd: any;
    superList_holds: any;
    superList_commons: any;
    [key: string]: any;
  } = {
    node_titles: [],
    lb_positionType: label(),
    lb_name: label(),
    lb_type: label(),
    lb_totalWin: label(),
    commonNd: { active: true },
    superList_holds: list(),
    superList_commons: list(),
    getCardTypeLangKey(data) {
      return "cardType" + data.cardType;
    },
  };
  const render = method(
    "HoldemHistoryOpenCardItem",
    "M['prototype']['updateObject']=",
    ",M['prototype']['clear']=",
    {
      J: ["", "BTN", "SB", "BB", "STR", "UTG", "UTG_1"],
      B: {
        default: {
          colorFromHex: (color) => color,
          limitLabelCharacters(target, name) {
            target.string = name;
          },
        },
      },
      D: { default: { transformLmCoinTrue: (score) => score / 100 } },
      E: { default: { userData: { uid: 10001 } } },
      F: { HoldemHistoryModel: {} },
      z: { SingleFactory: { getInstance: () => model } },
    },
  );
  row.update = (data, index = 0) => render.call(row, data, index);
  return row;
}

function replayTable() {
  const table = createTexasTable(700016, 19, { small_blind: 10, big_blind: 20 });
  const board = [1, 15, 29, 43, 6];
  const holes = [
    [9, 10],
    [22, 23],
    [35, 36],
    [48, 49],
    [12, 25],
    [38, 51],
  ];
  table.history.push({
    gameRoomId: table.roomId,
    currentInningNum: 1,
    pot: 240,
    forceShowCard: false,
    firstGameList: holes.map((hole, index) => {
      const evaluated = evaluate7([...hole, ...board]);
      return {
        uid: index + 1,
        userName: "Bot" + index,
        posName: index + 1,
        score: index === 0 ? 50 : -10,
        isWin: index === 0,
        openingPoint: 1000,
        cards: [...hole, ...board],
        handPais: hole,
        showCards: hole,
        commonPoker: board,
        cardTypeInfo: { cardTypeId: evaluated.cardTypeId, handCardList: evaluated.best5 },
        operateList: [],
      };
    }),
    secondGameList: [],
    roundEvents: [],
  });
  return table;
}

test("Holdem header sums all premiums once, regardless of insurance payout", () => {
  const table = replayTable();
  const players = table.history[0].firstGameList;
  const getIns = method("HoldemHistoryModel", "z['prototype']['getIns']=",
    ",z['prototype']['getGameReportData']=", {});
  const read = () => getIns.call({ _currentPlayBack: texasHistoryPayload(table).playBackList[0] });
  assert.equal(read(), 0);
  Object.assign(players[0], { insuranceBet: 18, insuranceProfit: 108, winInsuranceScore: 108 });
  assert.equal(read(), 18);
  Object.assign(players[1], { totalInsuranceAmount: 27, winInsuranceScore: -27 });
  assert.equal(read(), 45);
  players[0].insuranceProfit = -18;
  assert.equal(read(), 45);
});

test("Holdem history displays and copies the selected room and inning as one ID", () => {
  const table = replayTable();
  table.history.push({ ...table.history[0], currentInningNum: 2, innerEndTime: Date.now(), publicRoundId: "7000160" });
  const hands = texasHistoryPayload(table).playBackList;
  let selected = hands[0];
  const model = {
    getGameId: () => table.roomId,
    getCurrentPlayBack: () => selected,
    getReplayRoundId: method("HistoryModelBase", "z['prototype']['getReplayRoundId']=",
      ",z['prototype']['getGameId']=", {}),
  };
  for (const [panel, symbol] of [["HistoryPanelExt", "a0"], ["HistoryPanel", "a4"]]) {
    const start = bundle.indexOf("'" + panel + "':[");
    const anchor = "this['gamblingLb']['setString']('common','game_id_with_number',(";
    const labelStart = bundle.indexOf(anchor, start);
    const labelEnd = bundle.indexOf(",this['curPageTitle']", labelStart);
    assert.ok(labelStart > start && labelEnd > labelStart);
    const render = vm.runInNewContext("(function(){" + bundle.slice(labelStart, labelEnd) + "})");
    let displayed: unknown, copied: unknown;
    const context = {
      historyModel: model,
      gamblingLb: { setString: (_group: string, _key: string, value: unknown) => { displayed = value; } },
    };
    const tips = { default: { showMoveColorTips() {}, getLangText() {} } };
    const copy = method(panel, symbol + "['prototype']['onCopy']=", "," + symbol + "['prototype']['onEnable']=", {
      N: { default: { instance: { copyText(value: unknown) { copied = value; } } } }, P: tips, V: tips,
    });
    for (const hand of hands) {
      selected = hand;
      render.call(context);
      copy.call(context);
      const expected = hand.currentInningNum === 2 ? "7000160" : "7000161";
      assert.equal(displayed, expected);
      assert.equal(copied, expected);
      assert.equal(model.getGameId(), 700016);
    }
  }
});

test("dedicated replay panels display the selected hand ID instead of the room ID", () => {
  for (const [folder, module] of [
    ["Holdem", "DzpkHistoryPanel"], ["Zjh", "ZjhHistoryPanel"], ["Sgay", "SgayHistoryPanel"],
    ["KszQznn", "kszQznnHistoryPanel"], ["Dzjh", "DzjhHistoryPanel"],
    ["Dznn", "gameHistory"], ["Guandan", "GDGameHistory"],
  ]) {
    const directory = new URL("../../static/client/2.0.1279/assets/" + folder + "/", import.meta.url);
    const file = fs.readdirSync(directory).find((entry) => /^index\..+\.js$/.test(entry))!;
    const source = adaptHoldemReplayResponse(fs.readFileSync(new URL(file, directory), "utf8"));
    const start = source.indexOf("'" + module + "':[");
    const end = source.indexOf("cc['_RF']['pop']()", start);
    const code = source.slice(start, end);
    const select = code.match(/(this\['_curInningData'\]=(\w+),this\['roundIdLb'\]\['string'\]=.+?)(?=,(?:this\['respReportData'\]|\[0x2\]))/);
    assert.ok(select, folder);
    const run = vm.runInNewContext("(function(" + select[2] + "){" + select[1] + "})", {
      O: { default: { formatText: (_group: string, _key: string, id: string) => id } },
    });
    const view = { replayRoomId: 704864, roundIdLb: label() };
    for (const inning of [5, 12]) {
      run.call(view, { currentInningNum: inning });
      assert.ok(view.roundIdLb.string.endsWith("704864" + inning), folder);
    }
    assert.equal(adaptHoldemReplayResponse(source), source);
    new vm.Script(source);
  }
});

test("Niuniu uses the inning returned in the replay detail", () => {
  const directory = new URL("../../static/client/2.0.1279/assets/Qznn/", import.meta.url);
  const file = fs.readdirSync(directory).find((entry) => /^index\..+\.js$/.test(entry))!;
  const source = adaptHoldemReplayResponse(fs.readFileSync(new URL(file, directory), "utf8"));
  const render = source.match(/O\['mGameId'\]\['string'\]=.+?(?=,O\['mRoomId'\])/);
  assert.ok(render);
  const run = vm.runInNewContext("(function(O,P){" + render[0] + "})", {
    C: { default: { getLangTextFmt: (_group: string, _key: string, id: string) => id } },
  });
  const view = { mGameId: label() };
  run(view, { gameRoomId: 704864, dataInfo: { currentInningNum: 12 } });
  assert.equal(view.mGameId.string, "70486412");
  run(view, { gameRoomId: 704864, dataInfo: { currentInningNum: 12, publicRoundId: "704864789" } });
  assert.equal(view.mGameId.string, "704864789");
  assert.equal(adaptHoldemReplayResponse(source), source);
});

test("shared and blackjack history models use the selected inning and keep the room ID", () => {
  const base = method("HistoryModelBase", "z['prototype']['getReplayRoundId']=",
    ",z['prototype']['getGameId']=", {});
  const blackjack = method("BjkHistoryModel", "q['prototype']['getReplayRoundId']=",
    ",q['prototype']['getGameId']=", {});
  const roomId = 704864;
  const getGameId = () => roomId;
  assert.equal(base.call({ getGameId, getCurrentPlayBack: () => ({ currentInningNum: 8 }) }),
    "7048648");
  assert.equal(blackjack.call({ getGameId, getCurrentPlayBack: () => ({ currentInning: 12 }) }),
    "70486412");
  assert.ok(bundle.includes("'gameRoomId':this['historyModel']['getGameId']()"));
  assert.ok(bundle.includes("'game_id_with_number',(this['_model']['getReplayRoundId']"));
});

test("observer replay without showdown completes native parsing without revealing either player hand", () => {
  const table = replayTable(),
    stored = table.history[0];
  stored.firstGameList = stored.firstGameList.slice(0, 2).map((player, index) => ({
    ...player,
    showCards: [-1, -1],
    cardTypeInfo: undefined,
    cardTypeId: 0,
    score: index === 0 ? 10 : -10,
    operateList: index === 0 ? [] : [{ operate: 6, gameState: 4 }],
  }));
  stored.roundEvents = [{ uid: 2, operationType: 6, gameState: 4, pot: 20, bet: 0 }];
  const before = structuredClone(table.history),
    replay = texasHistoryPayload(table).playBackList[0],
    detail = texasHistoryDetail(table, 1);
  assert.ok(
    JSON.parse(detail.exploitsInfoMsgs[0].roundList).every((row) => row.operationType !== 11),
    "uncontested hand has no fabricated SHOW",
  );
  let result;
  const model = {
    _stageAndOptsMap: new Map(),
    gameRecordDetailMap: {},
    _currentPlayBack: replay,
    getMemberInfo(uid) {
      return this.detailData.memberResults.find((row) => row.uid === uid);
    },
    recordDetailCallBack(summary, timeline, showdown) {
      result = { summary, timeline, showdown };
    },
  };
  const parse = method(
    "HoldemHistoryModel",
    "z['prototype']['onPushRecordDetail']=",
    ",z['prototype']['checkToShowSendCards']=",
    {
      q: { GameState: { BET_FRONT: 1, BET_BLIND: 2, BET_PERFLOP: 4 } },
      v: { default: { userData: { uid: 10001 } } },
      w: { default: { SHOW: 11 } },
    },
  );
  assert.doesNotThrow(() => parse.call(model, detail));
  assert.ok(result);
  assert.equal(result.showdown, undefined, "no publicly revealed showdown panel");
  assert.deepEqual(Array.from(result.summary.cardList), stored.firstGameList[0].commonPoker);
  assert.ok(
    JSON.parse(detail.exploitsInfoMsgs[0].inningResults).every(
      (row) => row.handPais.length === 0 && !row.cardTypeInfo,
    ),
  );
  assert.deepEqual(table.history, before);
});

test("original Holdem parser renders two hole cards and five board cards for six players", () => {
  const table = replayTable();
  const replay = texasHistoryPayload(table).playBackList[0];
  const detail = texasHistoryDetail(table, 1);
  let stage;
  const model = {
    _stageAndOptsMap: new Map(),
    gameRecordDetailMap: {},
    _currentPlayBack: replay,
    getCurrentPlayBack() {
      return this._currentPlayBack;
    },
    getUserScoreData(uid) {
      return this._currentPlayBack.firstGameList.find((player) => player.uid === uid);
    },
    getMemberInfo(uid) {
      return this.detailData.memberResults.find((player) => player.userInfo.uid === uid);
    },
    recordDetailCallBack(summary, timeline, showdown) {
      stage = showdown;
    },
  };
  const parse = method(
    "HoldemHistoryModel",
    "z['prototype']['onPushRecordDetail']=",
    ",z['prototype']['checkToShowSendCards']=",
    {
      q: { GameState: { BET_FRONT: 1, BET_BLIND: 2, BET_PERFLOP: 4 } },
      v: { default: { userData: { uid: 10001 } } },
      w: { default: { SHOW: 11 } },
    },
  );
  parse.call(model, detail);
  assert.equal(stage.playerList.length, 6);
  assert.deepEqual(Array.from(stage.cardList), table.history[0].firstGameList[0].commonPoker);
  const row = rowRenderer(model);
  for (let index = 0; index < stage.playerList.length; index++) {
    const player = stage.playerList[index];
    // op=46 handPais is the two hole cards, not the evaluated five-card hand.
    assert.equal(player.holdCards.length, 2);
    assert.equal(player.commonCards.length, 5);
    row.superList_commons.updateList(player.commonCards);
    row.commonNd.active = true;
    row.update(player, index);
    const stored = table.history[0].firstGameList.find((entry) => entry.uid === player.uid);
    assert.deepEqual(row.superList_holds.cards, stored.showCards);
    assert.deepEqual(row.superList_commons.cards, stored.commonPoker);
    assert.equal(
      new Set<any>([...row.superList_holds.cards, ...row.superList_commons.cards]).size,
      7,
    );
    assert.equal(model.getUserScoreData(player.uid).cardTypePokers.length, 5);
    const highlighted = [row.superList_holds, row.superList_commons].flatMap((list) =>
      list.cards.filter((card) => list.bestFive.includes(card)),
    );
    assert.equal(highlighted.length, 5);
    assert.deepEqual(
      highlighted.slice().sort((a, b) => a - b),
      stored.cardTypeInfo.handCardList.slice().sort((a, b) => a - b),
    );
  }
});

for (const storedCount of [2, 5, 7]) {
  test("server adapts " + storedCount + " stored cards to the original detail contract", () => {
    const table = replayTable();
    const stored = table.history[0].firstGameList[0];
    stored.handPais =
      storedCount === 2
        ? (stored.showCards as number[]).slice()
        : storedCount === 5
          ? stored.cardTypeInfo.handCardList.slice()
          : stored.cards.slice();
    const before = structuredClone(table.history);
    const player = texasHistoryPayload(table).playBackList[0].firstGameList[0];
    const detail = JSON.parse(texasHistoryDetail(table, 1).exploitsInfoMsgs[0].inningResults)[0];
    const row = rowRenderer({
      getUserScoreData: () => player,
      getCurrentPlayBack: () => ({ firstGameList: [player] }),
    });
    row.update({
      uid: 1,
      posName: 1,
      name: "Bot",
      cardType: detail.cardTypeId,
      score: detail.score,
      holdCards: detail.handPais,
      commonCards: detail.commonPokerList,
    });
    assert.deepEqual(row.superList_holds.cards, stored.showCards);
    assert.deepEqual(row.superList_commons.cards, stored.commonPoker);
    assert.deepEqual(detail.cardTypeInfo.handCardList, stored.cardTypeInfo.handCardList);
    assert.deepEqual(table.history, before);
  });
}

test("reusing an active showdown row clears previous cards without revealing hidden cards", () => {
  const player = { uid: 1, score: 50, cardTypePokers: [9, 15, 29, 43, 6] };
  const row = rowRenderer({
    getUserScoreData: () => player,
    getCurrentPlayBack: () => ({ firstGameList: [player] }),
  });
  row.update({
    uid: 1,
    posName: 1,
    name: "Bot",
    cardType: 2,
    score: 50,
    holdCards: [9, 10],
    commonCards: [1, 15, 29, 43, 6],
  });
  assert.equal(row.superList_holds.cards.length, 2);
  assert.equal(row.superList_commons.cards.length, 5);
  row.update({
    uid: 1,
    posName: 1,
    name: "Bot",
    cardType: null,
    score: 50,
    holdCards: [-1, -1],
    commonCards: [],
  });
  assert.deepEqual(row.superList_holds.cards, []);
  assert.deepEqual(row.superList_commons.cards, []);
});
