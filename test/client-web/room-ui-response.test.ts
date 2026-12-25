import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { browserFunctionSource } from "../../shared/browser-function-source";
import {
  adaptRoomUiResponse,
  preventSeatedRoomExit,
  transferTournamentRoom,
} from "../../hall/src/client/room-ui-response";

const main = fs.readFileSync(
  new URL("../../static/client/2.0.1279/assets/main/index.88f4e.js", import.meta.url),
  "utf8",
);
const zjh = fs.readFileSync(
  new URL("../../static/client/2.0.1279/assets/Zjh/index.df153.js", import.meta.url),
  "utf8",
);

test("native competition transfer resolves an authenticated route and reconnects to its actual owner before joining", async () => {
  const connections = [],
    sent = [],
    requests = [],
    handlers = new Map(),
    room = { _conf: { roomId: 81000001, mttId: 900, domain: "old:8445" } },
    globals: { [key: string]: any } = {};
  const context = {
    room,
    globals,
    opType: 4,
    codes: { SEND: { SEND_JOIN_ROOM: 2102 }, PUSH: { ROOM_TYPE_RESULT: 2202 } },
    events: { on: (code, fn) => handlers.set(code, fn), offTarget: () => handlers.clear() },
    ui: { showLoading() {}, closeAllLoading() {}, showMoveTips: assert.fail },
    sockets: {
      connectRoomSocket(conf, ready) {
        connections.push(conf);
        ready();
      },
      send(code, payload) {
        sent.push({ code, payload });
        handlers.get(2202)();
      },
    },
  };
  const transfer = vm.runInNewContext("(" + browserFunctionSource(transferTournamentRoom) + ")", {
    URLSearchParams,
    AbortSignal,
    setTimeout,
    clearTimeout,
    location: { search: "?userId=10002&userToken=test-token&mttId=900" },
    window: { __GOGAME_ENDPOINTS__: { hall_url: "https://hall.test" } },
    fetch: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return {
        ok: true,
        json: async () => ({
          msgCode: 200,
          data: {
            roomId: 81000003,
            roomType: 101,
            mttId: 900,
            domain: "new:8447",
            shield: "new:8447",
          },
        }),
      };
    },
  });
  await transfer(0, 81000003, false, context);
  assert.equal(requests[0].body.token, "test-token");
  assert.equal(requests[0].url, "https://hall.test/api/internal/v1/game-room-route");
  assert.equal(connections[0].domain, "new:8447");
  assert.equal(sent[0].code, 2102);
  assert.equal(sent[0].payload.roomId, 81000003);
  assert.equal(room._conf.domain, "new:8447");
  assert.equal(globals.roomId, 81000003);
  const adapted = adaptRoomUiResponse(main);
  assert.ok(adapted.includes("GOGAME_MTT_TRANSFER_V2"));
  new vm.Script(adapted);
});

function onShowHandler(bundle, context) {
  const marker = "aE['prototype']['onShowBtnsClick']=";
  const method = bundle.indexOf(marker),
    start = method + marker.length,
    end = bundle.indexOf(",aE['prototype']['onSettingInGameClick']=", start);
  assert.ok(method >= 0 && end > start);
  return vm.runInNewContext("(" + bundle.slice(start, end) + ")", context);
}

test("room options no-op after the current game room has been destroyed", () => {
  const adapted = adaptRoomUiResponse(main);
  assert.equal(adaptRoomUiResponse(adapted), adapted);
  const click = onShowHandler(adapted, { cc: { app: { gameRoom: { getRoomInfo: () => null } } } });
  const panel = {
    btnLayer: { active: true },
    init() {
      assert.fail("must not initialize against a destroyed room");
    },
  };
  assert.doesNotThrow(() => click.call(panel));
  assert.equal(panel.btnLayer.active, false);
});

