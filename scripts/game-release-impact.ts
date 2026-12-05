import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isReleaseManifest, type CjsManifest } from "./cjs-types";

/** Compare trusted build outputs without evaluating game code or touching the active release. */
export function releaseImpact(current: CjsManifest, candidate: CjsManifest) {
  const reasons: string[] = [];
  const a = current.bytecodeTarget,
    b = candidate.bytecodeTarget;
  if (Boolean(a) !== Boolean(b)) reasons.push("JS/JSC 构建格式不同");
  else if (
    a &&
    b &&
    (a.node !== b.node || a.v8 !== b.v8 || a.platform !== b.platform || a.arch !== b.arch)
  )
    reasons.push("JSC 的 Node/V8/平台/架构不同");
  if (current.gameRelease.residentDigest !== candidate.gameRelease.residentDigest)
    reasons.push("常驻输入有变更");

  for (const [entry, scope] of Object.entries(current.serviceReleases ?? {})) {
    const name = entry.replace(/\.jsc?$/, b ? ".jsc" : ".js");
    if (candidate.serviceReleases?.[name]?.residentDigest !== scope.residentDigest)
      reasons.push(`服务常驻输入有变更：${entry}`);
  }
  // Fingerprints are keyed by compiled path. Normalize only the build suffix so a format
  // mismatch is reported as such, not as one deletion and one addition per game.
  const entries = (manifest: CjsManifest) =>
    new Map(
      Object.entries({ ...manifest.gameRelease.fingerprints, ...Object.fromEntries(
        Object.entries(manifest.serviceReleases ?? {}).map(([file, scope]) => [file, scope.digest]),
      ) }).map(
        ([name, digest]) => [name.replace(/\.jsc?$/, ""), digest] as const,
      ),
    );
  const before = entries(current),
    after = entries(candidate);
  const added = [...after.keys()].filter((key) => !before.has(key)).sort();
  const removed = [...before.keys()].filter((key) => !after.has(key)).sort();
  const changed = [...after.keys()]
    .filter((key) => before.has(key) && before.get(key) !== after.get(key))
    .sort();
  if (added.length || removed.length) reasons.push("玩法入口集合变化");
  return { reasons, added, removed, changed };
}

async function manifestAt(directory: string) {
  const file = path.join(directory, "shared/cjs-manifest.json");
  const value: unknown = JSON.parse(await readFile(file, "utf8"));
  if (!isReleaseManifest(value)) throw new Error(`无效或不支持的玩法清单：${file}`);
  return value;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [current, candidate, ...extra] = process.argv.slice(2);
    if (!current || !candidate || extra.length)
      throw new Error("用法：npm run release:impact -- <当前产物目录> <候选产物目录>");
    const manifests = await Promise.all([manifestAt(current), manifestAt(candidate)]);
    const { reasons, added, removed, changed } = releaseImpact(...manifests);
    console.log(
      reasons.length ? `需要维护发布：${reasons.join("；")}` : "常驻输入一致，玩法入口集合不变。",
    );
    for (const [label, entries] of [
      ["变更", changed],
      ["新增", added],
      ["移除", removed],
    ] as const)
      for (const entry of entries) console.log(`${label}  ${entry}`);
    if (!changed.length && !added.length && !removed.length) console.log("没有玩法入口指纹变化。");
    console.log("仅比较构建清单；请求、比赛、spin 和牌局仍按各自的业务边界切换。");
    if (reasons.length) process.exitCode = 2;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
