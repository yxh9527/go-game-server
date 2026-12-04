import test from "node:test";
import assert from "node:assert/strict";
import {
  projectSeatMessage,
  restoreSeatRequest,
  needsSeatViewRefresh,
} from "../../../game-server/src/core/seat-view.ts";
import type {
  SeatViewTable,
  SeatViewSession,
  SeatViewRow,
} from "../../../game-server/src/core/seat-view-types.ts";
import type { RoomState, PlayerSession } from "../../../shared/types.ts";
import { coreHelperFixture } from "../../fixtures/hot-core-helpers.mts";

function fixture(gameId = "zjh") {
  const table: SeatViewTable = {
    kind: "normal",
    gameId,
    agentId: 7,
    roomId: 700001,
    roomRules: { maxPeople: 7 },
    members: [
      { uid: 42, pos: 2, point: 1000 },
      { uid: 43, pos: 6, point: 1000 },
    ],
  };
  const session: SeatViewSession = { userId: 99 };
  return { table, session, room: table as unknown as RoomState, player: session as PlayerSession };
}

test("seat projection contracts keep unknown wire data and rotate only original integer coordinate fields", () => {
  for (const game of ["zjh", "niuniu", "sss", "blackjack", "sgay"]) {
    const f = fixture(game),
      cards = [-1, -1, -1],
      rows = [
        { uid: 42, pos: 2, displaySeat: 2, cardList: cards },
        { uid: 43, pos: 6, cardList: cards },
      ];
    const input = {
      memberList: rows,
      memberDeskInfos: rows,
      bankerPos: 6,
      players: rows,
      actionList: rows,
      settleList: rows,
    };
    const before = structuredClone(input),
      projected = projectSeatMessage(f.room, f.player, 2206, input) as SeatViewRow;
    const expected = game === "blackjack" ? 6 : 0;
    assert.equal((projected.memberList as { pos: number }[])[0].pos, game === "blackjack" ? 3 : 0);
    // Blackjack sorts the projected room seats, while deal/snapshot arrays retain their order.
    assert.equal(
      (projected.memberDeskInfos as { pos: number; cardList: unknown }[])[0].pos,
      expected,
    );
    assert.equal((projected.memberDeskInfos as { cardList: unknown }[])[0].cardList, cards);
    assert.equal(projected.bankerPos, game === "blackjack" ? 3 : 4);
    assert.deepEqual(input, before);
    assert.equal(f.table.members[0].pos, 2);
    const boundary = [
      null,
      0,
      "2",
      { pos: "2" },
      { pos: -1 },
      { pos: 7 },
      { pos: 1.5 },
      { pos: NaN },
      { displaySeat: 2 },
    ];
    const mapped = projectSeatMessage(f.room, f.player, 3606, boundary) as (
      SeatViewRow | null | number | string
    )[];
    assert.deepEqual(mapped.slice(0, 8), boundary.slice(0, 8));
    assert.equal((mapped[8] as SeatViewRow).displaySeat, game === "blackjack" ? 6 : 2);
    const request = { position: 0, pos: "2", untouched: cards },
      restored = restoreSeatRequest(f.room, f.player, 5003, request) as SeatViewRow;
    assert.equal(restored.position, game === "blackjack" ? 3 : 2);
    assert.equal(restored.pos, "2");
    assert.equal(restored.untouched, cards);
    assert.equal(request.position, 0);
    assert.equal(projectSeatMessage(f.room, f.player, 3746, input), input);
    assert.equal(restoreSeatRequest(f.room, f.player, 5004, request), request);
  }
  const f = fixture(),
    verify = () => {
      // @ts-expect-error Wire message IDs are numeric.
      projectSeatMessage(f.room, f.player, "2206", {});
      // @ts-expect-error Uninterpreted wire output does not promise a memberList shape.
      projectSeatMessage(f.room, f.player, 2206, {}).memberList;
      // @ts-expect-error A restore preserves unknown fields without promising position is numeric.
      restoreSeatRequest(f.room, f.player, 5003, { position: "2" }).position;
      // @ts-expect-error Original member coordinates have a numeric provider contract.
      const member: SeatViewTable["members"][number] = { pos: "2", point: 1 };
      void member;
    };
  void verify;
});