test("room options retain their normal behavior while a room is active", () => {
  const sent = [],
    dispatched = [],
    gameRoom = {
      getRoomInfo: () => ({ roomId: 7 }),
      getSitdownMembers: () => [],
      isRoomEnded: false,
    };
  const click = onShowHandler(adaptRoomUiResponse(main), {
    cc: { app: { gameRoom } },
    a2: { default: { instance: { send: (id, payload) => sent.push({ id, payload }) } } },
    a3: { default: { SEND: { DATA_REPORT: 1130 } } },
  });
  const panel = {
    btnLayer: { active: false },
    init(value) {
      assert.equal(value, false);
    },
    playButtonClick() {},
    dispatchEventAll(value) {
      dispatched.push(value);
    },
  };
  click.call(panel, null, false);
  assert.equal(panel.btnLayer.active, true);
  assert.deepEqual(dispatched, ["set_GameTuoguan"]);
  assert.equal(sent.length, 0);
});

test("Zjh inning start diagnostic is logged without the console error stack", () => {
  const adapted = adaptRoomUiResponse(zjh);
  assert.notEqual(adapted, zjh);
  assert.equal(adapted.includes("console['error']('----------',az)"), false);
  assert.equal(adaptRoomUiResponse(adapted), adapted);
  new vm.Script(adapted);
  assert.equal(
    fs.readFileSync(
      new URL("../../static/client/2.0.1279/assets/Zjh/index.df153.js", import.meta.url),
      "utf8",
    ),
    zjh,
  );
});

test("seated cash-game exits show a stand-first prompt, including after folding; observers and hundred exits proceed", () => {
  for (const type of [19, 24, 25, 26, 27, 28, 30, 31, 32, 50, 51, 52, 58, 59, 60, 62]) {
    const tips = [],
      room = {
        _conf: { roomType: type },
        getRoomInfo: () => ({ roomType: type }),
        getMyMemberInfo: () => ({ uid: 42, lastOperation: 6, folded: true }),
      };
    const expected = type < 50;
    assert.equal(
      preventSeatedRoomExit(room, (message) => tips.push(message)),
      expected,
    );
    assert.equal(tips.length, Number(expected));
    room.getMyMemberInfo = () => null;
    assert.equal(
      preventSeatedRoomExit(room, () => assert.fail("observer can exit")),
      false,
    );
  }
});

test("native common exit button cannot open the old fold-and-leave confirmation while seated", () => {
  const source = adaptRoomUiResponse(main),
    marker = "aE['prototype']['onExitRoomClick']=",
    a = source.indexOf(marker) + marker.length,
    b = source.indexOf(",aE['prototype']", a);
  let tips = 0;
  const click = vm.runInNewContext("(" + source.slice(a, b) + ")", {
    cc: {
      app: {
        gameRoom: {
          _conf: { roomType: 25 },
          getRoomInfo: () => ({ roomType: 25 }),
          getMyMemberInfo: () => ({ uid: 42 }),
        },
      },
    },
    __require: (name) => ({
      default: {
        showMoveTips(message) {
          assert.ok(message.includes("下局站起"));
          tips++;
        },
      },
    }),
    Z() {
      assert.fail("old confirmation must not run or send leave");
    },
  });
  click.call({});
  assert.equal(tips, 1);
  assert.equal(adaptRoomUiResponse(source), source);
});

test("both native Qznn exit callbacks enforce the same stand-first rule", () => {
  const qznn = fs.readFileSync(
      new URL("../../static/client/2.0.1279/assets/Qznn/index.134d5.js", import.meta.url),
      "utf8",
    ),
    patched = adaptRoomUiResponse(qznn);
  new vm.Script(patched);
  assert.equal(adaptRoomUiResponse(patched), patched);
  const marker = "this['mExitBtn']['SetClickCallback'](function(){",
    parts = patched.split(marker).slice(1);
  assert.equal(parts.length, 2);
  for (const part of parts) {
    let tips = 0;
    const start = part.indexOf("var "),
      callback = part.slice(0, start);
    const run = vm.runInNewContext("(function(){" + callback + "})", {
      cc: {
        app: {
          gameRoom: {
            _conf: { roomType: 24 },
            getRoomInfo: () => ({ roomType: 24 }),
            getMyMemberInfo: () => ({ uid: 42 }),
          },
        },
      },
      __require: () => ({
        default: {
          showMoveTips() {
            tips++;
          },
        },
      }),
    });
    run();
    assert.equal(tips, 1);
  }
});
