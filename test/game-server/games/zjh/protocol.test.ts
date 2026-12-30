import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import { ZjhGame } from "../../../../game-server/src/games/zjh/ZjhGame";
import { ZJH_OP as OP, ZJH_PUSH as MSG, ZJH_SEND } from "../../../../game-server/src/games/zjh/messages";
import * as engine from "../../../../game-server/src/games/zjh/engine";
import { compareWithSuit, evaluate3 } from "../../../../game-server/src/games/zjh/hand";
import { fairCodeDetail } from "../../../../game-server/src/core/fair/fair-code";

function fixture(count = 3, cfg: Record<string, any> = {}) {
  const game = new ZjhGame();
  const table = game.createTable(25010000, 25, { ante: 10, carry_min: 100, ...cfg });
  table.members = Array.from({ length: count }, (_, i) => ({
    uid: i + 1,
    pos: i,
    point: 1000,
    name: "p" + i,
  }));
  table.observers = [{ uid: 99 }];
  const messages = [];
  const io = {
    env: "dev",
    broadcast(id, data) {
      messages.push({ id, data: structuredClone(data) });
    },
    sendUser(uid, id, data) {
      messages.push({ uid, id, data: structuredClone(data) });
    },
  };
  engine.beginHand(io, table);
  const act = (op, data?: any, extra: Record<string, any> = {}, uid = table.hand.actorUid) =>
    engine.onZjhAction(
      io,
      table,
      { userId: uid },
      { operation: op, ...(data == null ? {} : { operationData: data }), ...extra },
    );
  const roundTwo = () => {
    while (table.hand?.round === 1) act(OP.CALL);
  };
  return { game, table, messages, io, act, roundTwo };
}

test("client action constants, round payload, deal privacy and action recipients match the wire contract", () => {
  assert.deepEqual(
    [
      OP.ANTE,
      OP.FOLD,
      OP.CALL,
      OP.RAISE,
      OP.SHOW,
      OP.ALL_IN,
      OP.LOOK,
      OP.COMPARE,
      OP.DISUSE,
      OP.FOLLOW_ALWAYS,
    ],
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  );
  const f = fixture();
  assert.ok(f.messages.find((m) => m.id === 3261).data.uidList.length === 3);
  assert.equal(f.messages.find((m) => m.id === MSG.ROUND_INFO).data, 1);
  assert.ok(
    f.messages
      .find((m) => m.id === MSG.DEAL_DI)
      .data.every((p) => p.cardList.every((c) => c === -1)),
  );
  const options = f.messages.find((m) => m.id === MSG.OPERATION);
  assert.equal(options.uid, f.table.hand.actorUid);
  assert.ok(
    options.data.every(
      (o) => Number.isFinite(o.data.score) && typeof o.data.isEnable === "boolean",
    ),
  );
  assert.ok(
    !f.messages.some(
      (m) => [MSG.OPERATION, MSG.PRE_OPERATION].includes(m.id) && (!m.uid || m.uid === 99),
    ),
  );
});

test("hand initialization keeps funded seat identities for carry and settlement owners", () => {
  const game = new ZjhGame(),
    table = game.createTable(25010000, 25, { ante: 10, carry_min: 100 });
  const seats = [
    { uid: 1, pos: 0, point: 1000 },
    { uid: 2, pos: 1, point: 1000 },
  ];
  table.members = seats;
  engine.beginHand({ broadcast() {}, sendUser() {} }, table);
  assert.equal(table.members, seats);
  assert.equal(table.hand.participants[0], seats[0]);
  assert.equal(table.hand.participants[1], seats[1]);
  assert.equal(table.hand.statsPlayers[0], seats[0]);
  const before = seats[0].point;
  seats[0].point += 500;
  assert.equal(table.hand.participants[0].point, before + 500);
});

test("calls complete a circle instead of settling, look doubles the next cost without extending the clock", () => {
  const f = fixture();
  f.roundTwo();
  assert.equal(f.table.hand.round, 2);
  const uid = f.table.hand.actorUid,
    before = f.table.hand.deadline;
  f.act(OP.LOOK);
  assert.equal(f.table.hand.deadline, before);
  assert.equal(f.messages.find((m) => m.id === MSG.SEE_CARD).uid, uid);
  const p = engine.participants(f.table).find((p) => p.uid === uid);
  assert.equal(engine.callAmount(f.table, p), 20);
  const point = p.point;
  f.act(OP.CALL, 0.2);
  assert.equal(p.point, point - 20);
  assert.equal(f.messages.filter((m) => m.id === MSG.ACTION_BET).at(-1).data.currentBetScore, 20);
});

