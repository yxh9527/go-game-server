'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { createHash } = require('node:crypto');
const { compileFunction } = require('node:vm');
const { createRequire } = require('node:module');
const manifest = require('./cjs-manifest.json');
const root = path.resolve(__dirname, '..');
const selected = new Set(manifest.collectible.map(file => path.resolve(root, file).toLowerCase()));
const resident = new Set(manifest.resident.map(file => path.resolve(root, file).toLowerCase()));
const files = manifest.modules.map(file => path.resolve(root, file));
const known = new Set(files.map(file => file.toLowerCase()));
const latest = new Map(), weak = new Map(), residents = new Map(), pending = new Map();
let compiled = 0, failures = 0, currentGraph;

function key(file) { return path.resolve(file).toLowerCase(); }
function snapshot() {
  const graph = new Map();
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    const hash = createHash('sha256').update(source).digest('hex');
    const previous = currentGraph?.get(key(file));
    graph.set(key(file), previous?.hash === hash ? { ...previous } : { file, source, hash });
  }
  for (const record of graph.values()) {
    const dependencies = new Set();
    for (const match of record.source.matchAll(/['"](\.{1,2}\/[^'"\r\n]+\.cjs)['"]/g)) {
      const file = path.resolve(path.dirname(record.file), match[1]);
      if (known.has(key(file)) && !resident.has(key(file))) dependencies.add(key(file));
    }
    record.dependencies = [...dependencies];
    delete record.version;
  }
  function version(record) {
    if (record.version) return record.version;
    const visited = new Set(), queue = [key(record.file)];
    while (queue.length) {
      const file = queue.pop();
      if (visited.has(file)) continue;
      visited.add(file);
      for (const dependency of graph.get(file).dependencies) queue.push(dependency);
    }
    const hash = createHash('sha256');
    for (const file of [...visited].sort()) hash.update(file).update(graph.get(file).hash);
    return record.version = hash.digest('hex').slice(0, 24);
  }
  for (const record of graph.values()) version(record);
  currentGraph = graph;
  return graph;
}

function locationOf(specifier, parent) {
  if (specifier.startsWith('file:')) return fileURLToPath(specifier);
  if (specifier.startsWith('.')) return fileURLToPath(new URL(specifier, parent));
  if (path.isAbsolute(specifier)) return specifier;
  return null;
}
function stats() {
  let active = 0;
  for (const file of latest.keys()) if (selected.has(file)) active++;
  return { activeEntries: active, weakVersions: weak.size, pendingEntries: pending.size,
    dependencyWaits: 0, compiledEntries: compiled, compileFailures: failures };
}

async function load(file, graph, ancestors = new Set()) {
  const id = key(file), record = graph.get(id);
  if (!record) throw new Error('CJS module is not in production manifest: ' + file);
  if (resident.has(id) && residents.has(id)) return residents.get(id);
  const version = id + '?' + record.version;
  const active = latest.get(id);
  if (active?.version === version) return active.module;
  const retained = weak.get(version)?.deref();
  if (retained) return retained;
  if (ancestors.has(id)) throw new Error('Cyclic async CJS factory: ' + file);
  if (pending.has(version)) return pending.get(version);
  const task = evaluate(record, graph, new Set([...ancestors, id]));
  pending.set(version, task);
  if (resident.has(id)) residents.set(id, task);
  try { return await task; }
  catch (error) { if (selected.has(id)) failures++; residents.delete(id); throw error; }
  finally { pending.delete(version); }
}

// Separate activation prevents a new version's exported functions from retaining
// the old version through a cache-lookup variable. Graph ownership stays local.
async function evaluate(record, graph, ancestors) {
  const module = { exports: {} }, nodeRequire = createRequire(record.file);
  const wrapper = compileFunction(record.source, ['module', 'exports', 'require', '__filename', '__dirname'], {
    filename: record.file, contextExtensions: [Object.freeze(Object.create(null))],
  });
  wrapper(module, module.exports, nodeRequire, record.file, path.dirname(record.file));
  const definition = module.exports;
  const meta = pathToFileURL(record.file);
  if (!resident.has(key(record.file))) meta.searchParams.set('v', 'cjs-' + record.version);
  const owned = new Map();
  function localImport(specifier, options) {
    const file = locationOf(specifier, meta);
    if (!file || !known.has(key(file))) {
      if (file && (specifier.startsWith('.') || specifier.startsWith('file:'))) return import(pathToFileURL(file).href, options);
      // Resolve installed dependencies relative to the deployed package.
      if (specifier.startsWith('node:')) return import(specifier, options);
      return import(pathToFileURL(nodeRequire.resolve(specifier)).href, options);
    }
    const id = key(file);
    if (!owned.has(id)) owned.set(id, load(file, graph, ancestors));
    return owned.get(id);
  }
  localImport.rel = (_parent, specifier, _version) => localImport(specifier);
  const dependencies = [];
  for (const specifier of definition.imports) dependencies.push(await localImport(specifier));
  const namespace = await definition.execute(dependencies, localImport, meta.href);
  const id = key(record.file), version = id + '?' + record.version;
  latest.set(id, { version, module: namespace });
  weak.set(version, new WeakRef(namespace));
  while (weak.size > 512) weak.delete(weak.keys().next().value);
  if (selected.has(id)) compiled++;
  return namespace;
}

function importHotModule(location) {
  const file = location.startsWith('file:') ? fileURLToPath(location) : path.resolve(location);
  return load(file, snapshot());
}
function compatibility(name) {
  if (name === 'hot-import') return {
    importHotModule, collectibleHotStats: stats,
    hotImportStats: () => ({ sourceFiles: files.length, ...stats() }),
    rel: (meta, specifier) => importHotModule(new URL(specifier, meta).href),
  };
  if (name === 'hot-loader') return {
    residentModuleFiles: Object.freeze(manifest.resident.map(file => path.resolve(root, file).toLowerCase())),
    installHotResolver: () => ({ stats, invalidate() {} }),
  };
  if (name === 'hot-source-pins') return { installHotSourcePins: () => ({ modules: 0, pinnedCalls: 0, dynamicCalls: 0 }) };
  if (name === 'hot-entry-factory') {
    const values = {};
    for (const [name, paths] of Object.entries(manifest.groups)) values[name] = Object.freeze(paths.map(file => path.join(root, file)));
    values.createCollectibleEntryLoader = () => ({ load: importHotModule, handles: location => selected.has(key(fileURLToPath(location))), stats });
    return values;
  }
  throw new Error('Unknown CJS compatibility module: ' + name);
}

async function start(file) {
  process.env.NODE_ENV = 'production';
  process.env.GOGAME_ENV = 'prod';
  process.env.IS_DEV = '0';
  try { await load(file, snapshot()); }
  catch (error) { console.error(error); process.exitCode = 1; }
}
module.exports = { start, importHotModule, compatibility, stats };
