import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { EventEmitter } from "node:events";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { spawnSync } from "node:child_process";
import { parse } from "acorn";
import type {
  MessageGroup,
  SchemaAnalysis,
  JsonExample,
} from "../../tools/client-analysis-types";
import type { HallDevelopmentRecordData } from "../../hall/src/types";
import type { DevelopmentTokenBinding } from "../../cache/rpc/sharedState";
import { getDevHoldemRecordDetail } from "../../cache/hall/record-detail";

function temporary(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gogame-typed-dev-tools-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function write(root: string, file: string, text: string) {
  const destination = path.join(root, file);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, text);
  return destination;
}

test("development and analysis contracts preserve message families, unknown payload fields and token outcomes", () => {
  const verify = (
    group: MessageGroup,
    analysis: SchemaAnalysis,
    example: JsonExample,
    detail: HallDevelopmentRecordData,
    binding: DevelopmentTokenBinding,
  ) => {
    // @ts-expect-error A message family is one of the original six enum groups.
    group.name = "GAME";
    // @ts-expect-error Message IDs remain numeric.
    group.entries[0].id = "100";
    // @ts-expect-error Evidence contains paths rather than opaque objects.
    analysis.evidence.push({ file: "bundle.js" });
    // @ts-expect-error A JSON example cannot be executable code.
    example = () => {};
    // @ts-expect-error Response elements remain unknown after the original container check.
    const row: string = detail.exploitsInfoMsgs[0];
    // @ts-expect-error The actual development transport requires a configured runtime.
    getDevHoldemRecordDetail({}, 1, 1);
    if (binding.ok === false) {
      // @ts-expect-error A rejected binding does not invent a re-entry flag.
      binding.isReEnter;
    } else {
      const repeated: boolean = binding.isReEnter;
      void repeated;
    }
    void example;
    void row;
  };
  void verify;
});

test("typed message extractor keeps all six families and distinguishes examples from missing receive evidence", (t) => {
  const root = temporary(t),
    tool = write(
      root,
      "tools/extract-client-ws-messages.ts",
      fs.readFileSync(
        new URL("../../tools/extract-client-ws-messages.ts", import.meta.url),
        "utf8",
      ),
    );
  const definitions = [
    ["g", "JOIN", "0x10"],
    ["h", "UPDATE", "17"],
    ["j", "CHAT", "0x20"],
    ["k", "CHAT_EVENT", "33"],
    ["m", "ROOM", "48"],
    ["p", "ROOM_EVENT", "49"],
  ];
  const main =
    "var g,h,j,k,m,p;cc['_RF'];" +
    definitions
      .map(
        ([variable, name, id]) =>
          "(function(u){u[u['" +
          name +
          "']=" +
          id +
          "]='" +
          name +
          "'}(" +
          variable +
          "||(" +
          variable +
          "={})));",
      )
      .join("") +
    "var q=function(){function u(){}return u['SEND']};";
  write(root, "static/client/2.0.1168/assets/main/index.33b28.js", main);
  write(
    root,
    "static/client/2.0.1168/assets/nested/logic.js",
    [
      "sock['send'](e['SEND']['JOIN'],{'name':'brace }','amount':25,'enabled':true,'items':[1,2],'meta':{value:1}});",
      "var data={other:1};data['late']=7;sock['send'](e['CHAT_SEND']['CHAT'],data);",
      "sock['send'](e['ROOM_SEND']['ROOM'],{});",
      "bus['on'](e['PUSH']['UPDATE'],function(res){res['round'];res['result'];});",
      "consume(e['ROOM_PUSH']['ROOM_EVENT']);",
    ].join("\n"),
  );
  write(
    root,
    "static/client/2.0.1168/assets/ignored.txt",
    "sock['send'](e['SEND']['JOIN'],{ignored:1});",
  );
  const run = () => spawnSync(process.execPath, [tool], { encoding: "utf8", windowsHide: true }),
    first = run();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const output = path.join(root, "CLIENT_WEBSOCKET_MESSAGES.md"),
    document = fs.readFileSync(output, "utf8");
  assert.match(first.stdout, /Wrote 6 message entries/);
  assert.ok(document.includes('`{"name":"","amount":0,"enabled":false,"items":[],"meta":{}}`'));
  assert.ok(document.includes('`[{"other":0},{"late":null}]`'));
  assert.ok(document.includes('"content":{"result":null,"round":null}'));
  assert.ok(document.includes("未在客户端处理代码中找到字段访问"));
  assert.ok(document.includes("客户端有消息引用，但未静态识别到字段访问"));
  for (const family of ["SEND", "PUSH", "CHAT_SEND", "CHAT_PUSH", "ROOM_SEND", "ROOM_PUSH"])
    assert.ok(document.includes("## " + family + "："));
  assert.ok(document.includes("nested/logic.js"));
  assert.ok(!document.includes('"ignored"'));
  const second = run();
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.equal(fs.readFileSync(output, "utf8"), document);
});