for (const [mode, visible] of [
  [2, 2],
  [5, 1],
]) {
  test(`partial-open mode ${mode} preserves private cards on deal, request, reconnect and LOOK`, () => {
    const f = fixture(3, { play_mode: mode });
    const deals = f.messages.filter((m) => m.id === MSG.DEAL_DI);
    assert.equal(deals.length, 4);
    for (const message of deals) {
      assert.ok(message.uid, "deals must be private");
      for (const hand of message.data) {
        const own = hand.uid === message.uid;
        assert.equal(hand.cardList.filter((c) => c >= 0).length, own ? visible : 0);
        if (own)
          assert.deepEqual(
            hand.cardList.slice(0, visible),
            f.table.members.find((p) => p.uid === hand.uid).hole.slice(0, visible),
          );
      }
    }
    const uid = f.table.hand.actorUid;
    const checkSnapshot = (expected) => {
      const frames = [];
      engine.pushPlayingSnapshot((id, data) => frames.push({ id, data }), f.table, { userId: uid });
      for (const p of frames.find((m) => m.id === 3260).data.memberDeskInfos) {
        assert.equal(
          p.handPais.filter((c) => c >= 0).length,
          p.uid === uid && expected === 3 ? 3 : 0,
        );
      }
      if (expected < 3)
        assert.equal(
          frames.find((m) => m.id === 3282).data.handCard.filter((c) => c >= 0).length,
          expected,
        );
      engine.onHandCardReq(
        (id, data) => assert.equal(data.handCard.filter((c) => c >= 0).length, expected),
        f.table,
        { userId: uid },
      );
    };
    checkSnapshot(visible);
    assert.equal(
      engine.callAmount(
        f.table,
        engine.participants(f.table).find((p) => p.uid === uid),
      ),
      10,
    );
    f.roundTwo();
    f.act(OP.LOOK, undefined, {}, uid);
    checkSnapshot(3);
    assert.equal(
      engine.callAmount(
        f.table,
        engine.participants(f.table).find((p) => p.uid === uid),
      ),
      20,
    );
    while (f.table.hand) f.act(OP.CALL);
    assert.equal(
      f.table.members.reduce((s, p) => s + p.point, 0) + (f.table.taxCollected || 0),
      3000,
    );
  });
}

test("partial snapshot hydration uses the original non-animated hand response", () => {
  const f = fixture(3, { play_mode: 5 });
  const uid = f.table.hand.actorUid;
  const source = fs.readFileSync(
    new URL("../../../../static/client/2.0.1279/assets/Zjh/index.df153.js", import.meta.url),
    "utf8",
  );
  const anchor = "W['prototype']['onPushSelfHandCard']=";
  const start = source.indexOf(anchor) + anchor.length;
  const end = source.indexOf(",W['prototype']['onPushSelfSeeCard']", start);
  const rendered = [];
  const render = vm.runInNewContext("(" + source.slice(start, end) + ")", {
    cc: {
      app: {
        gameRoom: {
          isLoginIngRoom: false,
          getIsOb: () => false,
          getMyMemberInfo: () => ({}),
          getIsJoinGame: () => true,
        },
      },
      isValid: () => true,
    },
    H: { default: { userData: { uid } } },
    setTimeout: (fn) => fn(),
  });
  const ui: { node: any; [key: string]: any } = {
    node: {},
    setSelfCard(cards) {
      this.cards = cards;
    },
    reflashUserHolds: (data) => rendered.push(data),
  };
  for (let repeat = 0; repeat < 3; repeat++) {
    const frames = [];
    engine.pushPlayingSnapshot((id, data) => frames.push({ id, data }), f.table, { userId: uid });
    const snapshot = frames.find((m) => m.id === 3260).data;
    assert.ok(
      snapshot.memberDeskInfos.every((p) => p.handPais.every((c) => c < 0)),
      "snapshot cannot turn partial cards into a show-card event",
    );
    const response = frames.find((m) => m.id === 3282).data;
    render.call(ui, response);
    assert.equal(ui.cards.filter((c) => c >= 0).length, 1);
    assert.equal(rendered.at(-1).isAni, false);
  }
  const observerFrames = [];
  engine.pushPlayingSnapshot((id, data) => observerFrames.push({ id, data }), f.table, {
    userId: 99,
  });
  assert.ok(!observerFrames.some((m) => m.id === 3282));
});

test("unknown, nonfinite, spoofed and stale amount actions cannot move chips or turn", () => {
  const f = fixture();
  const initial = JSON.stringify(f.table);
  for (const data of [NaN, Infinity, -1, 0, 100, "invalid"]) f.act(OP.CALL, data);
  f.act(900);
  f.act(OP.CALL, 0.1, { uid: 99 });
  f.act(OP.CALL, 0.1, {}, 99);
  f.act(OP.LOOK, 0, {}, 99);
  assert.equal(JSON.stringify(f.table), initial);
});

