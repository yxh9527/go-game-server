import http from "node:http";
import type { DeploymentService, DeploymentHealthBody } from "./deployment-types";
checkService(process.argv[2]);

function checkService(service: string | undefined): void {
  // A regular HTTP/TCP listener on this port is not a ready collector.
  if (service === "logServer") {
    const socket = new WebSocket(`ws://127.0.0.1:${process.env.LOG_SERVER_PORT ?? 9703}`);
    setTimeout(() => process.exit(1), 4000);
    socket.addEventListener("error", () => process.exit(1));
    socket.addEventListener("open", () => {
      socket.close();
      process.exit(0);
    });
    return;
  }
  const endpoints: Record<Exclude<DeploymentService, "logServer">, readonly [number, string]> = {
    hall: [11042, "/health"],
    match: [11040, "/health"],
    "game-server": [11041, "/"],
    "client-web": [4000, "/"],
  };
  if (!Object.hasOwn(endpoints, service!)) process.exit(1);
  const [port, path] = endpoints[service as keyof typeof endpoints];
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
          if (result.code !== 0 || result.data?.service !== service || result.data?.env !== "prod") {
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
}
