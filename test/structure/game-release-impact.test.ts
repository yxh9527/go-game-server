import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { CjsManifest } from "../../scripts/cjs-types";
import { releaseImpact } from "../../scripts/game-release-impact";

const root = "game-server/src/games/";
const bcbm = root + "arcade-bcbm/index.js",
  slwh = root + "arcade-slwh/index.js";
const digest = "1".repeat(64),
  changed = "2".repeat(64);
const current: CjsManifest = {
  modules: [root + "catalog.js", bcbm, slwh],
  gameRelease: {
    version: 2,
    residentDigest: digest,
    fingerprints: { [bcbm]: digest, [slwh]: digest },
  },
};

test("impact separates a changed wheel from unchanged games and rejects added/removed entries", () => {
  assert.deepEqual(releaseImpact(current, current), {
    reasons: [],
    added: [],
    removed: [],
    changed: [],
  });
  const next: CjsManifest = {
    ...current,
    gameRelease: { ...current.gameRelease, fingerprints: { [bcbm]: changed, [slwh]: digest } },
  };
  assert.deepEqual(releaseImpact(current, next), {
    reasons: [],
    added: [],
    removed: [],
    changed: [bcbm.slice(0, -3)],
  });
  const renamed = root + "other/index.js";
  const result = releaseImpact(current, {
    ...next,
    modules: [root + "catalog.js", renamed, slwh],
    gameRelease: { ...next.gameRelease, fingerprints: { [renamed]: digest, [slwh]: digest } },
  });
  assert.deepEqual(result, {
    reasons: ["玩法入口集合变化"],
    added: [renamed.slice(0, -3)],
    removed: [bcbm.slice(0, -3)],
    changed: [],
  });
});

test("impact CLI distinguishes unchanged, resident changes, and unsupported manifests", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "gogame-impact-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const base = path.join(directory, "base"),
    next = path.join(directory, "next");
  for (const folder of [base, next]) {
    await mkdir(path.join(folder, "shared"), { recursive: true });
    await writeFile(path.join(folder, "shared/cjs-manifest.json"), JSON.stringify(current));
  }
  const run = () =>
    spawnSync(process.execPath, ["--import", "tsx", "scripts/game-release-impact.ts", base, next], {
      encoding: "utf8",
    });
  const same = run();
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /没有玩法入口指纹变化/);
  const file = path.join(next, "shared/cjs-manifest.json");
  await writeFile(
    file,
    JSON.stringify({
      ...current,
      gameRelease: { ...current.gameRelease, residentDigest: changed },
    }),
  );
  const maintenance = run();
  assert.equal(maintenance.status, 2, maintenance.stderr);
  assert.match(maintenance.stdout, /常驻输入有变更/);
  await writeFile(
    file,
    JSON.stringify({ ...current, gameRelease: { version: 1, residentDigest: digest } }),
  );
  const invalid = run();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /不支持的玩法清单/);
});

test("a JS/JSC switch is a maintenance change, not removal of every game", () => {
  const compiled: CjsManifest = {
    modules: current.modules.map((file) => file + "c"),
    bytecodeTarget: { node: "24", v8: "14", arch: "arm64", platform: "darwin" },
    gameRelease: {
      ...current.gameRelease,
      fingerprints: { [bcbm + "c"]: digest, [slwh + "c"]: digest },
    },
  };
  const format = releaseImpact(current, compiled);
  assert.deepEqual(format, {
    reasons: ["JS/JSC 构建格式不同"],
    added: [],
    removed: [],
    changed: [],
  });
  const abi = releaseImpact(compiled, {
    ...compiled,
    bytecodeTarget: { ...compiled.bytecodeTarget!, arch: "x64" },
  });
  assert.deepEqual(abi.reasons, ["JSC 的 Node/V8/平台/架构不同"]);
});