for (const play_mode of [2, 3, 5]) {
  test("first circle allows looking and only then comparing in mode " + play_mode, () => {
    const f = fixture(3, { play_mode, force_show_card: false });
    const option = (op: number) => f.messages.findLast(m => m.id === MSG.OPERATION).data
      .find(item => item.operation === op)?.data;
    const actor = f.table.members.find(p => p.uid === f.table.hand.actorUid);
    const rival = f.table.members.find(p => p !== actor);
    const before = actor.point, pot = f.table.hand.pot;
    assert.equal(engine.zjhConf(f.table).ctjhParams.mustMenRound, 0);
    assert.equal(engine.extraRoomInfo(f.table).ctjh.allowCompareMen, false);
    assert.equal(option(OP.LOOK).isEnable, true);
    assert.deepEqual(option(OP.COMPARE), { score: 20, isEnable: false });
    assert.equal(f.act(OP.COMPARE, 0, { targetUid: rival.uid }), false);
    assert.equal(f.act(OP.LOOK), true);
    assert.equal(f.table.hand.actorUid, actor.uid);
    assert.equal(f.table.hand.round, 1);
    assert.equal(option(OP.LOOK), undefined);
    assert.deepEqual(option(OP.COMPARE), { score: 40, isEnable: true });
    assert.deepEqual(f.messages.filter(m => m.id === MSG.SEE_CARD).map(m => m.uid), [actor.uid]);
    const reconnect = [];
    engine.pushPlayingSnapshot((id, data) => reconnect.push({ id, data }), f.table, { userId: actor.uid });
    assert.deepEqual(reconnect.find(m => m.id === MSG.OPERATION).data
      .find(item => item.operation === OP.COMPARE).data, { score: 40, isEnable: true });
    assert.equal(f.act(OP.COMPARE, 0, { targetUid: actor.uid }, rival.uid), false);
    assert.equal(f.act(OP.COMPARE, 0, { targetUid: 99 }), false);
    assert.equal(actor.point, before);
    assert.equal(f.act(OP.COMPARE, 0, { targetUid: rival.uid }), true);
    assert.equal(actor.point, before - 40);
    assert.equal(f.table.hand.pot, pot + 40);
    assert.equal(f.messages.filter(m => m.id === MSG.BIPAI_RESULT).length, 1);
  });
}

test("waiting several circles never enables a blind comparison", () => {
  const f = fixture(2);
  while (f.table.hand.round < 4) f.act(OP.CALL);
  const actor = engine.participants(f.table).find(p => p.uid === f.table.hand.actorUid)!;
  const targetUid = f.table.members.find(p => p !== actor).uid;
  const pot = f.table.hand.pot;
  assert.equal(engine.actionOptions(f.table, actor).find(o => o.operation === OP.COMPARE).data.isEnable, false);
  assert.equal(f.act(OP.COMPARE, 0, { targetUid }), false);
  assert.equal(f.table.hand.pot, pot);
  assert.equal(f.act(OP.LOOK), true);
  assert.equal(f.act(OP.COMPARE, 0, { targetUid }), true);
});

test("comparison after looking still requires enough chips after a raise", () => {
  const f = fixture(2);
  f.act(OP.RAISE);
  f.act(OP.LOOK);
  const actor = engine.participants(f.table).find(p => p.uid === f.table.hand.actorUid)!;
  const targetUid = f.table.members.find(p => p !== actor).uid;
  actor.point = 79;
  const compare = () => engine.actionOptions(f.table, actor).find(o => o.operation === OP.COMPARE).data;
  assert.deepEqual(compare(), { score: 80, isEnable: false });
  assert.equal(f.act(OP.COMPARE, 0, { targetUid }), false);
  assert.equal(actor.point, 79);
  actor.point = 80;
  assert.deepEqual(compare(), { score: 80, isEnable: true });
  assert.equal(f.act(OP.COMPARE, 0, { targetUid }), true);
  assert.equal(actor.point, 0);
});

test("compare uses targetUid, validates it before payment, resolves suits and marks loser as disused", () => {
  const f = fixture();
  f.roundTwo();
  f.act(OP.LOOK);
  const actor = f.table.members.find((p) => p.uid === f.table.hand.actorUid);
  const target = f.table.members.find((p) => p !== actor);
  actor.hole = [39, 12, 24];
  target.hole = [26, 25, 11]; // Equal A,K,Q; spade ace wins.
  const pot = f.table.hand.pot;
  for (const id of [99, actor.uid, -1]) f.act(OP.COMPARE, 0, { targetUid: id });
  assert.equal(f.table.hand.pot, pot);
  f.act(OP.COMPARE, 0, { targetUid: target.uid });
  assert.equal(f.table.hand.pot, pot + 40);
  assert.ok(target.folded);
  assert.equal(target.lastOperation, OP.DISUSE);
  const compare = f.messages.find((m) => m.id === MSG.BIPAI_RESULT).data;
  assert.equal(compare.target, target.uid);
  assert.equal(compare.winner, actor.uid);
  assert.ok(compareWithSuit(evaluate3(actor.hole), evaluate3(target.hole)) > 0);
});

