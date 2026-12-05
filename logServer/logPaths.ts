import { fileURLToPath } from "node:url";

export const logDirectory = fileURLToPath(new URL("../logs/", import.meta.url));
