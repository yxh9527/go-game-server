// Run in a separate process. Workers impose a hard wall-clock ceiling so
// adversarial evaluator inputs cannot freeze the audit or resident services.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { performance } from "node:perf_hooks";
import fs from "node:fs";
import { arrange } from "../../game-server/src/games/sss/hand";
import { evaluate } from "../../game-server/src/games/niuniu/hand";
import { roomRules } from "../../game-server/src/games/niuniu/config";

if (!isMainThread) {
  let result;
  if (workerData === "sss-eight-jokers") {
    const start = performance.now();
    const options = arrange([52, 53, 52, 53, 52, 53, 52, 53, 0, 2, 3, 4, 5]);
    result = { milliseconds: performance.now() - start, options: options.length };
  } else if (workerData === "niuniu-five-wildcards") {
    const rules = roomRules({ play_mode: 7 });
    const start = performance.now();
    const rank = evaluate([52, 53, 54, 0, 13], rules, 0);
    result = { milliseconds: performance.now() - start, type: rank.niuType };
  }
  parentPort.postMessage(result);
} else {
  const results = [];
  for (const name of ["sss-eight-jokers", "niuniu-five-wildcards"]) {
    const result = await new Promise<any>((resolve: (value?: any) => void) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: name });
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        void worker.terminate();
        resolve({ name, ...value });
      };
      const timer = setTimeout(() => finish({ deadlineExceeded: true, limitMs: 10000 }), 10000);
      worker.on("message", (value) => finish(value));
      worker.on("error", (error) => finish({ error: error.message }));
    });
    results.push(result);
    console.log(JSON.stringify(result));
  }
  fs.mkdirSync("cache", { recursive: true });
  fs.writeFileSync("cache/game-audit-profile.json", JSON.stringify(results, null, 2));
}