test("comparison pauses block overlapping actions and survive reconnect", async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const f = fixture();
  f.roundTwo();
  f.act(OP.LOOK);
  const hand = f.table.hand,
    actor = hand.participants.find((p) => p.uid === hand.actorUid);
  const target = hand.participants.find((p) => p.uid !== actor.uid);
  f.act(OP.COMPARE, 0, { targetUid: target.uid });
  assert.deepEqual(hand.comparisonPause, { fromUid: actor.uid, until: now + 3500 });
  const afterCompare = f.messages.length,
    balances = hand.participants.map((p) => p.point);
  f.act(OP.CALL);
  f.act(OP.FOLD);
  f.act(OP.COMPARE, 0, { targetUid: target.uid });
  assert.equal(f.messages.length, afterCompare);
  assert.deepEqual(
    hand.participants.map((p) => p.point),
    balances,
  );
  const reconnect = [];
  engine.pushPlayingSnapshot((id, data) => reconnect.push({ id, data }), f.table, {
    userId: actor.uid,
  });
  assert.ok(reconnect.some((m) => m.id === 3260));
  assert.ok(
    !reconnect.some((m) => [MSG.OPERATION, MSG.OPERATION_PLAYER, MSG.PRE_OPERATION].includes(m.id)),
  );
  const reloaded = engine;
  now += 3499;
  reloaded.tickPlaying(f.io, f.table, now);
  assert.equal(
    f.messages.length,
    afterCompare,
    "no next action/settlement before native panel closes",
  );
  now++;
  reloaded.tickPlaying(f.io, f.table, now);
  assert.equal(f.table.hand, hand);
  assert.equal(hand.comparisonPause, undefined);
  assert.equal(
    hand.deadline,
    now + f.table.betTime * 1000,
    "next player gets the full action clock",
  );
  assert.equal(f.messages.filter((m) => m.id === MSG.BIPAI_RESULT).length, 1);
  assert.ok(f.messages.slice(afterCompare).some((m) => m.id === MSG.OPERATION_PLAYER));
});

test("last comparison settles only after the animation and a concurrent departure cannot skip it", (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const f = fixture(2);
  f.roundTwo();
  f.act(OP.LOOK);
  const actor = f.table.members.find((p) => p.uid === f.table.hand.actorUid);
  const target = f.table.members.find((p) => p.uid !== actor.uid);
  f.act(OP.COMPARE, 0, { targetUid: target.uid });
  const hand = f.table.hand;
  assert.equal(f.messages.filter((m) => m.id === MSG.INNING_RESULT).length, 0);
  const winner = hand.participants.find((p) => !p.folded);
  engine.foldIfPlaying(f.io, f.table, winner.uid);
  assert.equal(f.table.hand, hand, "exit cannot destroy the active comparison animation");
  now += 3500;
  engine.tickPlaying(f.io, f.table, now);
  assert.equal(f.table.hand, null);
  assert.equal(f.messages.filter((m) => m.id === MSG.INNING_RESULT).length, 1);
  assert.equal(
    f.table.members.reduce((sum, p) => sum + p.point, 0) + (f.table.taxCollected || 0),
    2000,
  );
});

test("folding and removed seats preserve committed chips and all participant results", () => {
  const f = fixture();
  const departed = f.table.members.find((p) => p.uid === f.table.hand.actorUid);
  engine.foldIfPlaying(f.io, f.table, departed.uid);
  const cash = departed.point;
  f.table.members = f.table.members.filter((p) => p !== departed);
  while (f.table.hand) f.act(OP.CALL);
  const results = f.messages.find((m) => m.id === MSG.INNING_RESULT).data;
  assert.equal(results.length, 3);
  assert.equal(results.find((p) => p.uid === departed.uid).score, -10);
  assert.equal(
    results.reduce((sum, p) => sum + p.score + p.tax, 0),
    0,
  );
  assert.equal(
    f.table.members.reduce((sum, p) => sum + p.point, cash) + (f.table.taxCollected || 0),
    3000,
  );
  assert.equal(f.table.roomFeatures.players.get(departed.uid).totalHands, 1);
  assert.equal(f.table.roomFeatures.totalHands, 1);
});

