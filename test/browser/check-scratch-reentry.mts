// One real iframe: Holdem -> hall -> scratch Mahjong -> hall -> scratch Queen
// -> hall -> scratch Mahjong. Entry/state requests only; no tickets purchased.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { decodeFrame } from "../../game-server/src/codec.ts";
const delay = (ms) => new Promise<any>((resolve: (value?: any) => void) => setTimeout(resolve, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "gogame-scratch-reentry-"));
const browser = spawn(
  process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-extensions",
    "--no-first-run",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
    "--window-size=1280,900",
    "about:blank",
  ],
  { windowsHide: true, stdio: "ignore" },
);
const sessions = [],
  frames = [],
  errors = [],
  logs = [],
  pending = new Map();
let socket,
  sequence = 0;
try {
  let port;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0];
      break;
    } catch {}
    await delay(100);
  }
  const page = (await (await fetch("http://127.0.0.1:" + port + "/json/list")).json()).find(
    (page) => page.type === "page",
  );
  socket = new WebSocket(page.webSocketDebuggerUrl.replace("localhost", "127.0.0.1"));
  await new Promise<any>((resolve: (value?: any) => void, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  const send = (method, params: Record<string, any> = {}, sessionId?: any) =>
    new Promise<any>((resolve: (value?: any) => void, reject) => {
      const id = ++sequence,
        timer = setTimeout(() => {
          pending.delete(id);
          reject(Error("CDP timeout " + method));
        }, 15000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        message.error ? reject(Error(JSON.stringify(message.error))) : resolve(message.result);
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  socket.on("message", (raw) => {
    const message = JSON.parse(raw);
    if (message.id) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    } else if (message.method === "Target.attachedToTarget") {
      const id = message.params.sessionId;
      sessions.push(id);
      void Promise.all([send("Runtime.enable", {}, id), send("Network.enable", {}, id)]).catch(
        () => {},
      );
    } else if (message.method === "Runtime.exceptionThrown")
      errors.push(message.params.exceptionDetails);
    else if (message.method === "Runtime.consoleAPICalled") {
      const text = message.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ");
      if (/GOGAME-|openGame|场景|loading|LoadingScene/.test(text)) {
        logs.push(text.slice(0, 500));
        if (logs.length > 70) logs.shift();
      }
    } else if (
      message.method === "Network.webSocketFrameSent" ||
      message.method === "Network.webSocketFrameReceived"
    ) {
      try {
        const frame = decodeFrame(Buffer.from(message.params.response.payloadData, "base64"));
        if (frame)
          frames.push({
            direction: message.method.endsWith("Sent") ? "send" : "receive",
            ...frame,
          });
      } catch {}
    }
  });
  const ev = async (expression, sessionId?: any) => {
    const result = await send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
    return result.result?.value;
  };
  const until = async (check, label) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await delay(200);
    }
    throw Error("timeout " + label);
  };
  await Promise.all([send("Page.enable"), send("Runtime.enable"), send("Network.enable")]);
  await send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
  const uid = Number(process.env.GOGAME_BROWSER_UID || 88834217);
  await send("Page.navigate", {
    url:
      (process.env.GOGAME_BROWSER_HALL_URL || "http://lobby.localhost:11042") +
      "/21/0?userId=" +
      uid +
      "&userToken=dev-" +
      uid +
      "&openId=" +
      uid +
      "&v=2.0.1279",
  });
  await delay(7000);
  let originalSession;
  for (const type of [19, 61, 63, 61]) {
    const start = frames.length,
      scene = type === 19 ? "gameHoldem" : type === 61 ? "gglmj" : "gglsj";
    if (type === 19) {
      assert.ok(
        await ev(
          "(()=>{const e=Array.from(document.querySelectorAll('*')).filter(e=>e.textContent.trim()==='德州').sort((a,b)=>a.querySelectorAll('*').length-b.querySelectorAll('*').length)[0];e?.click();return !!e;})()",
        ),
      );
      await delay(700);
      assert.ok(
        await ev(
          "(()=>{const e=document.querySelector('[class*=roomList] li');e?.click();return !!e;})()",
        ),
      );
    } else {
      if (!(await ev("!!document.querySelector('img[src*=\"types/1004.png\"]')"))) {
        assert.ok(
          await ev(
            "(()=>{const e=document.querySelector('img[src*=\"category/02.webp\"]');e?.parentElement.click();return !!e;})()",
          ),
        );
        await delay(500);
      }
      assert.ok(
        await ev(
          "(()=>{const e=document.querySelector('img[src*=\"types/1004.png\"]');e?.parentElement.click();return !!e;})()",
        ),
      );
      await delay(700);
      assert.ok(
        await ev(
          "(()=>{const e=document.querySelector('img[src*=\"room/type/1004/" +
            type +
            ".webp\"]');e?.closest('li').click();return !!e;})()",
        ),
      );
    }
    let session;
    await until(async () => {
      for (const candidate of sessions) {
        if (
          await ev(
            "!!(window.cc&&cc.director.getScene()?.name===" + JSON.stringify(scene) + ")",
            candidate,
          ).catch(() => false)
        ) {
          session = candidate;
          return true;
        }
      }
    }, scene + " entry");
    if (!originalSession) originalSession = session;
    assert.equal(session, originalSession, "game transitions keep the same iframe");
    await until(
      () =>
        Promise.resolve(
          frames
            .slice(start)
            .some(
              (frame) =>
                frame.direction === "receive" && frame.msgid === (type === 19 ? 2206 : 3711),
            ),
        ),
      scene + " initial state",
    );
    if (type === 19) {
      assert.ok(
        await ev(
          "(()=>{const roots=[cc.director.getScene(),...Object.values(cc.game._persistRootNodes)],menu=roots.flatMap(node=>node.getComponentsInChildren(cc.Component)).find(component=>component.node.activeInHierarchy&&typeof component.onExitRoomClick==='function');menu?.onExitRoomClick();return !!menu;})()",
          session,
        ),
      );
    } else {
      assert.ok(
        await ev(
          "(()=>{const component=cc.director.getScene().getComponentsInChildren(cc.Component).find(component=>cc.js.getClassName(component)===" +
            JSON.stringify(scene + "_main") +
            ");component?.viewModel.commandExit();return !!component;})()",
          session,
        ),
      );
      assert.equal(
        frames
          .slice(start)
          .some((frame) => frame.direction === "send" && [3701, 3704, 6127].includes(frame.msgid)),
        false,
        "entry never buys or reveals a ticket",
      );
    }
    await until(
      () =>
        ev(
          "(()=>{const frame=document.querySelector('iframe');return !frame||getComputedStyle(frame.parentElement).visibility==='hidden';})()",
        ),
      "visible hall",
    );
    await delay(250);
    console.log("PASS_SAME_IFRAME_ENTRY_EXIT", type, scene);
  }
  const failures = errors.filter(
    (error) =>
      error.exception?.value !==
      "--------------------> Promise manually interrupted!! <--------------------",
  );
  assert.equal(failures.length, 0, JSON.stringify(failures));
} catch (error) {
  console.log("REENTRY_LOGS", JSON.stringify(logs));
  console.log(
    "REENTRY_STATE",
    JSON.stringify(
      await Promise.all(
        sessions.map(
          (session) =>
            new Promise<any>((resolve: (value?: any) => void) => {
              const id = ++sequence;
              pending.set(id, (message) => resolve(message.result?.result?.value));
              socket.send(
                JSON.stringify({
                  id,
                  method: "Runtime.evaluate",
                  params: {
                    expression:
                      "JSON.stringify({scene:window.cc?.director.getScene()?.name,loading:window.__require?.('SceneManager')?.default?.instance?.isLoadingScene,roomType:window.cc?.app?.gameRoom?._conf?.roomType})",
                    returnByValue: true,
                  },
                  sessionId: session,
                }),
              );
            }),
        ),
      ),
    ),
  );
  throw error;
} finally {
  socket?.close();
  browser.kill();
}
