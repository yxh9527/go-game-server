// One real iframe: Holdem -> hall -> scratch Mahjong -> hall -> scratch Queen
// -> hall -> scratch Mahjong. Entry/state requests only; no tickets purchased.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { decodeFrame } from "../../game-server/src/codec";
const delay = (ms) => new Promise<any>((resolve: (value?: any) => void) => setTimeout(resolve, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "gogame-scratch-reentry-"));
const browser = spawn(
  process.env.CHROME_PATH ||
    (process.platform === "darwin"
      ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      : process.platform === "win32"
        ? "C:/Program Files/Google/Chrome/Application/chrome.exe"
        : "google-chrome"),
  [
    ...(process.env.GOGAME_HEADLESS === "1" ? ["--headless=new"] : []),
    "--disable-extensions",
    "--no-first-run",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
    "--window-size=1280,900",
    "about:blank",
  ],
  { windowsHide: true, stdio: "ignore" },
);
// A same-origin game iframe shares the hall's CDP target. In local dev the
// www.localhost iframe can instead have its own target and session.
type FrameContext = { uniqueContextId: string; sessionId?: string };
const contexts = new Map<string, FrameContext>(),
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
      void Promise.all([send("Runtime.enable", {}, id), send("Network.enable", {}, id)]).catch(
        () => {},
      );
    } else if (message.method === "Runtime.executionContextCreated") {
      const { uniqueId, auxData } = message.params.context;
      if (auxData?.isDefault && auxData.frameId) {
        contexts.set(uniqueId, { uniqueContextId: uniqueId, sessionId: message.sessionId });
      }
    } else if (message.method === "Runtime.executionContextDestroyed") {
      contexts.delete(message.params.executionContextUniqueId);
    } else if (message.method === "Runtime.executionContextsCleared") {
      for (const [id, context] of contexts) {
        if (context.sessionId === message.sessionId) contexts.delete(id);
      }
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
  const ev = async (expression: string, context?: FrameContext) => {
    const result = await send(
      "Runtime.evaluate",
      {
        expression,
        returnByValue: true,
        awaitPromise: true,
        uniqueContextId: context?.uniqueContextId,
      },
      context?.sessionId,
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
  const visible = (selector: string) =>
    ev(
      `document.querySelector(${JSON.stringify(selector)})?.checkVisibility({visibilityProperty:true})`,
    );
  const clickHallItem = async (selector: string) => {
    await until(() => visible(selector), `visible hall item ${selector}`);
    assert.ok(
      await ev(`(() => {
        const item = document.querySelector(${JSON.stringify(selector)});
        item?.click();
        return !!item;
      })()`),
      selector,
    );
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
  // The native entry lock outlives the first state packet on a warm load.
  // Switching games while it is held can cause a second openGame delivery.
  const sceneReady = (context: FrameContext, scene: string) =>
    ev(
      `window !== top && window.cc?.director?.getScene()?.name === ${JSON.stringify(scene)} &&
        !window.__require('SceneManager').default.instance.isLoadingScene &&
        !window.__require('WebHallOb').default._entering`,
      context,
    );
  await until(async () => {
    for (const context of contexts.values()) {
      if (await sceneReady(context, "webHallOb").catch(() => false)) return true;
    }
    return false;
  }, "hall iframe ready");
  let originalContext: FrameContext | undefined;
  for (const type of [19, 61, 63, 61]) {
    const start = frames.length,
      scene = type === 19 ? "gameHoldem" : type === 61 ? "gglmj" : "gglsj";
    if (type === 19) {
      assert.ok(
        await ev(
          "(()=>{const e=Array.from(document.querySelectorAll('*')).filter(e=>e.textContent.trim()==='德州').sort((a,b)=>a.querySelectorAll('*').length-b.querySelectorAll('*').length)[0];e?.click();return !!e;})()",
        ),
      );
      await clickHallItem('[class*=roomList] li:has(img[src*="/room/19/"])');
    } else {
      const scratch = 'li:has(> img[src*="/types/1004.png"])';
      if (!(await visible(scratch))) {
        // 百人 is category 2 regardless of the hall skin's image filename.
        await clickHallItem('[data-cat="2"]');
      }
      await clickHallItem(scratch);
      await clickHallItem(`li:has(> img[src*="/room/type/1004/${type}.webp"])`);
    }
    let entry: FrameContext | undefined;
    await until(async () => {
      for (const candidate of contexts.values()) {
        if (await sceneReady(candidate, scene).catch(() => false)) {
          entry = candidate;
          return true;
        }
      }
    }, scene + " entry");
    const context = entry;
    assert.ok(context, scene + " iframe");
    originalContext ??= context;
    assert.equal(context, originalContext, "game transitions keep the same iframe");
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
    await until(() => visible('[class*="gameIframe"] iframe'), scene + " visible");
    if (type === 19) {
      await until(() => ev("!!cc.app.gameRoom?.getRoomInfo?.()", context), "Holdem room ready");
      assert.ok(
        await ev(
          "(()=>{const roots=[cc.director.getScene(),...Object.values(cc.game._persistRootNodes)],menu=roots.flatMap(node=>node.getComponentsInChildren(cc.Component)).find(component=>component.node.activeInHierarchy&&typeof component.onExitRoomClick==='function');menu?.onExitRoomClick();return !!menu;})()",
          context,
        ),
      );
    } else {
      await until(
        () =>
          ev(
            `cc.director.getScene()?.getComponentsInChildren(cc.Button).some(
              b => b.node.name === 'menu' && b.node.activeInHierarchy && b.interactable
            )`,
            context,
          ),
        scene + " menu ready",
      );
      assert.ok(
        await ev(
          "(()=>{const component=cc.director.getScene().getComponentsInChildren(cc.Component).find(component=>cc.js.getClassName(component)===" +
            JSON.stringify(scene + "_main") +
            ");component?.viewModel.commandExit();return !!component;})()",
          context,
        ),
      );
    }
    await until(() => sceneReady(context, "webHallOb"), scene + " exit");
    // WebHallOb.start consumes its startup cache after the scene switch. A
    // transiently hidden overlay alone does not mean the next entry is safe.
    await delay(250);
    assert.ok(await sceneReady(context, "webHallOb"), scene + " stays in hall");
    await until(
      () =>
        ev(
          `getComputedStyle(document.querySelector('[class*="gameIframe"]')).visibility === 'hidden'`,
        ),
      "visible hall",
    );
    if (type !== 19) {
      assert.equal(
        frames
          .slice(start)
          .some((frame) => frame.direction === "send" && [3701, 3704, 6127].includes(frame.msgid)),
        false,
        "entry never buys or reveals a ticket",
      );
    }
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
        Array.from(
          contexts.values(),
          (context) =>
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
                    uniqueContextId: context.uniqueContextId,
                  },
                  sessionId: context.sessionId,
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
  if (browser.exitCode === null && browser.signalCode === null) {
    await once(browser, "exit");
  }
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