for (const departure of [false, true]) {
  test(`fold-show rule reveals immediately${departure ? " when leaving the table" : " on fold"} and survives snapshots`, () => {
    const f = fixture(3, { play_mode: 5, force_show_type: 1 });
    const p = f.table.members.find((p) => p.uid === f.table.hand.actorUid);
    const cards = p.hole.slice();
    f.messages.length = 0;
    if (departure) engine.foldIfPlaying(f.io, f.table, p.uid);
    else f.act(OP.FOLD);
    const shows = f.messages.filter((m) => m.id === MSG.SHOWCARD);
    assert.equal(shows.length, 1, "fold must reveal before the other two players finish");
    assert.deepEqual(shows[0].data.holeCardList, cards);
    assert.equal(shows[0].uid, undefined, "the reveal is public");
    assert.ok(f.table.hand, "the other players still have their hand");
    assert.equal(f.messages[0].id, MSG.ACTION_BET, "acknowledge the fold before showing cards");
    if (departure) f.table.members = f.table.members.filter((m) => m !== p);
    for (const uid of [p.uid, 99]) {
      const frames = [];
      engine.pushPlayingSnapshot((id, data) => frames.push({ id, data }), f.table, { userId: uid });
      const infos = frames.find((m) => m.id === 3260).data.memberDeskInfos;
      const shown = infos.find((m) => m.uid === p.uid);
      assert.equal(shown.isShow, true);
      assert.deepEqual(shown.showCards, cards);
      assert.deepEqual(shown.handPais, cards);
      assert.ok(
        infos.filter((m) => m.uid !== p.uid).every((m) => m.handPais.every((c) => c === -1)),
      );
    }
    f.messages.length = 0;
    engine.foldIfPlaying(f.io, f.table, p.uid);
    while (f.table.hand) f.act(OP.CALL);
    assert.ok(
      !f.messages.some((m) => m.id === MSG.SHOWCARD && m.data.uid === p.uid),
      "settlement must not replay the fold reveal",
    );
    const result = f.messages
      .find((m) => m.id === MSG.INNING_RESULT)
      .data.find((m) => m.uid === p.uid);
    assert.deepEqual(result.showCards, cards);
    assert.equal(result.score, -10);
  });
}

test("end-of-hand-only and disabled reveal configurations do not expose a fold early", () => {
  for (const cfg of [{ force_show_type: 0 }, { force_show_card: 0, force_show_type: 1 }]) {
    const f = fixture(3, { play_mode: 5, ...cfg });
    assert.equal(engine.ctjhParams(f.table).forceShowType, cfg.force_show_type);
    f.messages.length = 0;
    f.act(OP.FOLD);
    assert.ok(!f.messages.some((m) => m.id === MSG.SHOWCARD));
  }
});

test("all-in reveal publishes the hand immediately", () => {
  const f = fixture(3, { play_mode: 5, force_show_type: 2 });
  const p = f.table.members.find((p) => p.uid === f.table.hand.actorUid);
  p.point = 5;
  f.messages.length = 0;
  f.act(OP.ALL_IN);
  assert.deepEqual(f.messages.find((m) => m.id === MSG.SHOWCARD).data.holeCardList, p.hole);
  assert.equal(p.publicCards, true);
});

test("short stack all-in completes with finite nonnegative balances and conserved chips", () => {
  const f = fixture(3);
  const p = f.table.members.find((p) => p.uid === f.table.hand.actorUid);
  const removed = p.point - 5;
  p.point = 5;
  f.act(OP.ALL_IN, 0);
  assert.equal(p.point, 0);
  let turns = 0;
  while (f.table.hand && turns++ < 100) f.act(OP.CALL);
  assert.ok(turns < 100);
  assert.equal(
    f.table.members.reduce((s, p) => s + p.point, removed) + (f.table.taxCollected || 0),
    3000,
  );
  const result = f.messages.find((m) => m.id === MSG.INNING_RESULT).data;
  assert.equal(
    result.reduce((s, p) => s + p.score + p.tax, 0),
    0,
  );
});

test("follow-always toggles a preselection and does not fold or pay on the setting message", () => {
  const f = fixture(2),
    p = f.table.members[0];
  const point = p.point;
  f.act(OP.FOLLOW_ALWAYS, 0, {}, p.uid);
  assert.equal(p.point, point);
  assert.equal(p.folded, false);
  assert.equal(p.followAlways, true);
  f.act(OP.FOLLOW_ALWAYS, 0, {}, p.uid);
  assert.equal(p.followAlways, false);
});

test("actor never receives waiting controls on turns, look, toggle or reconnect", () => {
  const f = fixture();
  const check = () => {
    const actor = f.table.hand.actorUid;
    assert.ok(f.messages.some((m) => m.id === MSG.OPERATION && m.uid === actor));
    assert.ok(!f.messages.some((m) => m.id === MSG.PRE_OPERATION && m.uid === actor));
    for (const p of f.table.members.filter((p) => p.uid !== actor)) {
      assert.ok(f.messages.some((m) => m.id === MSG.PRE_OPERATION && m.uid === p.uid));
    }
  };
  check();
  while (f.table.hand.round === 1) {
    f.messages.length = 0;
    f.act(OP.CALL);
    check();
  }
  f.messages.length = 0;
  f.act(OP.LOOK);
  check();
  const actor = f.table.hand.actorUid;
  f.messages.length = 0;
  f.act(OP.FOLLOW_ALWAYS);
  assert.ok(!f.messages.some((m) => m.id === MSG.PRE_OPERATION && m.uid === actor));
  for (const uid of [...f.table.members.map((p) => p.uid), 99]) {
    const frames = [];
    engine.pushPlayingSnapshot((id, data) => frames.push({ id, data }), f.table, { userId: uid });
    assert.equal(
      frames.some((m) => m.id === MSG.OPERATION),
      uid === actor,
    );
    assert.equal(
      frames.some((m) => m.id === MSG.PRE_OPERATION),
      uid !== actor && uid !== 99,
    );
  }
  const waiting = f.table.members.find((p) => p.uid !== actor);
  f.messages.length = 0;
  f.act(OP.FOLLOW_ALWAYS, 0, {}, waiting.uid);
  assert.equal(f.messages.at(-1).id, MSG.PRE_OPERATION);
  assert.equal(f.messages.at(-1).data[0].data.isEnable, true);
  waiting.point = 0;
  const frames = [];
  engine.pushPlayingSnapshot((id, data) => frames.push({ id, data }), f.table, {
    userId: waiting.uid,
  });
  assert.ok(!frames.some((m) => m.id === MSG.PRE_OPERATION));
});

