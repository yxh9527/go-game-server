import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import vm from "node:vm";
import { adaptRoomListRefresh } from "../../hall/src/room-list-refresh";
import { adaptLocalElectronicGameUrl } from "../../shared/hall-assets";

import { createApp } from "../../hall/src/create-app";

const hall = new URL("../../static/hall/", import.meta.url);
const entry = fs.readFileSync(new URL("21/0/index.html", hall), "utf8");
const bundle = entry.match(/src="\/_next\/static\/chunks\/(3599-[a-f0-9]+\.js)"/)![1];
const bundleFile = new URL("_next/static/chunks/" + bundle, hall);
const source = fs.readFileSync(bundleFile, "utf8");
const appPath = entry.match(/src="\/(_next\/static\/chunks\/pages\/_app-[a-f0-9]+\.js)"/)![1];
const appScript = new vm.Script(fs.readFileSync(new URL(appPath, hall), "utf8"));
const listScript = new vm.Script(adaptRoomListRefresh(source));

// Execute the supplied component and its real polling effect with controlled
// React hooks/time/network. The original UI state must consume the response.
function componentHarness() {
  const chunks = [],
    timers = new Map(),
    listeners = new Map(),
    states = [],
    refs = [],
    effects = [],
    pendingEffects = [];
  const requests = [];
  const document = {
    hidden: false,
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name, fn) => {
      if (listeners.get(name) === fn) listeners.delete(name);
    },
  };
  let stateIndex = 0,
    refIndex = 0,
    effectIndex = 0,
    mounted = false,
    timerId = 0;
  let response = async () => ({ roomInfoData: [{ roomType: 19, carryMin: 500, totalPeople: 27 }] });
  const window = {
    location: new URL("http://hall.test/21/0"),
    URLSearchParams,
    setInterval(fn, delay) {
      const id = ++timerId;
      timers.set(id, { fn, delay });
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
    },
  };
  const context = vm.createContext({
    self: { webpackChunk_N_E: chunks },
    document,
    window,
    URLSearchParams,
  });
  appScript.runInContext(context);
  listScript.runInContext(context);
  const react = {
    memo: (fn) => fn,
    useState(initial) {
      const index = stateIndex++;
      if (!mounted) states[index] = typeof initial === "function" ? initial() : initial;
      return [
        states[index],
        (value) => {
          states[index] = typeof value === "function" ? value(states[index]) : value;
        },
      ];
    },
    useRef(initial) {
      const index = refIndex++;
      return (refs[index] ??= { current: initial });
    },
    useLayoutEffect() {},
    useEffect(fn, deps) {
      const index = effectIndex++;
      if (effects[index] && deps.every((dep, i) => Object.is(dep, effects[index].deps[i]))) return;
      pendingEffects.push(() => {
        effects[index]?.cleanup?.();
        effects[index] = { deps, cleanup: fn() };
      });
    },
  };
  const jsx = (type, props) => ({ type, props });
  const generic = new Proxy(
    {},
    { get: (_target, name) => (name === "Lh" ? () => true : () => null) },
  );
  const modules = {
    5868: react,
    7876: { jsx, jsxs: jsx, Fragment: "fragment" },
    8847: () => () => null,
    9099: { useRouter: () => ({ pathname: window.location.pathname }) },
    8208: {
      async j6(params, options) {
        requests.push({ params, options });
        return { msgCode: 200, data: [await response()] };
      },
    },
    5916: new Proxy({}, { get: (_target, name) => name }),
  };
  // Load the real menu, request builder, op=38 response processing and list cache from _app.
  // Only transport and rendering dependencies are substituted.
  const applicationModules = new Set([1163, 2627, 3226, 3313, 3596, 4988, 6606, 7654, 7839]);
  const require = (id) => {
    if (id in modules) return modules[id];
    if (!applicationModules.has(id)) return generic;
    const exports = (modules[id] = {});
    chunks[0][1][id]({ exports }, exports, require);
    return exports;
  };
  require.d = (target, getters) => {
    for (const [key, get] of Object.entries<any>(getters))
      Object.defineProperty(target, key, { get });
  };
  require.n = (value) => () => value;
  const exports: { [key: string]: any } = {};
  chunks[1][1][5408]({}, exports, require);
  const props = {
    roomInfoData: [{ roomType: 19, carryMin: 500, totalPeople: 9 }],
    gameType: 19,
    subTypeIndex: 0,
    maintenanceGameTypeList: [],
    maintenanceEndDate: "",
  };
  function render() {
    stateIndex = 0;
    refIndex = 0;
    effectIndex = 0;
    const tree = exports.A(props);
    mounted = true;
    for (const fn of pendingEffects.splice(0)) fn();
    return tree;
  }
  return {
    document,
    requests,
    timers,
    listeners,
    props,
    states,
    initialSelection(script: vm.Script, pageProps) {
      script.runInContext(context);
      const page: { A?: (props) => any } = {};
      chunks[2][1][6912]({}, page, require);
      const tree = page.A!(pageProps);
      const selector = tree.props.children.find(
        (child) => child?.props?.categoryCode !== undefined,
      );
      const { categoryCode, gameType, subTypeIndex } = selector.props;
      return [categoryCode, gameType, subTypeIndex];
    },
    setResponse(fn) {
      response = fn;
    },
    render,
    mount: render,
    unmount() {
      for (const effect of effects) effect.cleanup?.();
    },
    tick() {
      assert.equal(timers.size, 1);
      return [...timers.values()][0].fn();
    },
  };
}

