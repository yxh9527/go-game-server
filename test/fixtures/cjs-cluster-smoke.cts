const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const root = path.resolve(process.argv[2]);
const app = require(path.join(root, "ecosystem.config.cjs")).apps.find(
  (app) => app.name === "gogame-client-web",
);

async function main() {
  const reservation = net.createServer();
  await new Promise<any>((resolve: (value?: any) => void) =>
    reservation.listen(0, "127.0.0.1", resolve),
  );
  const port = reservation.address().port;
  await new Promise<any>((resolve: (value?: any) => void) => reservation.close(resolve));
  // Launch exactly the compiled entry used by PM2, without a dev source tree.
  const child = spawn(app.interpreter, [path.join(__dirname, "cjs-pm2-loader.cts"), app.script], {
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
    const initial = pids();
    const origin = `http://127.0.0.1:${port}`;
    const get = async () => {
      const response = await fetch(origin + "/2.0.1279/", { headers: { Connection: "close" } });
      assert.equal(response.status, 200);
      return response.text();
    };
    assert.doesNotMatch(await get(), /GOGAME-DEV|GOGAME-HALL/);
    const file = path.join(root, "client-web/src/app.cjs");
    const original = fs.readFileSync(file, "utf8");
    const updated = original.replace(".send(html);", '.send(html+"<!--compiled-hot-update-->");');
    assert.notEqual(updated, original);
    fs.writeFileSync(file, updated);
    await until(() => (output.match(/reason=app\.cjs/g) || []).length >= 2);
    for (let index = 0; index < 6; index++) assert.match(await get(), /compiled-hot-update/);
    assert.deepEqual(pids(), initial, "hot update must not restart worker processes");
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
