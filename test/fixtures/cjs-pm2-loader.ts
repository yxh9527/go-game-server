// Exercise a process-manager container that requires its configured entry.
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const entry = path.resolve(process.argv[2]);
process.argv = [process.execPath, entry];
require(entry);