function displayedPeople(tree) {
  const spans = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (node.type === "span" && node.props?.className === "people")
      spans.push(node.props.children.at(-1));
    visit(node.props?.children);
  };
  visit(tree);
  return spans;
}

test("Texas tournament cards use the configured name regardless of prize pool", () => {
  const localized = JSON.stringify([
    { lang: "en", championshipName: "Freeroll" },
    { lang: "zh_cn", championshipName: "德州每日免费赛" },
  ]);
  for (const [championshipName, totalPot, registerGold, expected] of [
    [localized, 0, 0, "德州每日免费赛"],
    ["周末挑战赛", 50000, 100, "周末挑战赛"],
    ["[]", 0, 0, "德州每日免费赛"],
    ["[]", 300, 10, "每日德州付费赛"],
  ] as const) {
    const h = componentHarness();
    const match = { id: 10, championshipName, totalPot, registerGold, serviceGold: 0,
      currentPlayer: 5, championshipStatus: 1, startTime: Date.now() + 3600000 };
    Object.assign(h.props, { subTypeIndex: 1, roomInfoData: [match] });
    const card = h.mount().props.children.props.children[1].props.children[0];
    const row = card.type(card.props);
    const title = row.props.children.find((child) => child?.type === "h3");
    assert.equal(title.props.children, expected);
    assert.equal(title.props.title, expected);
    assert.equal(row.props.children.at(-1).props.children.at(-1), 5);
    h.unmount();
  }
});

test("ordinary list renders the refreshed population from a silent op=38 response", async () => {
  const adapted = componentHarness();
  assert.deepEqual(displayedPeople(adapted.mount()), [9]);
  assert.equal([...adapted.timers.values()][0].delay, 5000);
  await adapted.tick();
  assert.equal(adapted.requests[0].params.op, 38);
  assert.equal(adapted.requests[0].options.silent, true);
  assert.deepEqual(displayedPeople(adapted.render()), [27]);
  adapted.unmount();
  assert.equal(adapted.timers.size, 0);
  assert.equal(adapted.listeners.size, 0);
});

test("refresh follows real menu request mappings and skips MTT or unknown lists", async () => {
  for (const [gameType, subTypeIndex, requestTypes, delay] of [
    [19, 0, [19], 5000],
    [21, 0, [21], 5000],
    [31, 0, [31, 311], 5000],
    [1006, 2, [26], 5000],
    [201, 0, [200], 5000],
    [46, 0, [2000], 5000],
    [1000, 0, [1000], 1000],
    [1001, 0, [1001], 1000],
    [1002, 0, [1002], 1000],
    [1003, 0, [1003], 1000],
    [1004, 0, [1004], 5000],
  ] as const) {
    const h = componentHarness();
    Object.assign(h.props, { gameType, subTypeIndex });
    h.mount();
    assert.equal([...h.timers.values()][0].delay, delay);
    await h.tick();
    assert.deepEqual(
      h.requests.map(({ params }) => params.gameType),
      requestTypes,
    );
    assert.ok(h.requests.every(({ params, options }) => params.op === 38 && options.silent));
    h.unmount();
  }
  for (const [gameType, subTypeIndex] of [
    [19, 1],
    [54321, 0],
  ]) {
    const h = componentHarness();
    Object.assign(h.props, { gameType, subTypeIndex });
    h.mount();
    assert.equal(h.timers.size, 0);
    assert.equal(h.requests.length, 0);
  }
});

test("existing hidden-page, pending-request and unmount guards remain effective", async () => {
  const h = componentHarness();
  h.mount();
  h.document.hidden = true;
  await h.tick();
  assert.equal(h.requests.length, 0);
  h.document.hidden = false;
  const { promise, resolve } = Promise.withResolvers<unknown>();
  h.setResponse(() => promise);
  const pending = h.tick();
  await h.tick();
  assert.equal(h.requests.length, 1);
  h.unmount();
  resolve({ roomInfoData: [{ totalPeople: 88 }] });
  await pending;
  assert.equal(h.states[0], null, "late response cannot update an unmounted list");
});

