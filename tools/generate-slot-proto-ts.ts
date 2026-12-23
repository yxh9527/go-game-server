import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 每个 proto 是独立的 PG 游戏协议包（49.. 系列共用 pg.slot 包名和消息名），
// 因此必须逐个文件调用 protoc，不能把所有 proto 合并进一次编译。
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const protoDir = path.join(repoRoot, "slots/proto");
const outDir = path.join(repoRoot, "slots/src/proto");
const binExt = process.platform === "win32" ? ".cmd" : "";
const plugin = path.join(repoRoot, "node_modules", ".bin", `protoc-gen-ts${binExt}`);
const protoc = process.env.PROTOC || "protoc";

const protoFiles = fs
  .readdirSync(protoDir)
  .filter((name) => name.endsWith(".proto"))
  .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));

fs.mkdirSync(outDir, { recursive: true });
const generated = new Set(protoFiles.map((name) => name.replace(/\.proto$/, ".ts")));
for (const name of fs.readdirSync(outDir)) {
  if (name.endsWith(".ts") && !generated.has(name)) fs.rmSync(path.join(outDir, name));
}

for (const protoFile of protoFiles) {
  const result = spawnSync(
    protoc,
    [
      `--plugin=protoc-gen-ts=${plugin}`,
      `--ts_out=${outDir}`,
      `--proto_path=${protoDir}`,
      protoFile,
    ],
    { cwd: protoDir, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  console.log(`generated slots/src/proto/${protoFile.replace(/\.proto$/, ".ts")}`);
}
console.log(`done: ${protoFiles.length} files`);
