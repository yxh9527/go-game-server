"use strict";
import type { DeploymentService, DeploymentHealthBody } from "./deployment-types.cts";
const http: typeof import("node:http") = require("node:http");
const service = process.argv[2];
const endpoints: Record<DeploymentService, readonly [number, string]> = {
  hall: [11042, "/health"],
  match: [11040, "/health"],
  "game-server": [11041, "/"],
  "client-web": [4000, "/"],
};
if (!Object.hasOwn(endpoints, service!)) process.exit(1);
const [port, path] = endpoints[service as DeploymentService];
const request = http.get({ hostname: "127.0.0.1", port, path }, (response) => {
  let body = "";
  response.setEncoding("utf8");
  response.on("data", (chunk: string) => {
    body += chunk;
  });
  response.on("end", () => {
    try {
      if (response.statusCode !== 200) throw new Error("HTTP status");
      if (service === "client-web") {
        if (!/<html[\s>]/i.test(body) || !body.includes("window.__GOGAME_ENDPOINTS__"))
          throw new Error("client not ready");
      } else {
        const result = JSON.parse(body) as DeploymentHealthBody;
        if (
          result.code !== 0 ||
          result.data?.service !== service ||
          result.data!.env !== "prod" ||
          !result.data!.hotVersion
        ) {
          throw new Error("business handler not ready");
        }
      }
      process.exit(0);
    } catch {
      process.exit(1);
    }
  });
});
request.setTimeout(4000, () => request.destroy());
request.on("error", () => process.exit(1));
