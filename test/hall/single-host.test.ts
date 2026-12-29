import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import vm from "node:vm";
import express from "express";
import { mountWeb, publicWsHost, publicHundredWsHost } from "../../hall/src/web";
import { browserEndpoints, clientEndpointScript } from "../../shared/client-version";
import { toClientMatch } from "../../hall/src/to-client";

const config = {
  game_server: "127.0.0.1:11041",
  public: {
    hall_url: "http://172.21.211.216:11042",
    client_url: "http://172.21.211.216:4000",
    game_ws_url: "ws://172.21.211.216:11041",
    hundred_ws_url: "ws://172.21.211.216:11041/hundred",
  },
};

test("one host uses configured public sockets in dev and prod without changing internal targets", () => {
  for (const mode of ["dev", "prod"]) {
    assert.equal(publicWsHost(null, config, mode), "172.21.211.216:11041");
    assert.equal(publicHundredWsHost(null, config, mode), "172.21.211.216:11041/hundred");
  }
  assert.equal(config.game_server, "127.0.0.1:11041");
  assert.equal(
    toClientMatch({ domain: "internal:11041" }, { publicGameServer: "game.example:8445" }).domain,
    "game.example:8445",
  );
  assert.deepEqual(browserEndpoints({}), {});
  assert.deepEqual(browserEndpoints({ public: { slots_api_url: "https://api.example.com/" } }), {
    slots_api_url: "https://api.example.com",
  });
  for (const url of ["file:///x", "https://u:p@host", "http://host/path"]) {
    assert.throws(() => browserEndpoints({ public: { client_url: url } }));
  }
  for (const url of ["file:///x", "https://u:p@host", "http://host/path", "https://api.example.com?x=1"]) {
    assert.throws(() => browserEndpoints({ public: { slots_api_url: url } }));
  }
});

// Exercise the exported iframe component's preload effect and read the iframe it renders.
function iframeDestination(source: string, location: URL): URL {
  const chunks = [], states = [], effects = [], timers = [];
  vm.runInNewContext(source, {
    self: { webpackChunk_N_E: chunks }, window: { location, URLSearchParams },
    URL, URLSearchParams, setTimeout: (fn) => timers.push(fn),
  });
  const factories = chunks[0][1];
  let stateIndex = 0;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    7876: { jsx, jsxs: jsx },
    5868: {
      useState(initial) {
        const index = stateIndex++;
        return [states[index] ?? initial, (next) => { states[index] = next; }];
      },
      useRef: (current) => ({ current }),
      useEffect: (effect) => effects.push(effect),
    },
    9099: { useRouter: () => ({ pathname: location.pathname }) },
    7654: { Zw: () => false },
    6697: { kM: () => false },
    5025: {},
    6606: {}, // The export's actual path and launch-query parser.
  };
  const require = (id) => modules[id];
  require.n = (value) => () => value;
  require.d = (target, getters) => {
    for (const [key, get] of Object.entries<any>(getters)) Object.defineProperty(target, key, { get });
  };
  factories[6606]({}, modules[6606], require);
  const iframe: { Ay?: () => any } = {};
  factories[3857]({}, iframe, require);
  iframe.Ay!();
  effects[0]();
  assert.equal(timers.length, 1);
  timers[0]();
  stateIndex = 0;
  const element = iframe.Ay!().props.children[0].props.children;
  assert.equal(element.type, "iframe");
  return new URL(element.props.src);
}

test("IP hall serves configured iframe origin and keeps login parameters without redirect loops", async () => {
  const app = express();
  mountWeb(app, { config });
  const server = http.createServer(app);
  await new Promise<any>((resolve: (value?: any) => void) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  const origin = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  try {
    const root = await fetch(origin + "/?userId=42&token=issued%2Bvalue", { redirect: "manual" });
    const target = new URL(root.headers.get("location"));
    assert.equal(target.origin, config.public.hall_url);
    assert.equal(target.searchParams.get("userToken"), "issued+value");
    const launch = await fetch(origin + target.pathname + target.search, { redirect: "manual" });
    assert.equal(launch.status, 200);
    const appScript = (await launch.text()).match(/src="(\/_next\/static\/chunks\/pages\/_app-[a-f0-9]+\.js)"/)![1];
    const response = await fetch(origin + appScript);
    assert.equal(response.status, 200);
    const frame = iframeDestination(await response.text(), target);
    assert.equal(frame.origin, config.public.client_url);
    assert.equal(frame.pathname, "/2.0.1279/");
    for (const name of ["userId", "openId", "userToken"]) {
      assert.equal(frame.searchParams.get(name), target.searchParams.get(name));
    }
    assert.equal(frame.searchParams.get("gameType"), "21");
    assert.equal(frame.searchParams.get("isWebHall"), "1");
  } finally {
    server.closeAllConnections();
    await new Promise<any>((resolve: (value?: any) => void) => server.close(resolve));
  }
});

test("client endpoint bridge uses hall API and respects configured ws and wss", async () => {
  for (const scheme of ["ws", "wss"]) {
    const sockets = [],
      calls = [];
    class Native {
      static OPEN = 1;
      constructor(...args) {
        sockets.push(args);
      }
    }
    function Xhr() {}
    Xhr.prototype.open = function (...args) {
      calls.push(args);
    };
    const window = { WebSocket: Native, fetch: async (...args) => calls.push(args) };
    const selected = {
      public: {
        ...config.public,
        game_ws_url: `${scheme}://172.21.211.216:11041`,
        hundred_ws_url: `${scheme}://172.21.211.216:11041/hundred`,
      },
    };
    vm.runInNewContext(
      clientEndpointScript(selected)
        .replace(/^<script>/, "")
        .replace(/<\/script>$/, ""),
      {
        window,
        XMLHttpRequest: Xhr,
        URL,
        Request,
        location: new URL(config.public.client_url),
      },
    );
    const socket = new window.WebSocket("wss://172.21.211.216:11041", ["game"]);
    new window.WebSocket("wss://172.21.211.216:11041/hundred");
    new window.WebSocket("wss://unrelated.example/");
    assert.ok(socket instanceof Native);
    assert.equal(window.WebSocket.OPEN, 1);
    assert.equal(sockets[0][0], `${scheme}://172.21.211.216:11041/`);
    assert.equal(sockets[1][0], `${scheme}://172.21.211.216:11041/hundred`);
    assert.equal(sockets[2][0], "wss://unrelated.example/");
    new Xhr().open("GET", "https://api.pansu.xyz/internal/v1/do?op=45&token=x%2By");
    assert.equal(calls[0][1], config.public.hall_url + "/api/internal/v1/do?op=45&token=x%2By");
    await window.fetch(new Request(config.public.client_url + "/api/internal/v1/do?op=46"));
    assert.equal(calls[1][0].url, config.public.hall_url + "/api/internal/v1/do?op=46");
  }
});
