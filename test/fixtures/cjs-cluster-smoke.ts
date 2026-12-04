import assert from "node:assert/strict";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.resolve(process.argv[2]);
const app = require(path.join(root, "ecosystem.config.cjs")).apps.find(
  (app) => app.name === "gogame-client-web",
);

async function main() {
  const reservation = net.createServer();
  await new Promise<any>((resolve: (value?: any) => void) =>
    reservation.listen(0, "127.0.0.1", resolve),
  );
  const port = (reservation.address() as net.AddressInfo).port;
  await new Promise<any>((resolve: (value?: any) => void) => reservation.close(resolve));
  // Match the PM2 entry and its Node preload; cluster inherits the Node arguments.
  const loader = path.join(import.meta.dirname, "cjs-pm2-loader.ts");
  const child = spawn(app.interpreter, [...(app.node_args ?? []), loader, app.script], {
    cwd: root,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: {
      ...process.env,
      ...app.env,
      GOGAME_SERVICE_CONFIG: JSON.stringify({
        env: "prod",
        server_ip: "127.0.0.1",
        client_web_port: port,
        client_web_workers: 2,
      }),
    },
  });
  let output = "",
    status;
  const closed = new Promise<any>((resolve: (value?: any) => void) =>
    child.once("close", (code) => {
      status = code;
      resolve(code);
    }),
  );
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  async function until(predicate) {
    const end = Date.now() + 20000;
    while (!predicate()) {
      if (status !== undefined || Date.now() > end) throw new Error(output);
      await new Promise<any>((resolve: (value?: any) => void) => setTimeout(resolve, 50));
    }
  }
  const pids = () =>
    [...output.matchAll(/worker ready slot=\d+ pid=(\d+)/g)].map((match) => match[1]);
  try {
    await until(() => pids().length === 2);
    const origin = `http://127.0.0.1:${port}`;
    const get = async () => {
      const response = await fetch(origin + "/2.0.1279/", { headers: { Connection: "close" } });
      assert.equal(response.status, 200);
      return response.text();
    };
    assert.doesNotMatch(await get(), /GOGAME-DEV|GOGAME-HALL/);
    child.send({ type: "client-web:shutdown" });
    assert.equal(await closed, 0);
    console.log("PASS_CJS_CLUSTER");
  } finally {
    if (status === undefined) {
      child.send({ type: "client-web:shutdown" }, () => {});
      await closed;
    }
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
