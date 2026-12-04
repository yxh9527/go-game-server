import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec.ts";

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "gogame-arcade-"));
const browser = spawn(
  process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-extensions",
    "--no-first-run",
    "--disable-background-networking",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
    "--window-size=1280,900",
    "about:blank",
  ],
  { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
);
const delay = (ms) => new Promise<any>((resolve: (value?: any) => void) => setTimeout(resolve, ms));
async function waitForEntryWindow(type) {
  if (!process.env.ARCADE_LATE_ENTRY) return;
  const socket = new WebSocket("ws://127.0.0.1:11041");
  let snapshot,
    loggedIn = false;
  socket.on("message", (data) => {
    const frame = decodeFrame(data);
    if (frame?.msgid === 1205) loggedIn = true;
    if (frame?.msgid === 6205) snapshot = frame.payload;
  });
  try {
    await new Promise<any>((resolve: (value?: any) => void, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    socket.send(
      encodeFrame(1105, {
        userId: 88030000 + type,
        userToken: "dev-arcade-entry",
        roomId: (type + 50) * 10000,
      }),
    );
    const deadline = Date.now() + 65000;
    while (Date.now() < deadline) {
      if (loggedIn) socket.send(encodeFrame(6105, { roomType: type }));
      await delay(200);
      if (snapshot?.state === 2 && snapshot.countDown >= 4000 && snapshot.countDown < 4700) {
        console.log("ENTRY_WINDOW", type, JSON.stringify(snapshot));
        return;
      }
    }
    throw new Error("timeout: late betting entry window " + type);
  } finally {
    socket.close();
  }
}
const sessions = [],
  errors = [],
  frames = [],
  logs = [];
let ws, ev, send, lifecycleSource;
try {
  let port;
  for (let i = 0; i < 100; i++) {
    try {
      port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0];
      break;
    } catch {
      await delay(100);
    }
  }
  const target = (await (await fetch("http://127.0.0.1:" + port + "/json/list")).json()).find(
    (t) => t.type === "page",
  );
  ws = new WebSocket(target.webSocketDebuggerUrl.replace("localhost", "127.0.0.1"));
  await new Promise<any>((resolve: (value?: any) => void, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  let id = 0;
  const pending = new Map();
  send = (method, params: Record<string, any> = {}, sessionId) =>
    new Promise<any>((resolve: (value?: any) => void, reject) => {
      const n = ++id,
        timer = setTimeout(() => {
          pending.delete(n);
          reject(new Error("CDP timeout " + method));
        }, 15000);
      pending.set(n, (m) => {
        clearTimeout(timer);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m);
      });
      ws.send(JSON.stringify({ id: n, method, params, sessionId }));
    });
  ws.on("message", (raw) => {
    const m = JSON.parse(raw);
    if (m.id) {
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    } else if (m.method === "Target.attachedToTarget") {
      sessions.push(m.params.sessionId);
      const session = m.params.sessionId;
      (async () => {
        await Promise.all([
          send("Runtime.enable", {}, session),
          send("Network.enable", {}, session),
        ]);
        if (lifecycleSource) {
          await send("Page.enable", {}, session);
          await send("Page.addScriptToEvaluateOnNewDocument", { source: lifecycleSource }, session);
        }
        await send("Runtime.runIfWaitingForDebugger", {}, session);
      })().catch((error) => console.log("ATTACH_ERROR", error.message));
    } else if (m.method === "Runtime.exceptionThrown")
      errors.push({ ...m.params.exceptionDetails, observedAt: Date.now() });
    else if (m.method === "Runtime.consoleAPICalled") {
      const line = m.params.args.map((a) => a.value ?? a.description ?? "").join(" ");
      if (
        m.params.type === "error" &&
        /FrameTaskRunner.*任务出错|TypeError:|ReferenceError:|SyntaxError:|Bundle .*doesn't contain/.test(
          line,
        )
      ) {
        errors.push({ text: line, observedAt: Date.now(), source: "console" });
      }
      if (
        !line.includes("[HALL-NET]") &&
        /ARCADE_LIFECYCLE|Turntable|BlackJack|Bairen|gotoScene|TypeError|NaN|FrameTaskRunner|逻辑异常|数据异常/.test(
          line,
        )
      )
        logs.push(line.slice(0, 700));
    } else if (/Network.webSocketFrame(Sent|Received)/.test(m.method)) {
      try {
        const frame = decodeFrame(Buffer.from(m.params.response.payloadData, "base64"));
        if (frame)
          frames.push({
            observedAt: Date.now(),
            direction: m.method.endsWith("Sent") ? "send" : "receive",
            ...frame,
          });
      } catch {}
    }
  });
  const evaluate = async (expression, sessionId?: any) => {
    const r = await send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    assert.ok(!r.result?.exceptionDetails, JSON.stringify(r.result?.exceptionDetails));
    return r.result?.result?.value;
  };
  const until = async (check, timeout, description) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await check()) return;
      await delay(300);
    }
    assert.fail("timeout: " + description);
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  if (process.env.ARCADE_TRACE_LIFECYCLE) {
    lifecycleSource =
      "(" +
      (() => {
        const trace = (event, component) =>
          console.log(
            "ARCADE_LIFECYCLE",
            JSON.stringify({
              event,
              at: Date.now(),
              frame: window.cc?.director?.getTotalFrames(),
              component: component && cc.js.getClassName(component),
              ready: !!component?._module,
            }),
          );
        const timer = setInterval(() => {
          if (!window.cc?.director?.runSceneImmediate) return;
          clearInterval(timer);
          const director = cc.director,
            runScene = director.runSceneImmediate;
          director.runSceneImmediate = function (scene, ...args) {
            for (const [name, methods] of [
              ["AudioPart", ["start", "playSound"]],
              ["TurntableMain", ["onLoad"]],
            ]) {
              let prototype;
              try {
                prototype = window.__require(name as any).default.prototype;
              } catch {
                continue;
              }
              for (const method of methods) {
                const original = prototype[method];
                if (typeof original !== "function" || original.__arcadeTrace) continue;
                const wrapped = function (...values) {
                  trace(method + ":before", this);
                  const result = original.apply(this, values);
                  trace(method + ":after", this);
                  return result;
                };
                wrapped.__arcadeTrace = true;
                prototype[method] = wrapped;
              }
            }
            return runScene.call(this, scene, ...args);
          };
        }, 10);
      }).toString() +
      ")();";
    await send("Page.addScriptToEvaluateOnNewDocument", { source: lifecycleSource });
  }
  await send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: !!lifecycleSource,
    flatten: true,
  });
  const requested = process.env.ARCADE_TYPES
    ? process.env.ARCADE_TYPES.split(",").map(Number)
    : [53, 54, 55, 56, 57];
  for (const type of requested) {
    const names = {
      53: "奔驰宝马",
      54: "森林舞会",
      55: "飞禽走兽",
      56: "麻将转了",
      57: "趣味捕鱼",
    };
    const uid = 88010000 + type;
    const startFrames = frames.length,
      startErrors = errors.length;
    await send("Page.navigate", {
      url:
        "http://lobby.localhost:11042/21/0?userId=" +
        uid +
        "&userToken=dev-" +
        uid +
        "&openId=" +
        uid +
        "&v=2.0.1279",
    });
    await delay(7000);
    assert.ok(
      await evaluate(
        "(()=>{const el=document.querySelector('img[src*=\"category/02.webp\"]');el?.parentElement.click();return !!el;})()",
      ),
    );
    await delay(2000);
    assert.ok(
      await evaluate(
        "(()=>{const el=document.querySelector('img[src*=\"types/1001.png\"]');el?.parentElement.click();return !!el;})()",
      ),
    );
    await delay(2500);
    const listed = await evaluate(
      "Array.from(document.querySelectorAll('[class*=roomList] li')).map(el=>({text:el.innerText,image:el.querySelector('img')?.getAttribute('src')}))",
    );
    console.log("LIST", type, JSON.stringify(listed));
    assert.equal(
      listed.filter((row) => Object.values(names).some((name) => row.text.startsWith(name))).length,
      5,
    );
    await waitForEntryWindow(type);
    const entered = await evaluate(
      "(()=>{const rows=Array.from(document.querySelectorAll('[class*=roomList] li'));const el=rows.find(el=>el.innerText.includes(" +
        JSON.stringify(names[type]) +
        ")||el.querySelector('img')?.getAttribute('src').includes('/" +
        type +
        ".'));el?.click();return !!el;})()",
    );
    assert.ok(entered, "native lobby arcade entry " + type);
    await delay(15000);
    let session;
    const scene = { 53: "bcbm", 54: "slwh", 55: "fqzs", 56: "mj", 57: "by" }[type];
    for (const candidate of sessions.slice().reverse()) {
      try {
        if ((await evaluate("window.cc&&cc.director.getScene()?.name", candidate)) === scene) {
          session = candidate;
          break;
        }
      } catch {}
    }
    assert.ok(session, "original arcade scene " + scene);
    ev = (expression) => evaluate(expression, session);
    const ownFrames = () => frames.slice(startFrames);
    console.log(
      "ENTRY_FLOW",
      type,
      JSON.stringify(
        ownFrames()
          .filter((f) => [1105, 1205, 2102, 2201, 2111, 6105, 6205].includes(f.msgid))
          .map((f) => ({
            at: f.observedAt,
            direction: f.direction,
            id: f.msgid,
            state: f.payload?.state,
            countDown: f.payload?.countDown,
          })),
      ),
    );
    if (process.env.ARCADE_TRACE_LIFECYCLE)
      console.log(
        "LIFECYCLE",
        type,
        JSON.stringify(logs.filter((line) => line.includes("ARCADE_LIFECYCLE"))),
      );
    await until(
      () => ownFrames().some((f) => f.msgid === 6205 && f.payload.roomType === type),
      5000,
      "ENTER " + type,
    );
    const entry = ownFrames().find((f) => f.msgid === 6205 && f.payload.roomType === type).payload,
      rid = entry.roomId;
    if (process.env.ARCADE_LATE_ENTRY) {
      assert.equal(entry.state, 2, "late-entry regression must enter during betting");
      assert.ok(
        entry.countDown > 0 && entry.countDown <= 5000,
        "late-entry regression must exercise the countdown sound",
      );
    }
    assert.equal(entry.defaultOuter.length, 24);
    assert.equal(entry.defaultInner.length, 24);
    assert.equal(Object.keys(entry.areaOdds).length, 30);
    const main =
      "(()=>{let found;function walk(n){const c=n.getComponent&&n.getComponent('TurntableMain');if(c)found=c;n.children?.forEach(walk);}walk(cc.director.getScene());return found;})()";
    const state = () => ev("(" + main + ").viewModel.model.__currentGameState");
    if (process.env.ARCADE_ENTRY_ONLY) {
      assert.equal(errors.length, startErrors, JSON.stringify(errors.slice(startErrors)));
      await ev("(" + main + ").viewModel.commandLeaveGame();true");
      await until(
        async () => (await ev("cc.director.getScene().name")) === "webHallOb",
        10000,
        "entry-only return " + type,
      );
      console.log(
        "PASS_ARCADE_ENTRY",
        type,
        JSON.stringify({ state: entry.state, countDown: entry.countDown }),
      );
      continue;
    }
    await until(async () => (await state()) === 2, 45000, "betting " + type);
    const betStart = frames.length;
    console.log(
      "BEFORE_UI",
      type,
      JSON.stringify(
        await ev(
          "(()=>{const p=" +
            main +
            ";return {state:p.viewModel.model.__currentGameState,balance:p.viewModel.model.__currentBalance,chip:p.viewModel.__currentChipValue};})()",
        ),
      ),
    );
    await ev(
      "(()=>{const p=" +
        main +
        ';p.operation_part.onChipButtonClick(null,"1");p.area_part.onAreaClick(null,"13");p.operation_part.onConfirmButtonClick();return true;})()',
    );
    await until(
      () =>
        frames
          .slice(betStart)
          .some((f) => f.msgid === 6201 && f.payload.roomType === type && f.payload.code === 0),
      5000,
      "native bet succeeds " + type,
    );
    const bet = frames
      .slice(betStart)
      .find((f) => f.msgid === 6201 && f.payload.roomType === type && f.payload.code === 0).payload;
    assert.equal(bet.myTotalBets[0].areaId, 13);
    assert.equal(bet.myTotalBets[0].total, 100);
    const inning = await ev("(" + main + ").viewModel.model.__currentInning");
    await until(
      () =>
        ownFrames().some(
          (f) =>
            f.msgid === 6208 &&
            f.payload.inning === inning &&
            Object.keys(f.payload.areaWinningScores || {}).length > 0,
        ),
      35000,
      "personal settlement " + type,
    );
    const result = ownFrames().find(
      (f) =>
        f.msgid === 6208 &&
        f.payload.inning === inning &&
        Object.keys(f.payload.areaWinningScores || {}).length > 0,
    ).payload;
    assert.equal(result.points, entry.points + result.realScore);
    assert.equal(result.winningAreas.length, 15);
    await until(async () => (await state()) === 6, 5000, "settlement animation state " + type);
    await delay(11000);
    console.log(
      "SETTLE_UI",
      type,
      JSON.stringify(
        await ev(
          "(()=>{const p=" +
            main +
            ";return {state:p.viewModel.model.__currentGameState,balance:p.viewModel.model.__currentBalance,win:p.win_lose_part.node.active,outer:p.outer_circular_part.getItemInfo(" +
            result.outerIndex +
            ").type,inner:p.inner_circular_part.getItemInfo(" +
            result.innerIndex +
            ").type};})()",
        ),
      ),
    );
    const shot = await send("Page.captureScreenshot");
    fs.writeFileSync(
      path.join(os.tmpdir(), "gogame-arcade-" + type + "-settle.png"),
      Buffer.from(shot.result.data, "base64"),
    );
    await until(
      () =>
        ownFrames().some(
          (f) =>
            f.msgid === 6202 &&
            f.payload.roomId === rid &&
            f.payload.allPlayerBets.some((b) => b.areaId !== 13 && b.total > 0),
        ),
      15000,
      "robot bets " + type,
    );
    await ev(
      "__require('Facade').default.getModule('Turntable').emit(__require('TurntableConfig').TurntableConfig.Event.SHOW_HISTORY);true",
    );
    await until(
      () => ownFrames().some((f) => f.msgid === 6221 && f.payload.list?.includes(inning)),
      5000,
      "history list " + type,
    );
    await until(
      () => ownFrames().some((f) => f.msgid === 6222 && f.payload.currInning === inning),
      5000,
      "history detail " + type,
    );
    const detail = ownFrames().find(
      (f) => f.msgid === 6222 && f.payload.currInning === inning,
    ).payload;
    assert.equal(detail.innerValue, result.innerValue);
    assert.equal(detail.outerValue, result.outerValue);
    assert.equal(detail.betDetailTableMap[13].betScore, 100);
    await delay(800);
    const hs = await send("Page.captureScreenshot");
    fs.writeFileSync(
      path.join(os.tmpdir(), "gogame-arcade-" + type + "-history.png"),
      Buffer.from(hs.result.data, "base64"),
    );
    assert.equal(
      errors.length,
      startErrors,
      JSON.stringify(errors.slice(startErrors).map((e) => e.exception?.description || e.text)),
    );
    await ev("(" + main + ").viewModel.commandLeaveGame();true");
    await until(
      async () => (await ev("cc.director.getScene().name")) === "webHallOb",
      10000,
      "return to hall " + type,
    );
    console.log(
      "PASS_ARCADE",
      type,
      names[type],
      JSON.stringify({ inning, realScore: result.realScore, points: result.points }),
    );
  }
  assert.equal(
    errors.length,
    0,
    JSON.stringify(errors.map((e) => e.exception?.description || e.text)),
  );
  console.log(
    "PASS: original arcade entry, chips/area/confirm, robots, payout, review and hall return",
  );
} catch (error) {
  console.log("FAIL_FRAMES", JSON.stringify(frames.slice(-20)));
  console.log("FAIL_LOGS", JSON.stringify(logs.slice(-25)));
  console.log("FAIL_ERRORS", JSON.stringify(errors.map((e) => e.exception?.description || e.text)));
  throw error;
} finally {
  ws?.close();
  browser.kill();
}