test("seat offsets remain owned by each original connection and reset only at the original room and hand boundaries", () => {
  const f = fixture();
  f.table.members.unshift(
    { uid: 41, pos: 0, point: 0 },
    { uid: 40, pos: 1, point: 1, carryDeadline: 1 },
  );
  projectSeatMessage(f.room, f.player, 2206, {});
  assert.equal(f.session.seatView!.offset, 2);
  const original = f.session.seatView;
  f.table.hand = { participants: [{ uid: 43 }] };
  f.table.members[2].pendingDeparture = true;
  assert.equal(needsSeatViewRefresh(f.room, f.player), false);
  assert.equal(f.session.seatView, original);
  const fresh: PlayerSession = { userId: 100 };
  projectSeatMessage(f.room, fresh, 2206, {});
  assert.equal(fresh.seatView!.offset, 6);
  f.table.hand = null;
  assert.equal(needsSeatViewRefresh(f.room, f.player), true);
  projectSeatMessage(f.room, f.player, 2206, {});
  assert.equal(f.session.seatView!.offset, 6);
  f.table.agentId = 8;
  f.table.members = [{ uid: 50, pos: 4, point: 100 }];
  projectSeatMessage(f.room, f.player, 2206, {});
  assert.equal(f.session.seatView!.key, "8/zjh/700001");
  assert.equal(f.session.seatView!.offset, 4);
  assert.equal(fresh.seatView!.offset, 6);
  f.table.members = [];
  projectSeatMessage(f.room, f.player, 2206, {});
  assert.equal(f.session.seatView!.offset, 0);
});

test("casino point payloads keep carried and wallet semantics and bypass ordinary seat projection", () => {
  const f = fixture("blackjack");
  f.table.playMode = 1;
  f.session.userId = 42;
  f.session.wallet = 300;
  f.table.members[0].casinoWalletSession = {};
  assert.equal(projectSeatMessage(f.room, f.player, 9212, { point: 12 }), 1300);
  f.table.members[0].casinoWalletSession = null;
  assert.equal(projectSeatMessage(f.room, f.player, 9212, { point: 12 }), 1000);
  f.session.userId = 99;
  assert.equal(projectSeatMessage(f.room, f.player, 9212, { point: 12 }), 12);
  assert.equal(projectSeatMessage(f.room, f.player, 9212, 13), 13);
  const marker = { raw: true };
  assert.equal(projectSeatMessage(f.room, f.player, 9212, { point: marker }), marker);
  const payload = { pos: 2 };
  assert.equal(projectSeatMessage(f.room, f.player, 2206, payload), payload);
  assert.equal(restoreSeatRequest(f.room, f.player, 5003, payload), payload);
  assert.equal(needsSeatViewRefresh(f.room, f.player), false);
  assert.equal(f.session.seatView, undefined);
});

test("actual replaced seat helpers reuse the same session offset without moving stored seats or changing masked cards", async () => {
  const hot = coreHelperFixture();
  try {
    hot.write(0);
    const old = (await hot.load(
      "core/seat-view.ts",
      0,
    )) as typeof import("../../../game-server/src/core/seat-view.ts");
    const f = fixture("blackjack"),
      cards = [-1, -1],
      payload = { players: [{ uid: 42, pos: 2, displaySeat: 2, cardList: cards }] };
    old.projectSeatMessage(f.room, f.player, 2206, {});
    const view = f.session.seatView;
    hot.write(1);
    const next = (await hot.load("core/seat-view.ts", 1)) as typeof old;
    assert.notEqual(next.projectSeatMessage, old.projectSeatMessage);
    const first = old.projectSeatMessage(f.room, f.player, 4553, payload) as typeof payload;
    const second = next.projectSeatMessage(f.room, f.player, 4553, payload) as typeof payload;
    assert.deepEqual(first, second);
    assert.equal(second.players[0].pos, 6);
    assert.equal(second.players[0].displaySeat, 6);
    assert.equal(second.players[0].cardList, cards);
    assert.equal(f.session.seatView, view);
    assert.equal(f.table.members[0].pos, 2);
    assert.equal(payload.players[0].pos, 2);
    assert.deepEqual(next.restoreSeatRequest(f.room, f.player, 5003, { pos: 6 }), { pos: 2 });
    assert.equal(next.needsSeatViewRefresh(f.room, f.player), false);
  } finally {
    hot.close();
  }
});
