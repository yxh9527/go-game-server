import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const result = spawnSync(
  process.execPath,
  [
    "--import",
    "tsx",
    fileURLToPath(new URL("./check-baccarat.ts", import.meta.url)),
    ...process.argv.slice(2),
  ],
  { env: { ...process.env, CARD_GAME: "dragon-tiger" }, stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
