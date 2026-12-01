import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { compileCjs } from '../../scripts/compile-cjs.js';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('CJS async factories preserve lazy dependency versions, top-level await and released graph collection', async () => {
  const directory = await fs.mkdtemp(path.join(root, '.tmp-cjs-compiler-'));
  try {
    await fs.mkdir(path.join(directory, 'shared'));
    const parent = path.join(directory, 'parent.js'), child = path.join(directory, 'child.js'), binding = path.join(directory, 'binding.js');
    const files = new Set([parent, child, binding]);
    const write = async (file, source) => fs.writeFile(file.replace(/\.js$/, '.cjs'), compileCjs(source, file, { root: directory, files }));
    await write(child, 'export const value = await Promise.resolve(1); export default function(){return value;}');
    await write(binding, 'export let current=1;export function set(value){current=value;}');
    await write(parent, 'import {current,set} from "./binding.js";export const observe=()=>({current});export const update=value=>set(value);export const shadow=current=>current;export const read=async()=>{const child=await import("./child.js");return [child.value,child.default()];};export const location=import.meta.url;');
    await fs.copyFile(path.join(root, 'scripts/cjs-runtime.cjs'), path.join(directory, 'shared/cjs-runtime.cjs'));
    await fs.writeFile(path.join(directory, 'shared/cjs-manifest.json'), JSON.stringify({
      modules: ['parent.cjs', 'child.cjs', 'binding.cjs'], resident: [], collectible: ['parent.cjs', 'child.cjs', 'binding.cjs'], groups: {},
    }));
    const result = spawnSync(process.execPath, ['--expose-gc', 'test/fixtures/cjs-hot-smoke.cjs', directory], {
      cwd: root, encoding: 'utf8', timeout: 30000, windowsHide: true,
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /PASS_CJS_HOT/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