test("reconnect snapshot supplies pot and own looked cards; observers and fair codes keep hidden cards private", () => {
  const f = fixture(2, { force_show_card: 0 });
  f.roundTwo();
  f.act(OP.LOOK);
  const uid = f.table.hand.actorUid;
  const frames = [];
  engine.pushPlayingSnapshot((id, data) => frames.push({ id, data }), f.table, { userId: uid });
  const snapshot = frames.find((m) => m.id === 3260).data;
  assert.equal(snapshot.pot, f.table.hand.pot);
  assert.deepEqual(
    snapshot.memberDeskInfos.find((p) => p.uid === uid).handPais,
    f.table.members.find((p) => p.uid === uid).hole,
  );
  assert.ok(snapshot.memberDeskInfos.find((p) => p.uid !== uid).handPais.every((c) => c === -1));
  for (const p of f.table.members)
    assert.equal(
      f.game.roomInfo(f.table).memberList.find((s) => s.uid === p.uid).point - p.totalBet,
      p.point,
    );
  frames.length = 0;
  engine.pushPlayingSnapshot((id, data) => frames.push({ id, data }), f.table, { userId: 99 });
  assert.ok(
    frames
      .find((m) => m.id === 3260)
      .data.memberDeskInfos.every((p) => p.handPais.every((c) => c < 0)),
  );
  assert.ok(!frames.some((m) => m.id === MSG.OPERATION));
  f.act(OP.FOLD);
  assert.ok(
    f.messages.find((m) => m.id === MSG.INNING_RESULT).data.every((p) => p.handPais.length === 0),
  );
  assert.ok(fairCodeDetail(f.table, 99, 1).pokerList.every((p) => p.secretKey === ""));
});

