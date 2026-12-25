import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { createRequire } from "node:module";
import { buildProduction, isProductionPath } from "../../scripts/build-prod";
import type { CjsManifest } from "../../scripts/cjs-types";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
test("business trees contain no tests or static cache imports", async () => {
  for (const directory of [
    "shared",
    "hall/src",
    "game-server/src",
    "match/src",
    "slots/src",
    "logServer",
  ]) {
    for (const file of await fs.readdir(path.join(root, directory), { recursive: true })) {
      assert.doesNotMatch(file, /\.(test|spec)\.[cm]?js$/);
      if (!file.endsWith(".ts")) continue;
      // slots 的回放脚本在各玩法旁，只有进入产物的模块才受生产依赖约束。
      if (directory === "slots/src" && !isProductionPath(`${directory}/${file}`)) continue;
      const source = await fs.readFile(path.join(root, directory, file), "utf8");
      assert.doesNotMatch(
        source,
        /(?:from\s*|import\s*)["'][^"']*\/(?:test|cache)\//,
        directory + "/" + file,
      );
    }
  }
});

test("production filter excludes development files but retains runtime caches and robot logic", () => {
  for (const file of [
    "test/hall/a.test.js",
    "cache/rpc/store.ts",
    "hall/src/a.test.js",
    "static/.git/config",
    "static/.tmp-debug.js",
    "game-server/src/example.spec.mts",
    "slots/src/games/sxlm_48/logicTest.ts",
    "slots/tests/testRtp/48.ts",
    "slots/testData/48-1.json",
  ]) {
    assert.equal(isProductionPath(file), false, file);
  }
  for (const file of [
    "game-server/src/record-cache.ts",
    "game-server/src/core/room/features.ts",
    "game-server/src/core/robot/robot.ts",
    "shared/rpc/implementations/prod/busRpcProd.ts",
  ]) {
    assert.equal(isProductionPath(file), true, file);
  }
});

// Run the actual builder against a private source tree. Never edit the checkout,
// transplant bytecode, or hand-author a release fingerprint in an integration test.
async function buildReleaseFixtures(releases: string, bytecode: boolean) {
  const project = await fs.mkdtemp(path.join(root, "dist", "release-input-"));
  try {
    for (const file of [
      "ecosystem.config.ts",
      "package.json",
      "scripts/production-package-lock.json",
      ".npmrc",
      "shared",
      "logServer",
      ...["build-prod", "compile-cjs", "cjs-runtime", "cjs-types", "game-release-graph"].map(
        (s) => `scripts/${s}.ts`,
      ),
      ...["hall", "game-server", "match", "slots"].flatMap((s) => [
        `${s}/src`,
        `${s}/package.json`,
      ]),
    ]) {
      await fs.cp(path.join(root, file), path.join(project, file), {
        recursive: true,
        filter: (source) => isProductionPath(path.relative(root, source)),
      });
    }
    const builder: { buildProduction: typeof buildProduction } = await import(
      pathToFileURL(path.join(project, "scripts/build-prod.ts")).href
    );
    await fs.mkdir(releases, { recursive: true });
    async function publish(id: string) {
      const outputDir = path.join(project, "dist", id);
      await builder.buildProduction({ outputDir, includeStatic: false, bytecode });
      const target = path.join(releases, id);
      // Windows can EPERM on rename across dirs while AV/indexers hold handles;
      // copy + rm is slower but stable for the smoke fixture.
      await fs.cp(outputDir, target, { recursive: true });
      await fs.rm(outputDir, { recursive: true, force: true });
    }
    const games = path.join(project, "game-server/src/games");
    const holdem = path.join(games, "holdem/config.ts");
    await fs.writeFile(holdem, (await fs.readFile(holdem, "utf8")).replace("betTime: 11", "betTime: 73"));
    const scratch = path.join(games, "ggl-mjhl/config.ts");
    await fs.writeFile(scratch, (await fs.readFile(scratch, "utf8")).replace('title: "麻将胡了"', 'title: "candidate scratch"'));
    for (const game of ["ggl-mjhl", "ggl-queen"]) {
      await fs.writeFile(
        path.join(games, game, "reel-config.ts"),
        `import { scratchReelProfile } from "../../core/scratch/reel-profile";
export default scratchReelProfile({ rows: 4, length: 8, prefix: [1,1,1,1], cycle: [10], offsets: [0,0,0,0,0] });`,
      );
    }
    const slots = path.join(project, "slots/src");
    async function changeSlot(file: string, before: string, after: string) {
      const source = path.join(slots, file);
      const original = await fs.readFile(source, "utf8");
      const updated = original.replace(before, after);
      assert.notEqual(updated, original, `fixture did not change ${file}`);
      await fs.writeFile(source, updated);
    }
    await changeSlot("games/www_24/config.ts", "cs: 0.3, ml: 2", "cs: 0.9, ml: 2");
    await publish("v2");
    // niuniu/hand.ts is reverse-imported by resident core control — patching it changes residentDigest.
    // Patch hundred-niuniu's default adapter and ordinary niuniu config instead (games-local only).
    const hundredHand = path.join(games, "hundred-niuniu/hand.ts");
    const hundredConfig = path.join(games, "hundred-niuniu/config.ts");
    await fs.writeFile(hundredConfig, (await fs.readFile(hundredConfig, "utf8")).replace("betSeconds: 20", "betSeconds: 29"));
    await fs.writeFile(hundredHand, (await fs.readFile(hundredHand, "utf8")).replace(
      "=> evaluate(cards, rankRules);", '=> ({ ...evaluate(cards, rankRules), cardType: "release rank" });',
    ));
    const niuConfig = path.join(games, "niuniu/config.ts");
    await fs.writeFile(niuConfig, (await fs.readFile(niuConfig, "utf8")).replace('name: "棋牌牛牛"', 'name: "release niuniu"'));
    await changeSlot("games/www_24/logic.ts", "rl: [...rl]", "rl: [...rl].reverse()");
    await changeSlot("games/sxlm_48/utils.ts", "`${result}MG#", "`v3:${result}MG#");
    await changeSlot("games/sxlm_48/utils.ts", "...historyPanel(state),", "...historyPanel(state), revision: 3,");
    await publish("v3");
    await changeSlot("core/baseLogic.ts", "super(code);", "super('core:' + code);");
    const sharedRules = path.join(project, "shared/holdem-room.ts");
    const rules = await fs.readFile(sharedRules, "utf8");
    await fs.writeFile(sharedRules, rules.replace("该德州", "新版德州").replace('?? "5-8"', '?? "6-9"'));
    await publish("core");
  } finally {
    await fs.rm(project, { recursive: true, force: true });
  }
}

async function checkProductionBundle(bytecode: boolean) {
  const outputDir = path.join(
    root,
    `dist/test-production-${bytecode ? "jsc" : "js"}-${process.pid}`,
  );
  try {
    await buildProduction({
      outputDir,
      includeStatic: false,
      ...(!bytecode && { bytecode: false }),
    });
    const manifest = JSON.parse(
      await fs.readFile(path.join(outputDir, "build-manifest.json"), "utf8"),
    );
    const runtimeManifestFile = path.join(outputDir, "shared/cjs-manifest.json");
    const runtimeManifest: CjsManifest = JSON.parse(await fs.readFile(runtimeManifestFile, "utf8"));
    assert.equal(Boolean(runtimeManifest.bytecodeTarget), bytecode);
    const suffix = runtimeManifest.bytecodeTarget ? "jsc" : "js";
    const outputFiles = new Set<string>();
    const forbidden = bytecode ? /\.(?:[cm]?js|[cm]?ts)$/ : /\.(?:[cm]js|[cm]?ts|jsc)$/;
    for (const entry of await fs.readdir(outputDir, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      const file = path
        .relative(outputDir, path.join(entry.parentPath, entry.name))
        .replaceAll("\\", "/");
      outputFiles.add(file);
      if (file !== "ecosystem.config.cjs" && !file.startsWith("static/")) {
        assert.doesNotMatch(file, forbidden);
      }
    }
    for (const file of runtimeManifest.modules) {
      assert.ok(file.endsWith(`.${suffix}`) && outputFiles.has(file), file);
    }
    assert.ok(runtimeManifest.modules.includes(`game-server/src/create-handler.${suffix}`));
    const gameFiles = runtimeManifest.gameRelease.hotModules!;
    const hallFiles = runtimeManifest.serviceReleases![`hall/src/http-handlers.${suffix}`].modules;
    assert.ok(hallFiles.includes(`hall/src/client/http-handlers.${suffix}`), "client resources reload with hall");
    for (const name of ["holdem-room", "holdem-replay-format", "holdem-replay-store"]) {
      const file = `shared/${name}.${suffix}`;
      assert.ok(gameFiles.includes(file) && hallFiles.includes(file), file);
    }
    for (const files of [gameFiles, hallFiles]) {
      assert.ok(!files.some(file => file.startsWith("shared/rpc/")));
      for (const fixed of ["shared/logger", "shared/hot-import", "shared/tournament-blinds", "game-server/src/games/holdem/cards"]) {
        assert.ok(!files.includes(`${fixed}.${suffix}`), fixed);
      }
    }
    const slots = runtimeManifest.serviceReleases?.[`slots/src/http/handler.${suffix}`];
    assert.ok(slots?.modules.includes(`slots/src/core/baseLogic.${suffix}`));
    assert.ok(slots?.modules.includes(`slots/src/games/sxlm_48/logic.${suffix}`));
    assert.ok(!slots?.modules.includes(`slots/src/proto/48.${suffix}`));
    const encryption = `slots/src/core/pgEncryption.${suffix}`;
    assert.ok(runtimeManifest.modules.includes(encryption), "production HTTP requires the PG transport module");
    assert.ok(!slots.modules.includes(encryption), "the transport must stay resident across gameplay updates");
    for (const file of runtimeManifest.modules.filter(file => /^slots\/src\/games\/[^/]+\/logic\./.test(file))) {
      const game = runtimeManifest.serviceReleases?.[file];
      assert.ok(game && slots.modules.includes(file), file);
      assert.ok(game.modules.includes(`slots/src/core/baseLogic.${suffix}`), file);
      for (const dependency of ["config", "utils"]) {
        const target = file.replace(/logic\.(js|jsc)$/, `${dependency}.${suffix}`);
        if (outputFiles.has(target)) assert.ok(game.modules.includes(target), target);
      }
      assert.ok(!game.modules.some(name => name.startsWith("slots/src/proto/")), file);
    }
    for (const file of outputFiles) assert.doesNotMatch(file, /^slots\/(?:docs\/|tests\/|testData\/|.*\/logicTest\.)/);
    const loggerSources = await fs.readdir(path.join(root, "logServer"), { recursive: true });
    for (const file of loggerSources) {
      if (!file.endsWith(".ts") || !isProductionPath(file)) continue;
      const module = "logServer/" + file.replaceAll("\\", "/").replace(/\.ts$/, `.${suffix}`);
      assert.ok(runtimeManifest.modules.includes(module), module);
    }
    assert.ok(outputFiles.has(`shared/cjs-runtime.${suffix}`));
    for (const directory of ["scripts", "docker"]) {
      await assert.rejects(fs.stat(path.join(outputDir, directory)), { code: "ENOENT" });
    }
    assert.ok(manifest.files.every(isProductionPath));
    assert.equal(
      new Set(manifest.files).size,
      manifest.files.length,
      "each artifact is packaged only once",
    );
    assert.equal(
      manifest.files.some((file) => file.startsWith("cache/") || file.startsWith("test/")),
      false,
    );
    assert.ok(manifest.files.includes("ecosystem.config.cjs"));
    assert.ok(manifest.files.includes(".npmrc"), "npm 12 must allow the pinned root tarball");
    const ecosystemFile = path.join(outputDir, "ecosystem.config.cjs");
    const previousDockerMode = process.env.GOGAME_DOCKER;
    let ecosystem;
    try {
      process.env.GOGAME_DOCKER = "1";
      ecosystem = createRequire(import.meta.url)(ecosystemFile);
    } finally {
      if (previousDockerMode === undefined) delete process.env.GOGAME_DOCKER;
      else process.env.GOGAME_DOCKER = previousDockerMode;
    }
    const names = ecosystem.apps.map((app) => app.name);
    assert.equal(names[0], "gogame-logServer", "the collector must start before business services");
    assert.deepEqual(
      names.filter((name) => name.startsWith("gogame-game-server-")),
      [
        "gogame-game-server-1",
        "gogame-game-server-2",
        "gogame-game-server-3",
        "gogame-game-server-4",
      ],
    );
    assert.deepEqual(
      names.filter((name) => !name.startsWith("gogame-game-server-")),
      ["gogame-logServer", "gogame-match", "gogame-hall", "gogame-slots"],
    );
    for (const app of ecosystem.apps) {
      assert.equal(app.cwd, outputDir, "PM2 must run the deployed bundle, not the source checkout");
      const service = app.name.startsWith("gogame-game-server-")
        ? "game-server"
        : app.name.slice("gogame-".length);
      assert.equal(app.script, path.join(outputDir, service, `src/boot.${suffix}`));
      assert.deepEqual(app.node_args ?? [], bytecode ? ["--require", ecosystemFile] : []);
      await fs.access(app.script);
      assert.equal(app.exec_mode, "fork");
      assert.equal(app.instances, 1);
      assert.equal(app.watch, false, "deployed services must not watch source files");
      assert.equal(app.env.GOGAME_ENV, "prod");
      assert.equal(app.env.IS_DEV, "0");
      assert.equal(app.env.NODE_ENV, "production");
      assert.equal(
        app.env_development,
        undefined,
        "production package must not expose a development launch profile",
      );
      assert.ok(app.kill_timeout >= 12000, "allow graceful shutdown before force kill");
    }
    assert.equal(
      manifest.files.some((file) => file.endsWith("config.yaml")),
      false,
    );
    assert.equal(manifest.serverFormat, "commonjs-async-factory");
    for (const service of ["hall", "game-server", "match", "slots"]) {
      const app =
        ecosystem.apps.find((item) => item.name === `gogame-${service}`) ||
        (service === "game-server"
          ? ecosystem.apps.find((item) => item.name === "gogame-game-server-1")
          : null);
      const config = JSON.parse(app.env.GOGAME_SERVICE_CONFIG);
      assert.equal(config.env, "prod");
      if (service === "hall") {
        assert.ok(config.public.hall_url);
        assert.equal(config.public.client_url, config.public.hall_url);
      }
      if (service === "game-server") {
        assert.equal(config.finance.provider, "lottery");
        assert.deepEqual(config.finance.banker_net_room_types, [31, 58, 59]);
        assert.deepEqual(
          config.finance.room_types,
          [19, 24, 25, 26, 27, 28, 30, 31, 32, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 62],
        );
      }
      if (config.wallet) {
        assert.equal(config.wallet.mode, "online");
        assert.equal(config.wallet.local_balance, undefined);
      }
    }
    const pkg = JSON.parse(await fs.readFile(path.join(outputDir, "package.json"), "utf8"));
    assert.equal(pkg.type, "commonjs");
    assert.equal(pkg.scripts.dev, undefined);
    assert.equal(pkg.scripts.test, undefined);
    assert.ok(pkg.workspaces.includes("logServer"));
    assert.ok(pkg.workspaces.includes("slots"));
    for (const service of pkg.workspaces) {
      const workspaceDir = path.join(outputDir, service);
      const workspace = JSON.parse(
        await fs.readFile(path.join(workspaceDir, "package.json"), "utf8"),
      );
      assert.equal(workspace.type, "commonjs");
      if (service === "logServer") assert.equal(workspace.name, "gogame-logserver");
      for (const [cwd, script] of [
        [outputDir, pkg.scripts[service]],
        [workspaceDir, workspace.scripts.start],
      ]) {
        const [command, action, configFile, only, name] = script.split(" ");
        assert.deepEqual([command, action, only], ["pm2", "start", "--only"]);
        assert.equal(path.resolve(cwd, configFile), ecosystemFile);
        const app = ecosystem.apps.find((entry) => entry.name === name);
        assert.ok(app, `Unknown PM2 application: ${name}`);
        assert.equal(app.script, path.join(workspaceDir, "src", `boot.${suffix}`));
      }
      // Exercise the configured service entry without contacting production backends.
      const app = ecosystem.apps.find(
        (entry) => entry.script === path.join(workspaceDir, "src", `boot.${suffix}`),
      );
      if (service === "logServer") {
        const child = fork(path.join(root, "test/fixtures/cjs-pm2-loader.ts"), [app.script], {
          cwd: app.cwd,
          execArgv: app.node_args ?? [],
          env: { ...process.env, ...app.env, LOG_SERVER_HOST: "127.0.0.1", LOG_SERVER_PORT: "0" },
        });
        try {
          const signal = AbortSignal.timeout(5000);
          assert.equal((await once(child, "message", { signal }))[0], "ready");
          const exited = once(child, "exit", { signal });
          child.kill("SIGTERM");
          // Windows terminates a child directly rather than delivering SIGTERM to Node.
          assert.deepEqual(
            await exited,
            process.platform === "win32" ? [null, "SIGTERM"] : [0, null],
          );
        } finally {
          child.kill("SIGKILL");
        }
        continue;
      }
      const launch = spawnSync(
        process.execPath,
        [...(app.node_args ?? []), app.script, "--config"],
        {
          cwd: app.cwd,
          encoding: "utf8",
          timeout: 5000,
          windowsHide: true,
          env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
        },
      );
      assert.equal(launch.status, 1, launch.stderr || launch.error?.message);
      assert.match(launch.stderr, /--config requires a file path/);
      // Node may inject ANSI resets mid-path in colored stacks; compare a colorless stderr.
      assert.ok(launch.stderr.replace(/\u001b\[[0-9;]*m/g, "").includes(app.script));
    }
    const lock = JSON.parse(await fs.readFile(path.join(outputDir, "package-lock.json"), "utf8"));
    assert.deepEqual(lock.packages[""].workspaces, pkg.workspaces);
    const sourceLock = JSON.parse(await fs.readFile(path.join(root, "package-lock.json"), "utf8"));
    assert.equal(sourceLock.packages["node_modules/pm2"], undefined);
    assert.ok(pkg.dependencies.pm2);
    assert.equal(lock.packages["node_modules/pm2"].version, pkg.dependencies.pm2);
    assert.deepEqual(lock.packages[""].dependencies, pkg.dependencies);
    for (const dependency of ["chokidar", "pino", "pino-pretty", "pino-roll", "uWebSockets.js"]) {
      assert.ok(
        pkg.dependencies[dependency] && lock.packages[`node_modules/${dependency}`],
        dependency,
      );
    }
    assert.equal(lock.packages["node_modules/gogame-logserver"].resolved, "logServer");
    for (const service of pkg.workspaces) {
      assert.ok(lock.packages[service]);
      const workspace = JSON.parse(
        await fs.readFile(path.join(outputDir, service, "package.json"), "utf8"),
      );
      assert.equal(workspace.devDependencies, undefined, `${service} production devDependencies`);
    }
    assert.equal(lock.packages["node_modules/playwright-core"], undefined);
    for (const [file, content] of Object.entries({
      "fixture-static/hall/21/0/index.html": `<!doctype html><head>
<script src="/_next/static/chunks/pages/%5BgameType%5D/%5BsubGameType%5D-abcde.js"></script>
</head><body><div id="__next">hall fixture</div><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{}},"query":{}}</script></body>`,
      "fixture-static/hall/_next/static/chunks/pages/fish-abcde.js": "window.fish = true;",
      "fixture-static/hall/_next/static/css/abcde.css": ".fish_layer__abcde{display:block}",
      "fixture-static/hall/l01/asset.txt": "hall resource",
      "fixture-static/avator/90024.png": "avatar fixture",
      "fixture-static/client/slots/48/asset.txt": "slot resource",
      "fixture-static/client/2.0.1279/index.html": "<!doctype html><head></head><body>client fixture</body>",
      "fixture-static/client/2.0.1279/assets/main/index.smoke.js": `
aE['prototype']['onExitRoomClick']=function(){};
Object['defineProperty'](N,'roomSocket',{'get':function(){},'enumerable':true});
({'chatPanel':[function(){
Y['prototype']['init']=function(Z){};
}],'chatSelf':[]});`,
    })) {
      const outputFile = path.join(outputDir, file);
      await fs.mkdir(path.dirname(outputFile), { recursive: true });
      await fs.writeFile(outputFile, content);
    }
    const releases = path.join(outputDir, "releases");
    await buildReleaseFixtures(releases, bytecode);
    const slotSmoke = spawnSync(
      process.execPath,
      ["--import", "tsx", path.join(root, "test/fixtures/slots-release-smoke.ts"), outputDir],
      {
        cwd: outputDir,
        encoding: "utf8",
        timeout: 35000,
        env: { ...process.env, NODE_ENV: "production", GOGAME_ENV: "prod", IS_DEV: "0" },
        windowsHide: true,
      },
    );
    assert.equal(slotSmoke.status, 0, (slotSmoke.error?.message ?? "") + slotSmoke.stdout + slotSmoke.stderr);
    const result = spawnSync(
      process.execPath,
      [path.join(root, "test/fixtures/production-smoke.ts"), outputDir],
      {
        cwd: outputDir,
        encoding: "utf8",
        timeout: 45000,
        env: {
          ...process.env,
          NODE_ENV: "production",
          GOGAME_ENV: "prod",
          IS_DEV: "0",
        },
        windowsHide: true,
      },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    if (runtimeManifest.bytecodeTarget) {
      runtimeManifest.bytecodeTarget.node = "0.0.0";
      await fs.writeFile(runtimeManifestFile, JSON.stringify(runtimeManifest));
      const mismatch = spawnSync(process.execPath, ["--require", ecosystemFile, "-e", ""], {
        cwd: outputDir,
        encoding: "utf8",
        timeout: 5000,
        windowsHide: true,
      });
      assert.equal(mismatch.status, 1, mismatch.stderr || mismatch.error?.message);
      assert.match(mismatch.stderr, /Incompatible JSC bundle: built for Node 0\.0\.0/);
    }
  } finally {
    // This exact path is a disposable build created by this test.
    await fs.rm(outputDir, { recursive: true, force: true });
  }
}

test("actual JS production bundle loads without test/cache and never falls back to dev", () =>
  checkProductionBundle(false));

test("default JSC production bundle loads with plain Node and rejects an incompatible runtime", () =>
  checkProductionBundle(true));

test("builder refuses source-tree and unmarked output paths", async () => {
  await assert.rejects(
    buildProduction({ outputDir: path.join(root, "hall"), includeStatic: false }),
    /child/,
  );
  const target = path.join(root, "dist", "test-unmarked-" + process.pid);
  await fs.mkdir(target, { recursive: true });
  await fs.writeFile(path.join(target, "keep.txt"), "keep");
  try {
    await assert.rejects(buildProduction({ outputDir: target, includeStatic: false }));
    assert.equal(await fs.readFile(path.join(target, "keep.txt"), "utf8"), "keep");
  } finally {
    await fs.rm(target, { recursive: true, force: true });
  }
});
