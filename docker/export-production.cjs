'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

async function exportProduction(source = '/Server', destination = '/export') {
  const marker = JSON.parse(await fs.readFile(path.join(source, 'build-manifest.json'), 'utf8'));
  if (marker.generator !== 'gogame-build-prod' || marker.serverFormat !== 'commonjs-async-factory') {
    throw new Error('Source is not a compiled gogame production package');
  }
  // Never replace an existing deployment/configuration from a startup helper.
  // The bind mount must already exist; do not create arbitrary target paths.
  if ((await fs.readdir(destination)).length) throw new Error('Export directory must be empty; existing deployment was not changed');
  const required = ['hall', 'match', 'client-web', 'game-server', 'shared', 'static', 'ecosystem.config.cjs'];
  for (const file of required) await fs.access(path.join(source, file));
  for (const file of await fs.readdir(source)) {
    if (file === 'node_modules') continue;
    await fs.cp(path.join(source, file), path.join(destination, file), { recursive: true, force: false, errorOnExist: true });
  }
  console.log('Production package exported. node_modules remains in the image.');
}
module.exports = { exportProduction };
if (require.main === module) exportProduction().catch(error => { console.error(error.message); process.exitCode = 1; });
