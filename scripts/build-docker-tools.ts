import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Module, { createRequire } from "node:module";
import type { compileCode } from "bytenode";
import { compileSyncCjs } from "./compile-cjs";

const root = fileURLToPath(new URL("../", import.meta.url));

export async function buildDockerTools(
  format: "js" | "jsc",
  destination = path.join(root, "dist/docker-tools"),
): Promise<void> {
  const compileBytecode: typeof compileCode | undefined =
    format === "jsc" ? createRequire(import.meta.url)("bytenode").compileCode : undefined;
  const otherFormat = format === "jsc" ? "js" : "jsc";
  await fs.mkdir(destination, { recursive: true });
  for (const tool of ["healthcheck", "export-production", "validate-deployment"]) {
    const source = path.join(root, "docker", `${tool}.ts`);
    const javascript = compileSyncCjs(await fs.readFile(source, "utf8"), source);
    await fs.writeFile(
      path.join(destination, `${tool}.${format}`),
      compileBytecode ? compileBytecode(Module.wrap(javascript)) : javascript,
    );
    await fs.rm(path.join(destination, `${tool}.${otherFormat}`), { force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [format, ...extra] = process.argv.slice(2);
  if ((format !== "js" && format !== "jsc") || extra.length) {
    throw new Error("Usage: node --import tsx scripts/build-docker-tools.ts <js|jsc>");
  }
  await buildDockerTools(format);
}
