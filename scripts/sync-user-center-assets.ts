import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AssetSyncOptions, AssetSyncError, UserCenterSyncReport } from "./asset-sync-types";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const defaultRoot = path.join(repository, "static/hall");

// Discover exact image references in the shipped client, including CSS backgrounds.
export async function userCenterAssets(root = defaultRoot): Promise<string[]> {
  const chunks = path.join(root, "_next/static/chunks");
  const pageFiles = await fs.readdir(path.join(chunks, "pages"));
  const page = pageFiles.find((name) => /^user-center-[a-f0-9]+\.js$/.test(name));
  const app = pageFiles.find((name) => /^_app-[a-f0-9]+\.js$/.test(name));
  if (!page || !app) throw new Error("Missing native user-center or app page");
  const entry = await fs.readFile(path.join(chunks, "pages", page), "utf8");
  const dependencies = /\.O\(0,\[([\d,]+)\],/.exec(entry);
  if (!dependencies) throw new Error("Native user-center chunk dependencies changed");
  const ids = new Set(dependencies[1].split(","));
  const files = (await fs.readdir(chunks))
    .filter((name) => ids.has(/^(\d+)[.-][a-f0-9]+\.js$/.exec(name)?.[1] ?? ""))
    .map((name) => path.join(chunks, name));
  const css = path.join(root, "_next/static/css");
  const assets = new Set<string>();
  // Values used by the native fund renderer's sourceType mapping and boolean ticket state.
  for (let i = 0; i <= 9; i++) assets.add("/l01/img/fund-details/point_" + i + ".png");
  for (let i = 0; i <= 1; i++) assets.add("/l01/img/fund-details/ticket_" + i + ".png");
  function collect(text: string, shared: boolean): void {
    for (const match of text.matchAll(
      /(?:["']|url\(["']?)(\/l01\/[^\s"'()]+\.(?:png|webp|svg|jpg|gif))(?:["']|\))/g,
    )) {
      if (!shared || /record|user-center|majiang|fund-detail/.test(match[1]))
        assets.add(match[1]);
    }
  }
  collect(entry, false);
  for (const file of files) collect(await fs.readFile(file, "utf8"), false);
  collect(await fs.readFile(path.join(chunks, "pages", app), "utf8"), true);
  for (const name of await fs.readdir(css)) {
    if (name.endsWith(".css")) collect(await fs.readFile(path.join(css, name), "utf8"), true);
  }
  return [...assets].sort();
}

function validate(bytes: Buffer, name: string): void {
  const ext = path.extname(name);
  const valid =
    ext === ".png"
      ? bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
      : ext === ".webp"
        ? bytes.subarray(0, 4).toString() === "RIFF" &&
          bytes.subarray(8, 12).toString() === "WEBP" &&
          bytes.readUInt32LE(4) + 8 === bytes.length
        : ext === ".svg"
          ? /^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(bytes.toString("utf8"))
          : ext === ".jpg"
            ? bytes.subarray(0, 3).toString("hex") === "ffd8ff"
            : ext === ".gif" && /^GIF8[79]a/.test(bytes.toString("ascii", 0, 6));
  if (bytes.length < 20 || !valid) throw new Error("Invalid image: " + name);
}

export async function syncUserCenterAssets(
  { source, audit = false }: AssetSyncOptions = {},
  root = defaultRoot,
): Promise<UserCenterSyncReport> {
  const base = source ? new URL(source) : null;
  if (
    !audit &&
    (!base ||
      !["https:", "http:"].includes(base.protocol) ||
      base.pathname !== "/" ||
      base.search ||
      base.hash ||
      base.username ||
      base.password)
  ) {
    throw new Error("Specify --source with the public hall origin only");
  }
  const assets = await userCenterAssets(root),
    queue = [...assets];
  const report: UserCenterSyncReport = {
    expected: assets.length,
    existing: 0,
    downloaded: [],
    missing: [],
    errors: [],
  };
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (queue.length) {
        const name = queue.shift()!,
          destination = path.join(root, name.slice(1));
        try {
          try {
            validate(await fs.readFile(destination), name);
            report.existing++;
            continue;
          } catch (error: unknown) {
            if ((error as AssetSyncError).code !== "ENOENT") throw error;
          }
          if (audit) {
            report.missing.push(name);
            continue;
          }
          const response = await fetch(new URL(name, base!), {
            signal: AbortSignal.timeout(20000),
          });
          if (!response.ok) throw new Error("HTTP " + response.status);
          const bytes = Buffer.from(await response.arrayBuffer());
          validate(bytes, name);
          await fs.mkdir(path.dirname(destination), { recursive: true });
          try {
            await fs.writeFile(destination, bytes, { flag: "wx" });
            report.downloaded.push(name);
          } catch (error: unknown) {
            if ((error as AssetSyncError).code !== "EEXIST") throw error;
            validate(await fs.readFile(destination), name);
            report.existing++;
          }
        } catch (error: unknown) {
          report.errors.push({ path: name, error: (error as AssetSyncError).message });
        }
      }
    }),
  );
  report.downloaded.sort();
  report.missing.sort();
  report.errors.sort((a, b) => a.path.localeCompare(b.path));
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options: AssetSyncOptions = {},
    args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--audit") options.audit = true;
    else if (args[i] === "--source" && args[i + 1] && !args[i + 1].startsWith("--"))
      options.source = args[++i];
    else throw new Error("Unknown or incomplete argument: " + args[i]);
  }
  const report = await syncUserCenterAssets(options);
  console.log(JSON.stringify(report, null, 2));
  if (report.missing.length || report.errors.length) process.exitCode = 1;
}
