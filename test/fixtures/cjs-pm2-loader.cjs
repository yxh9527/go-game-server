// Exercise a process-manager container that requires its configured entry.
const path = require('node:path');
const entry = path.resolve(process.argv[2]);
process.argv = [process.execPath, entry];
require(entry);