for (const change of ["new room data", "leaving and returning to the tab"] as const) {
  test(`an older in-flight response is discarded after ${change}`, async () => {
    const h = componentHarness();
    h.mount();
    const { promise, resolve } = Promise.withResolvers<unknown>();
    h.setResponse(() => promise);
    const pending = h.tick();
    if (change === "new room data") {
      h.props.roomInfoData = [{ roomType: 19, carryMin: 500, totalPeople: 42 }];
    } else {
      h.props.subTypeIndex = 1;
      h.render();
      assert.equal(h.timers.size, 0, "switching to MTT stops the room timer");
      h.props.subTypeIndex = 0;
    }
    h.render();
    resolve({ roomInfoData: [{ roomType: 19, totalPeople: 88 }] });
    await pending;
    assert.deepEqual(displayedPeople(h.render()), [h.props.roomInfoData[0].totalPeople]);
    h.unmount();
  });
}

test("served hall components refresh lists and resolve direct room or electronic category links", async (t) => {
  const app = await createApp({
    env: "prod",
    config: { public: { hall_url: "http://hall.example" } },
    log: console,
    matchStore: { listMatches: () => [] },
    roomStore: { list: () => [] },
  });
  const server = http.createServer(app);
  await new Promise<any>((resolve: (value?: any) => void) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  t.after(() => new Promise<any>((resolve: (value?: any) => void) => server.close(resolve)));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const list = await fetch(`${origin}/_next/static/chunks/${bundle}`);
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("cache-control"), "private, no-cache");
  assert.equal(await list.text(), adaptRoomListRefresh(source));
  assert.equal(fs.readFileSync(bundleFile, "utf8"), source);
  const get = async (path: string) => {
    const response = await fetch(origin + path, { redirect: "manual" });
    assert.equal(response.status, 200);
    return response.text();
  };
  const pagePath = entry.match(/src="(\/_next\/static\/chunks\/6912-[a-f0-9]+\.js)"/)![1];
  const page = new vm.Script(await get(pagePath));
  for (const [path, selected] of [
    ["/26/30", [1, 1006, 0]],
    ["/19/101", [1, 19, 1]],
    ["/1002/51", [2, 1000, 2]],
    ["/2000/99", [4, 46, 0]],
    ["/2000/2", [4, 46, 2]],
  ] as const) {
    const html = await get(path + "?userId=42&userToken=dev&openId=42&v=2.0.1279");
    const data = JSON.parse(html.match(/<script id="__NEXT_DATA__"[^>]*>([^<]+)<\/script>/)![1]);
    assert.deepEqual(
      componentHarness().initialSelection(page, data.props.pageProps),
      selected,
      path,
    );
  }
  const fish = await get("/fish?userId=42&userToken=dev&openId=42&v=2.0.1279");
  const fishData = JSON.parse(fish.match(/<script id="__NEXT_DATA__"[^>]*>([^<]+)<\/script>/)![1]);
  assert.equal(fishData.page, "/fish");
  assert.deepEqual(fishData.query, {});
  assert.deepEqual(fishData.props.pageProps, {});
  assert.throws(() => adaptRoomListRefresh("unrelated client"), /layout changed/);
});

test("electronic gameUrl localization preserves the native op45 launch and signed query", () => {
  const original = fs.readFileSync(new URL(appPath, hall), "utf8");
  const adapted = adaptLocalElectronicGameUrl(original);
  new vm.Script(adapted);
  assert.ok(adapted.includes("op:45,gameType:l.YS,roomType:l.YS,playMode:n"));
  const start = adapted.indexOf('function d(e){if(!e||"object"!=typeof e)return"";let t=e=>{');
  const end = adapted.indexOf("function c(e)", start);
  assert.ok(start >= 0 && end > start);
  const selectGameUrl = vm.runInNewContext(`(${adapted.slice(start, end)})`, {
    URL,
    location: {
      href: "http://127.0.0.1:11042/_next/static/chunks/pages/_app.js",
      protocol: "http:",
      host: "127.0.0.1:11042",
    },
  });
  const gameUrl = selectGameUrl({
    gameUrl:
      "https://sk.xghostx.top/135/index.html?l=zh&ot=issued-ot&ops=issued-ops&btt=1&or=staticskg1.buzhaoji.top&merchant=issued-merchant",
  });
  const local = new URL(gameUrl);
  assert.equal(local.origin, "http://127.0.0.1:11042");
  assert.equal(local.pathname, "/135/index.html");
  assert.equal(local.searchParams.get("or"), "//127.0.0.1:11042");
  assert.equal(local.searchParams.get("ot"), "issued-ot");
  assert.equal(local.searchParams.get("ops"), "issued-ops");
  assert.equal(local.searchParams.get("merchant"), "issued-merchant");
  assert.throws(() => adaptLocalElectronicGameUrl("unrelated client"), /URL selector changed/);
});
