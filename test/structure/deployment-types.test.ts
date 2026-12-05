import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import type * as ProductionExporter from "../../docker/export-production";
import type {
  DeploymentService,
  DeploymentCheck,
  Pm2Application,
  Pm2Environment,
} from "../../docker/deployment-types";

test("deployment contracts constrain service names, PM2 ownership and serialized configuration", () => {
  const verify = (
    app: Pm2Application,
    environment: Pm2Environment,
    exporter: typeof ProductionExporter,
  ): void => {
    // @ts-expect-error The health helper receives a service name, not a shard name.
    const service: DeploymentService = "game-server-1";
    // @ts-expect-error PM2 retains the original single primary process.
    app.exec_mode = "cluster";
    // @ts-expect-error The service snapshot is serialized JSON.
    environment.GOGAME_SERVICE_CONFIG = { env: "prod" };
    // @ts-expect-error Failed checks do not claim a successful instance summary.
    const result: DeploymentCheck = { name: "directory", ok: false, instances: [] };
    // @ts-expect-error Export destinations are filesystem paths.
    void exporter.exportProduction("/source", 42);
    void service;
    void result;
  };
  void verify;
  const result: DeploymentCheck = { name: "health", ok: true };
  assert.equal(result.ok, true);
});

test("collector readiness requires a WebSocket listener, not just a bound HTTP port", async (t) => {
  const server = http.createServer((_, response) => response.end());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await once(server, "close");
  });
  const port = (server.address() as AddressInfo).port;
  const probe = async () => {
    const file = fileURLToPath(new URL("../../docker/healthcheck.ts", import.meta.url));
    const child = spawn(process.execPath, [file, "logServer"], {
      env: { ...process.env, LOG_SERVER_PORT: String(port) },
    });
    const [code] = await once(child, "close");
    return code;
  };
  assert.equal(await probe(), 1);
  const collector = new WebSocketServer({ server });
  t.after(() => collector.close());
  assert.equal(await probe(), 0);
});

test("real health CLI checks all four service responses and rejects stale, malformed and unadapted responses", async (t) => {
  let reply = { status: 200, body: "" };
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url || "");
    response.writeHead(reply.status, { "Content-Type": "text/html", Location: "/redirected" });
    response.end(reply.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const port = (server.address() as AddressInfo).port,
    file = fileURLToPath(new URL("../../docker/healthcheck.ts", import.meta.url));
  const run = (service: string): Promise<{ code: number | null; stderr: string }> =>
    new Promise((resolve, reject) => {
      // Keep the production helper's fixed-port choices under assertion, then
      // redirect only this child process's HTTP transport to our isolated port.
      const script = [
        "const assert=require('node:assert/strict'),http=require('node:http'),get=http.get;",
        'process.argv=[process.execPath,"healthcheck",' + JSON.stringify(service) + "];",
        "const endpoints={hall:[11042,'/health'],match:[11040,'/health'],'game-server':[11041,'/'],'client-web':[4000,'/']};",
        'http.get=(options,callback)=>{const expected=endpoints[process.argv[2]];assert.equal(options.hostname,"127.0.0.1");assert.equal(options.port,expected[0]);assert.equal(options.path,expected[1]);return get({...options,port:' +
          port +
          "},callback);};",
        "require(" + JSON.stringify(file) + ");",
      ].join("\n");
      const child = spawn(process.execPath, ["--input-type=commonjs", "-e", script], {
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(Error("isolated health CLI timed out: " + stderr));
      }, 6000);
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk;
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        resolve({ code, stderr });
      });
    });
  for (const service of ["hall", "match", "game-server"] as const) {
    reply = {
      status: 200,
      body: JSON.stringify({ code: 0, data: { service, env: "prod" } }),
    };
    const result = await run(service);
    assert.equal(result.code, 0, result.stderr);
  }
  const cases: readonly {
    service: DeploymentService;
    status: number;
    body: string;
    code: number;
  }[] = [
    {
      service: "hall",
      status: 200,
      body: JSON.stringify({
        code: 0,
        data: { service: "hall", env: "dev" },
      }),
      code: 1,
    },
    {
      service: "hall",
      status: 200,
      body: JSON.stringify({ code: 0, data: { service: "hall" } }),
      code: 1,
    },
    {
      service: "hall",
      status: 200,
      body: JSON.stringify({
        code: 0,
        data: { service: "match", env: "prod" },
      }),
      code: 1,
    },
    { service: "hall", status: 200, body: "invalid json", code: 1 },
    {
      service: "client-web",
      status: 200,
      body: "<html><script>window.__GOGAME_ENDPOINTS__={}</script></html>",
      code: 0,
    },
    { service: "client-web", status: 200, body: "<html>missing adapter</html>", code: 1 },
    {
      service: "client-web",
      status: 302,
      body: "<html>window.__GOGAME_ENDPOINTS__</html>",
      code: 1,
    },
  ];
  for (const item of cases) {
    reply = { status: item.status, body: item.body };
    const result = await run(item.service);
    assert.equal(result.code, item.code, item.body + " " + result.stderr);
  }
  const before = requests.length;
  assert.equal((await run("unsupported")).code, 1);
  assert.equal(requests.length, before, "unknown services must not probe an endpoint");
  assert.ok(
    requests.every((url) => url === "/" || url === "/health"),
    "health checks must not follow redirects or request business routes",
  );
});
