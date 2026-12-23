import { createServer } from "node:https";
import { readFileSync } from "node:fs";
import { createHttpHandlers } from "../../slots/src/http/handler";
import { openSlots } from "../../slots/src/rpc/index";

const log = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  log() {},
} as never;
const app = await createHttpHandlers({
  log,
  dev: true,
  services: await openSlots({ env: "dev" }, true, log),
});
const server = createServer(
  { key: readFileSync("/tmp/slots-test.key"), cert: readFileSync("/tmp/slots-test.crt") },
  app,
);
server.listen(9752, "127.0.0.1", () => console.log("slots https ready"));
