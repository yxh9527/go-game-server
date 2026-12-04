import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { historyFixture } from "../fixtures/hot-history.mts";
import type { HallDevLoading, HallDevMessage } from "../../cache/hall/browser-types.ts";
import { HALL_DEV_PATCH, installHallDevelopmentPatch } from "../../cache/hall/dev-patch.ts";

interface PageMessage {
  source: unknown;
  data: unknown;
  stopImmediatePropagation(): void;
}
function page(script: string) {
  function node() {
    const values = new Map<string, string>(),
      priorities = new Map<string, string>(),
      classes = new Set<string>();
    return {
      style: {
        getPropertyValue(name: string) {
          return values.get(name) || "";
        },
        getPropertyPriority(name: string) {
          return priorities.get(name) || "";
        },
        setProperty(name: string, value: string, priority: string) {
          values.set(name, value);
          priorities.set(name, priority);
        },
        removeProperty(name: string) {
          const old = values.get(name) || "";
          values.delete(name);
          priorities.delete(name);
          return old;
        },
      },
      classList: {
        contains(name: string) {
          return classes.has(name);
        },
        add(name: string) {
          classes.add(name);
        },
        remove(name: string) {
          classes.delete(name);
        },
      },
    };
  }
  const holder = node(),
    frame = { ...node(), contentWindow: {} },
    loading = node(),
    calls: { owner: unknown; on: boolean }[] = [],
    cleared: number[] = [],
    logs: string[] = [];
  const result = { original: true };
  let failLoading = false,
    tick!: () => void,
    observe!: () => void,
    listener!: (event: PageMessage) => void;
  const nativeLoading: HallDevLoading = function (this: unknown, on: boolean) {
    calls.push({ owner: this, on });
    if (!on && failLoading) throw Error("native loading failed");
    return result;
  };
  const host = {
    $loading: nativeLoading,
    addEventListener(type: string, callback: (event: PageMessage) => void, capture: boolean) {
      assert.equal(type, "message");
      assert.equal(capture, true);
      listener = callback;
    },
  };
  const source = script.replace(/^<script>\s*/, "").replace(/\s*<\/script>$/, "");
  parse(source, { ecmaVersion: "latest", sourceType: "script" });
  vm.runInNewContext(
    source,
    {
      window: host,
      console: {
        log(...args: unknown[]) {
          logs.push(args.join(" "));
        },
      },
      document: {
        documentElement: {},
        querySelectorAll(selector: string) {
          if (selector.endsWith(" iframe")) return [frame];
          if (selector.includes("gameIframe")) return [holder];
          if (selector.includes("loading_loading")) return [loading];
          return [];
        },
      },
      setInterval(callback: () => void, delay: number) {
        assert.equal(delay, 100);
        tick = callback;
        return 1;
      },
      clearInterval(id: number) {
        cleared.push(id);
      },
      MutationObserver: class {
        constructor(callback: () => void) {
          observe = callback;
        }
        observe(_target: unknown, options: { attributeFilter: string[] }) {
          assert.equal(options.attributeFilter.join(","), "class");
        }
      },
    },
    { timeout: 1000 },
  );
  return {
    holder,
    frame,
    loading,
    host,
    result,
    calls,
    logs,
    cleared,
    tick: () => tick(),
    observe: () => observe(),
    failLoading() {
      failLoading = true;
    },
    dispatch(data: unknown, source: unknown = frame.contentWindow) {
      let stopped = false;
      listener({
        source,
        data,
        stopImmediatePropagation() {
          stopped = true;
        },
      });
      return stopped;
    },
  };
}

test("hall browser function and loading/message contracts are checked as TypeScript rather than script text", () => {
  const verify = (loading: HallDevLoading, message: HallDevMessage) => {
    loading(false);
    // @ts-expect-error The native hook takes a boolean loading state.
    loading("false");
    // @ts-expect-error Installation markers remain booleans.
    loading.__gogame = 1;
    // @ts-expect-error Merely parsing a message does not validate its type field.
    const type: string = message.type;
    // @ts-expect-error The serializer's browser entry depends only on browser globals.
    installHallDevelopmentPatch({ window: {} });
    void type;
  };
  void verify;
  assert.equal(typeof installHallDevelopmentPatch, "function");
  assert.match(HALL_DEV_PATCH, /^<script>/);
});

test("typed hall serialization preserves loading receiver/result, malformed input behavior and original timer expiry", () => {
  const f = page(HALL_DEV_PATCH),
    receiver = { originalReceiver: true };
  f.tick();
  assert.equal(f.host.$loading.__gogame, true);
  assert.equal(f.host.$loading.call(receiver, true), f.result);
  assert.equal(f.calls.at(-1)!.owner, receiver);
  assert.equal(f.calls.at(-1)!.on, true);
  assert.equal(f.dispatch("{broken"), false);
  assert.equal(f.dispatch({ type: "gameLoaded" }, {}), false);
  assert.equal(f.holder.style.getPropertyValue("visibility"), "");
  f.failLoading();
  assert.equal(f.dispatch(JSON.stringify({ type: "gameLoaded" })), true);
  assert.equal(f.holder.style.getPropertyValue("visibility"), "visible");
  assert.equal(f.loading.style.getPropertyValue("display"), "none");
  f.observe();
  for (let index = 0; index < 400; index++) f.tick();
  assert.deepEqual(f.cleared, [1]);
  assert.equal(f.dispatch({ type: "errText" }), false);
  assert.equal(f.holder.style.getPropertyValue("visibility"), "hidden");
  assert.equal(f.frame.style.getPropertyValue("pointer-events"), "none");
});

test("replacing the actual typed hall patch keeps each existing page state and loading hook separate", async () => {
  const hot = historyFixture([
    fileURLToPath(new URL("../../cache/hall/dev-patch.ts", import.meta.url)),
  ]);
  try {
    hot.write(0);
    const old = (await hot.load(0, 0)) as typeof import("../../cache/hall/dev-patch.ts"),
      first = page(old.HALL_DEV_PATCH);
    first.tick();
    const hook = first.host.$loading,
      oldSource = old.HALL_DEV_PATCH;
    const source = hot.sources[0] as (typeof hot.sources)[number] & { source: string },
      anchor = "[GOGAME-HALL] gameLoaded overlay off";
    assert.ok(source.source.includes(anchor));
    source.source = source.source.replace(anchor, anchor + " replacement");
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old,
      second = page(next.HALL_DEV_PATCH);
    second.tick();
    assert.notEqual(next.installHallDevelopmentPatch, old.installHallDevelopmentPatch);
    assert.equal(old.HALL_DEV_PATCH, oldSource);
    assert.equal(first.host.$loading, hook);
    assert.equal(first.dispatch({ type: "gameLoaded" }), true);
    assert.equal(first.holder.style.getPropertyValue("visibility"), "visible");
    assert.equal(second.holder.style.getPropertyValue("visibility"), "");
    assert.ok(first.logs.some((line) => line === anchor));
    assert.ok(first.logs.every((line) => !line.includes("replacement")));
    assert.equal(second.dispatch({ type: "gameLoaded" }), true);
    assert.ok(second.logs.some((line) => line === anchor + " replacement"));
    assert.equal(first.dispatch({ type: "gameBack" }), true);
    assert.equal(first.holder.style.getPropertyValue("visibility"), "hidden");
    assert.equal(second.holder.style.getPropertyValue("visibility"), "visible");
    second.observe();
    assert.equal(second.dispatch({ type: "gameBack" }), true);
    assert.equal(second.dispatch({ type: "gameBack" }), true);
    assert.equal(first.host.$loading, hook);
  } finally {
    hot.close();
  }
});