test("typed communication log porter keeps MQTT delivery and refuses ambiguous input before creating output", (t) => {
  const root = temporary(t),
    source = [
      "window['__require']={'MqttBridge':[function(v,z){var A={};A['qos']=this['config']['qos'],this['client']['send'](A);this['client']['onMessageArrived']=function(x){v['onMessage'](x['destinationName'],x['payloadString'])},this['client']['connect']({});},{}],",
      "'RoomSocketBase':[function(){Z['prototype']['log']=function(){if(cc['sys']['isNative'])console['log']('old');},Z['prototype']['writeBuffer']=function(){};},{}],",
      "'ChatSocket':[function(){w['prototype']['send']=function(x,y){return y},w['prototype']['close']=function(x){return x},w['prototype']['onMessageBack']=function(x){return x},w['prototype']['writeBuffer']=function(x,y){return y};},{}]};",
    ].join("");
  const input = write(root, "input.js", source),
    output = path.join(root, "out/patched.js"),
    tool = fileURLToPath(new URL("../../tools/port-communication-logs.ts", import.meta.url));
  const result = spawnSync(process.execPath, [tool, input, output], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const patched = fs.readFileSync(output, "utf8");
  parse(patched, { ecmaVersion: "latest", sourceType: "script" });
  assert.equal(fs.readFileSync(input, "utf8"), source);
  for (const label of [
    "[MqttBridge] send",
    "[MqttBridge] recv",
    "[ChatSocket] send",
    "[ChatSocket] recv",
  ])
    assert.ok(patched.includes(label));
  const logs: unknown[][] = [],
    deliveries: unknown[][] = [];
  const window: {
    console: { log: (...args: unknown[]) => void };
    __require?: Record<string, [(...args: unknown[]) => void, object]>;
  } = {
    console: {
      log: (...args) => {
        logs.push(args);
      },
    },
  };
  vm.runInNewContext(patched, { window }, { timeout: 1000 });
  const client = {
    send() {},
    connect() {},
    onMessageArrived(_message: { destinationName: string; payloadString: string }) {},
  };
  window.__require!.MqttBridge[0].call(
    { client, config: { qos: 1 } },
    {
      onMessage(...args: unknown[]) {
        deliveries.push(args);
      },
    },
    { fixture: true },
  );
  const payload = ' { "round" : 1 } ';
  client.onMessageArrived({ destinationName: "fixture/topic", payloadString: payload });
  assert.deepEqual(deliveries, [["fixture/topic", payload]]);
  assert.ok(logs.some((args) => args[0] === "[MqttBridge] recv" && args[2] === '{"round":1}'));
  const bad = write(
      root,
      "duplicate.js",
      source.replace(
        "A['qos']=this['config']['qos'],this['client']['send'](A);",
        "A['qos']=this['config']['qos'],this['client']['send'](A);A['qos']=this['config']['qos'],this['client']['send'](A);",
      ),
    ),
    absent = path.join(root, "must-not-exist.js");
  const rejected = spawnSync(process.execPath, [tool, bad, absent], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /Expected one occurrence/);
  assert.equal(fs.existsSync(absent), false);
});

test("development launcher waits for logServer before starting services and stops it last", async () => {
  class Child extends EventEmitter {
    stdout = new EventEmitter();
    stderr = new EventEmitter();
    kills = 0;
    connected = false;
    disconnect() {
      this.connected = false;
      this.exitCode = 0;
      this.emit("exit", 0);
    }
    exitCode: number | null = null;
    signalCode: string | null = null;
    kill() {
      this.kills++;
      this.signalCode = "SIGTERM";
      this.emit("exit", null, this.signalCode);
      return true;
    }
  }
  const children: Child[] = [],
    calls: {
      exec: string;
      args: string[];
      options: { cwd: string; env: Record<string, string>; stdio: string[] };
    }[] = [],
    out: string[] = [],
    errors: string[] = [],
    exits: number[] = [],
    events = new EventEmitter();
  const location = new URL("../../cache/dev.ts", import.meta.url),
    raw = fs.readFileSync(location, "utf8"),
    code = stripTypeScriptTypes(raw.replaceAll("import.meta.url", JSON.stringify(location.href)), {
      mode: "strip",
    }).replace(/^import[^\r\n]+;\r?$/gm, "");
  vm.runInNewContext(
    code,
    {
      path,
      fileURLToPath,
      fs: {
        readFileSync() {
          assert.fail("configured public endpoints must avoid hosts");
        },
        appendFileSync() {
          assert.fail("hosts must not change");
        },
      },
      loadServiceConfig() {
        return { public: { hall_url: "http://fixture", client_url: "http://fixture-client" } };
      },
      createRequire: () => ({ resolve: () => "/fixture/typescript/bin/tsc" }),
      spawn(exec: string, args: string[], options: (typeof calls)[number]["options"]) {
        calls.push({ exec, args, options });
        const child = new Child();
        child.connected = options.stdio.includes("ipc");
        children.push(child);
        return child;
      },
      process: {
        execPath: "fixture-node",
        env: { fixture: "retained" },
        stdout: {
          write(value: string) {
            out.push(value);
          },
        },
        stderr: {
          write(value: string) {
            errors.push(value);
          },
        },
        on: events.on.bind(events),
        exit(code: number) {
          exits.push(code);
        },
      },
      console: { log() {} },
    },
    { timeout: 1000 },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.at(-1), "logServer/src/boot.ts");
  assert.ok(calls[0].options.stdio.includes("ipc"));
  children[0].emit("message", "ready");
  const services = calls.slice(1).filter((call) => call.args.includes("--import"));
  assert.deepEqual(services.map((call) => call.args.at(-1)), [
    "match/src/boot.ts",
    "game-server/src/boot.ts",
    "client-web/src/boot.ts",
    "hall/src/boot.ts",
  ]);
  assert.ok(services.every((call) => call.args.includes("--watch")));
  const watch = calls.find((call) => call.args.includes("--noEmit"))!;
  assert.equal(watch.args[0], "/fixture/typescript/bin/tsc");
  assert.ok(watch.args.includes("--watch"));
  for (const call of calls) {
    assert.equal(call.exec, "fixture-node");
    assert.equal(call.options.env.GOGAME_ENV, "dev");
    assert.equal(call.options.env.IS_DEV, "1");
    assert.equal(call.options.env.fixture, "retained");
    assert.equal(call.options.cwd, path.resolve(fileURLToPath(new URL("../", location))));
  }
  children[1].stdout.emit("data", Buffer.from("one\n\ntwo\n"));
  children[1].stderr.emit("data", "error");
  children[1].exitCode = 7;
  children[1].emit("exit", 7);
  children[calls.indexOf(watch)].stdout.emit("data", "Found 1 error. Watching for file changes.");
  assert.equal(out[0], "\u001b[36m[match]\u001b[0m one\n");
  assert.equal(out[1], "\u001b[36m[match]\u001b[0m two\n");
  assert.equal(errors[0], "\u001b[36m[match]\u001b[0m error\n");
  assert.ok(out.includes("[match] exit 7\n"));
  assert.equal(out.at(-1), "\u001b[90m[tsc]\u001b[0m Found 1 error. Watching for file changes.\n");
  assert.ok(children.every((child) => child.kills === 0));
  events.emit("SIGTERM");
  assert.equal(children[0].connected, true);
  await nextTurn();
  assert.equal(children[0].connected, false);
  assert.equal(children[0].kills, 0);
  assert.ok(children.slice(2).every((child) => child.kills === 1));
  assert.deepEqual(exits, []);
});

test("typed development detail transport keeps original token precedence and its existing response container checks", async (t) => {
  const requests: URL[] = [],
    runtime = { config: { game_http_server: "http://127.0.0.1:12345/path" } },
    data = { exploitsInfoMsgs: [{ gameInningId: "1_2" }, "opaque"], extra: { kept: true } };
  let body: unknown = { code: 0, data },
    status = 200;
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    assert.ok(input instanceof URL);
    requests.push(input);
    return new Response(JSON.stringify(body), { status });
  });
  assert.equal(await getDevHoldemRecordDetail(runtime, 0, 2), null);
  assert.equal(await getDevHoldemRecordDetail(runtime, 1, 0), null);
  assert.equal(requests.length, 0);
  assert.deepEqual(
    await getDevHoldemRecordDetail(runtime, 1, 2, {
      userId: 7,
      token: "first",
      userToken: "second",
    }),
    data,
  );
  assert.equal(requests[0].origin, "http://127.0.0.1:12345");
  assert.equal(requests[0].pathname, "/internal/dev/holdem-record-detail");
  assert.equal(requests[0].searchParams.get("token"), "first");
  assert.equal(requests[0].searchParams.get("userId"), "7");
  await getDevHoldemRecordDetail(runtime, 1, 2, { token: "", userToken: "fallback" });
  assert.equal(requests[1].searchParams.get("token"), "fallback");
  for (const invalid of [
    { code: 1, data },
    { code: 0, data: { exploitsInfoMsgs: [] } },
    { code: 0, data: { exploitsInfoMsgs: { length: 1 } } },
    null,
  ]) {
    body = invalid;
    assert.equal(await getDevHoldemRecordDetail(runtime, 1, 2), null);
  }
  status = 404;
  body = { code: 0, data };
  assert.equal(await getDevHoldemRecordDetail(runtime, 1, 2), null);
});