test("replay detail preserves ordered circles, profiles and three-card hands, pages are isolated by viewer", () => {
  const f = fixture();
  while (f.table.hand) f.act(OP.CALL);
  engine.beginHand(f.io, f.table);
  f.act(OP.FOLD);
  f.act(OP.FOLD);
  const page = (n, uid = 99) => engine.historyPayload(f.table, { beginNum: n, endNum: n }, uid);
  assert.equal(page(0).playBackList[0].currentInningNum, 1);
  assert.equal(page(1).playBackList[0].currentInningNum, 2);
  assert.equal(page(0).totalNum, 2);
  assert.equal(page(0, 12345).playBackList.length, 0);
  assert.equal(engine.historyDetail(f.table, 1, 12345), null);
  const detail = engine.historyDetail(f.table, 1, 99).exploitsInfoMsgs[0];
  const results = JSON.parse(detail.inningResults),
    events = JSON.parse(detail.roundList);
  assert.ok(results.every((p) => p.name && p.icon && p.handPais.length === 3));
  assert.deepEqual(
    [...new Set<any>(events.map((e) => e.currentRounds))],
    [0, 1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.ok(events.every((e, i) => !i || e.pot >= events[i - 1].pot));
});

const bundle = fs.readFileSync(
  new URL("../../../../static/client/2.0.1279/assets/Zjh/index.df153.js", import.meta.url),
  "utf8",
);
function originalMethod(name, globals) {
  const anchor = "['prototype']['" + name + "']=",
    start = bundle.indexOf(anchor) + anchor.length;
  const end = bundle.indexOf(",Y['prototype']", start);
  return vm.runInNewContext("(" + bundle.slice(start, end) + ")", globals);
}

test("original client compares in the first circle after looking, directly or by selecting a rival", () => {
  for (const count of [2, 3]) {
    const f = fixture(count, { force_show_card: 0 });
    assert.equal(f.act(OP.LOOK), true);
    const uid = f.table.hand.actorUid;
    const rivals = f.table.members.filter(p => p.uid !== uid);
    const marks = rivals.map(() => {
      const event = { customEventData: 0 };
      return { active: false, event, getComponent: () => ({ clickEvents: [event] }) };
    });
    const ui = {
      bipaiMarks: { active: false, children: marks },
      playButtonClick() {},
      getLocalIndex: (id) => id - 1,
      seatPosToPos: () => ({}),
    };
    const globals = {
      cc: {
        Button: {},
        app: { gameRoom: { getJoinGameMembers: () => f.table.members.map(p => ({
          userInfo: { uid: p.uid }, lastOperation: p.lastOperation,
        })) } },
        Canvas: { instance: { getComponentInChildren: () => ({ seatList: f.table.members }) } },
      },
      N: { default: {} }, J: { default: { userData: { uid } } },
      E: { default: { ZJH_BANDON: OP.FOLD, ZJH_DISUSE: OP.DISUSE } },
      R: { ZJH_COMPARE_CARD: OP.COMPARE },
      G: { default: { SEND: { ZJH_SEND_ACTION: ZJH_SEND.ACTION } } },
      F: { default: { instance: { send(id, request) {
        assert.equal(id, ZJH_SEND.ACTION);
        assert.equal(request.uid, uid);
        assert.equal(request.targetUid, rivals.at(-1).uid);
        assert.equal(engine.onZjhAction(f.io, f.table, { userId: uid }, request), true);
      } } } },
    };
    originalMethod("onBipaiClick", globals).call(ui, {});
    if (count === 3) {
      assert.ok(ui.bipaiMarks.active && marks.every(mark => mark.active));
      originalMethod("onTouchBipaiMark", globals).call(ui, {}, marks.at(-1).event.customEventData);
    }
    assert.equal(f.messages.filter(m => m.id === MSG.BIPAI_RESULT).length, 1);
    assert.equal(ui.bipaiMarks.active, false);
  }
});

test("original client action handler renders server amounts without NaN", () => {
  const f = fixture();
  const p = f.table.members.find((p) => p.uid === f.table.hand.actorUid);
  const node = () => {
    const component = { interactable: false, node: {} };
    return {
      active: false,
      getComponent: () => component,
      getComponentInChildren: () => component,
      parent: { getComponentsInChildren: () => [] },
    };
  };
  const ui: {
    actionBtns: any;
    preActionToggles: any;
    preAbandonToggle: any;
    preGendaodiToggle: any;
    chipCountLb: any;
    btnPosition: any[][];
    _actionBtnSort: number[];
    [key: string]: any;
  } = {
    actionBtns: node(),
    preActionToggles: { node: node() },
    preAbandonToggle: {},
    preGendaodiToggle: {},
    checkToShowPreActionTips() {},
    chipCountLb: { node: { parent: {} } },
    btnPosition: Array.from({ length: 10 }, (_, n) => Array(n)),
    _actionBtnSort: [6, 8, 2, 7, 4, 3, 10],
    showSelfHead() {},
  };
  for (const key of ["qipai", "bipai", "look", "cuopai", "genzhu", "jiazhu", "gendaodi", "allIn"]) {
    ui[key + "Btn"] = node();
    ui[key + "Label"] = {};
  }
  const room = {
    isLoginIngRoom: false,
    getTuoguan: () => false,
    getRoomInfo: () => ({ playMode: 3 }),
    getMyMemberInfo: () => p,
    getJoinGameMembers: () => f.table.members,
  };
  const globals = {
    cc: {
      app: { gameRoom: room },
      Button: {},
      Canvas: {
        instance: {
          getComponentInChildren: () => ({ getSeatByUid: () => ({ clearActionStatus() {} }) }),
        },
      },
    },
    N: { default: {} },
    B: { default: {} },
    J: { default: { userData: { uid: p.uid } } },
    H: { default: { transformLmCoinTrue: (n) => String(n / 100) } },
    K: { Zjh_audio: { ins: { caozuo() {} } } },
    M: {
      default: {
        pushDebugLog() {},
        sendDebugLog(...args) {
          assert.fail(args.join(" "));
        },
      },
    },
    R: {
      ZJH_BANDON: 2,
      ZJH_FOLLOW: 3,
      ZJH_ADD: 4,
      ZJH_SHOW: 5,
      ZJH_ALLIN: 6,
      ZJH_SEE_CARD: 7,
      ZJH_COMPARE_CARD: 8,
      ZJH_GENDAODI: 10,
    },
  };
  ui.hideBtns = originalMethod("hideBtns", globals);
  ui.preActionToggles.node.active = true; // Waiting panel from the previous player's turn.
  const render = () => {
    for (const m of f.messages.filter((m) => m.uid === p.uid)) {
      if (m.id === MSG.OPERATION)
        originalMethod("refalshOperationBtns", globals).call(ui, structuredClone(m.data));
      if (m.id === MSG.PRE_OPERATION)
        originalMethod("refalshPreOperationBtns", globals).call(ui, m.data);
    }
  };
  render();
  assert.equal(ui.genzhuLabel.string, "0.1");
  assert.equal(ui.bipaiBtn.getComponent().interactable, false);
  assert.equal(ui.bipaiLabel.string, "0.2");
  assert.equal(ui._reqCount, 0.2);
  assert.equal(ui.lookBtn.active, true);
  assert.equal(ui.jiazhuBtn.active, true);
  assert.equal(ui.actionBtns.active, true);
  assert.equal(
    ui.preActionToggles.node.active,
    false,
    "3726 must not be followed by actor 3780 that reopens the overlay",
  );
  f.messages.length = 0;
  f.act(OP.LOOK);
  render();
  assert.equal(ui.bipaiBtn.getComponent().interactable, true);
  assert.equal(ui.bipaiLabel.string, "0.4");
  assert.equal(ui.lookBtn.active, false);
  assert.equal(
    ui.preActionToggles.node.active,
    false,
    "looking at cards keeps only the action panel visible",
  );
});

test("original common Zjh history model parses all circles and three-card settlement rows", () => {
  const f = fixture();
  f.roundTwo();
  f.act(OP.LOOK);
  while (f.table.hand) f.act(OP.CALL);
  const main = fs.readFileSync(
    new URL("../../../../static/client/2.0.1279/assets/main/index.88f4e.js", import.meta.url),
    "utf8",
  );
  const module = main.slice(main.indexOf("'HistoryModelBase':["));
  const anchor = "['prototype']['onPushRecordDetail']=",
    start = module.indexOf(anchor) + anchor.length;
  const end = module.indexOf(",z['prototype']", start);
  const parse = vm.runInNewContext("(" + module.slice(start, end) + ")");
  const detail = engine.historyDetail(f.table, 1, 99);
  const model: { gameRecordDetailMap: any; _currentPlayBack: any; [key: string]: any } = {
    gameRecordDetailMap: {},
    _currentPlayBack: { pot: detail.exploitsInfoMsgs[0].pot },
  };
  parse.call(model, detail);
  assert.equal(model.inningResults.length, 3);
  assert.ok(model.inningResults.every((p) => p.handPais.length === 3 && p.icon && p.name));
  assert.equal(model._roundList.length, 9);
  assert.ok(
    model._roundList.every((round) => Number.isFinite(round.startPot) && round.list.length > 0),
  );
});

test("archived Zjh actions render through the original history name formatter, including old records", () => {
  const f = fixture();
  f.roundTwo();
  f.act(OP.LOOK);
  while (f.table.hand) f.act(OP.CALL);
  const saved = JSON.stringify(f.table.history);
  f.table.members.forEach((p) => {
    p.name = "changed after hand";
  });
  const main = fs.readFileSync(
    new URL("../../../../static/client/2.0.1279/assets/main/index.88f4e.js", import.meta.url),
    "utf8",
  );
  const source = main.slice(main.indexOf("'ZjhHisDetaiActItem':["));
  const extract = (text, anchor, end, globals: Record<string, any> = {}) => {
    const start = text.indexOf(anchor) + anchor.length;
    return vm.runInNewContext("(" + text.slice(start, text.indexOf(end, start)) + ")", globals);
  };
  const limitLabelCharacters = extract(
    main,
    "h['limitLabelCharacters']=",
    ",h['getComponentInSelfOrAncestors']",
  );
  const globals = {
    cc: { Layout: {} },
    A: { SingleFactory: { getInstance: () => ({ getBankerUid: () => 0 }) } },
    F: { ZjhHistoryModel: {} },
    B: { default: { limitLabelCharacters, colorFromHex: (c) => c } },
    D: { default: { getLangText: (_bundle, key) => key } },
    E: { default: { userData: { uid: 99 } } },
    k: { ZJHGameOptNames: {} },
  };
  const render = extract(
    source,
    "L['prototype']['updateObject']=",
    ",L['prototype']['getFrameId']",
    globals,
  );
  const setupName = extract(
    source,
    "L['prototype']['setupName']=",
    ",L['prototype']['onClickOpNd']",
    globals,
  );
  const label = () => ({ node: { width: 100, x: 0 }, _forceUpdateRenderData() {} });
  const ui = {
    setupName,
    getFrameId: () => 0,
    opBgFrames: [],
    bankerNode: {},
    nameLabel: label(),
    text: label(),
    amountLb: label(),
    potLab: label(),
    pkWinLoseLb: label(),
    opSprite: { node: { getComponent: () => ({}) } },
  };
  const events = JSON.parse(engine.historyDetail(f.table, 1, 99).exploitsInfoMsgs[0].roundList);
  const oldEvent = { ...events[0] };
  delete oldEvent.nickName;
  assert.throws(() => render.call(ui, oldEvent), /trim is not a function/);
  for (const event of events) {
    assert.equal(event.nickName, "p" + (event.uid - 1));
    render.call(ui, event);
    assert.equal((ui.nameLabel as any).string, event.nickName);
    assert.ok(!/NaN/.test((ui.amountLb as any).string + (ui.potLab as any).string));
  }
  assert.equal(JSON.stringify(f.table.history), saved, "queries do not rewrite saved hands");
  const p = f.table.history[0].players[0];
  p.userInfo.name = "";
  p.name = null;
  const fallback = JSON.parse(
    engine.historyDetail(f.table, 1, 99).exploitsInfoMsgs[0].roundList,
  ).find((e) => e.uid === p.uid);
  assert.equal(fallback.nickName, String(p.uid));
  render.call(ui, fallback);
});
