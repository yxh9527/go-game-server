import path from 'node:path';
import { parse } from 'acorn';
import { applySourceEdits } from '../shared/hot-source-pins.js';

function visit(node, callback) {
  if (callback(node) === false) return;
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) { for (const child of value) if (child?.type) visit(child, callback); }
    else if (value?.type) visit(value, callback);
  }
}
function boundNames(node, result = []) {
  if (!node) return result;
  if (node.type === 'Identifier') result.push(node.name);
  else if (node.type === 'RestElement') boundNames(node.argument, result);
  else if (node.type === 'AssignmentPattern') boundNames(node.left, result);
  else if (node.type === 'ArrayPattern') for (const child of node.elements) boundNames(child, result);
  else if (node.type === 'ObjectPattern') for (const child of node.properties) boundNames(child.value || child.argument, result);
  return result;
}

// Each artifact is actual CommonJS. An async factory preserves top-level await
// and gives the resident loader ownership of versions instead of require.cache.
export function compileCjs(source, file, { root, files }) {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const edits = [], imports = [], exports = [], stars = [], bindings = [], removed = new Set();
  let prefix = '__gogameCjs';
  while (source.includes(prefix)) prefix += '_';
  const modules = prefix + 'Modules', dynamic = prefix + 'Import', meta = prefix + 'Meta';
  const namespace = prefix + 'Namespace', defaultName = prefix + 'Default';
  const scope = prefix + 'Scope';
  const rewrite = value => {
    if (value === '.js') return '.cjs';
    if (value === 'src/boot.js') return 'src/boot.cjs';
    if (!value.endsWith('.js')) return value;
    const local = path.resolve(path.dirname(file), value);
    const rooted = path.resolve(root, value);
    return files.has(local) || files.has(rooted) ? value.slice(0, -3) + '.cjs' : value;
  };
  for (const statement of ast.body) {
    if (statement.type === 'ImportDeclaration') {
      removed.add(statement);
      const index = imports.push(rewrite(statement.source.value)) - 1;
      for (const item of statement.specifiers) {
        if (item.type === 'ImportNamespaceSpecifier') {
          bindings.push([item.local.name, `${modules}[${index}]`]);
          continue;
        }
        const field = item.type === 'ImportDefaultSpecifier' ? 'default' : item.imported.name ?? item.imported.value;
        const rel = field === 'rel' && /\/(?:rel|hot-import)\.js$/.test(statement.source.value);
        bindings.push([item.local.name, rel ? dynamic + '.rel' : modules + '[' + index + '][' + JSON.stringify(field) + ']']);
      }
      edits.push({ start: statement.start, end: statement.end, text: '' });
    } else if (statement.type === 'ExportNamedDeclaration') {
      if (statement.declaration) {
        const declaration = statement.declaration;
        const names = declaration.type === 'VariableDeclaration'
          ? declaration.declarations.flatMap(item => boundNames(item.id)) : [declaration.id.name];
        for (const name of names) exports.push([name, name]);
        edits.push({ start: statement.start, end: declaration.start, text: '' });
      } else {
        removed.add(statement);
        const index = statement.source ? imports.push(rewrite(statement.source.value)) - 1 : null;
        for (const item of statement.specifiers) {
          const local = item.local.name ?? item.local.value;
          exports.push([item.exported.name ?? item.exported.value, index === null ? local : `${modules}[${index}][${JSON.stringify(local)}]`]);
        }
        edits.push({ start: statement.start, end: statement.end, text: '' });
      }
    } else if (statement.type === 'ExportAllDeclaration') {
      removed.add(statement);
      const index = imports.push(rewrite(statement.source.value)) - 1;
      if (statement.exported) exports.push([statement.exported.name, `${modules}[${index}]`]);
      else stars.push(index);
      edits.push({ start: statement.start, end: statement.end, text: '' });
    } else if (statement.type === 'ExportDefaultDeclaration') {
      const declaration = statement.declaration;
      if (['ClassDeclaration', 'FunctionDeclaration'].includes(declaration.type) && declaration.id) {
        exports.push(['default', declaration.id.name]);
        edits.push({ start: statement.start, end: declaration.start, text: '' });
      } else {
        exports.push(['default', defaultName]);
        edits.push({ start: statement.start, end: declaration.start, text: `const ${defaultName}=({default:(` });
        edits.push({ start: declaration.end, end: statement.end, text: ')}).default;' });
      }
    }
  }
  visit(ast, node => {
    if (removed.has(node)) return false;
    if (node.type === 'ImportExpression') edits.push({ start: node.start, end: node.start + 6, text: dynamic });
    if (node.type === 'MemberExpression' && node.object?.type === 'MetaProperty' && node.object.meta.name === 'import') {
      if (node.computed || node.property.name !== 'url') throw new Error('Unsupported import.meta in ' + file);
      edits.push({ start: node.start, end: node.end, text: meta });
      return false;
    }
    if (node.type === 'Literal' && typeof node.value === 'string') {
      const value = rewrite(node.value);
      if (value !== node.value) edits.push({ start: node.start, end: node.end, text: JSON.stringify(value) });
    }
  });
  if (source.startsWith('#!')) edits.push({ start: 0, end: source.indexOf('\n'), text: '' });
  const descriptors = exports.map(([name, expression]) => `${JSON.stringify(name)}:{enumerable:true,get:()=>${expression}}`).join(',');
  const importGetters = bindings.map(([name, expression]) => `${JSON.stringify(name)}:{enumerable:true,get:()=>${expression}}`).join(',');
  const body = applySourceEdits(source, edits);
  const starExports = stars.map(index => `for(const key of Object.keys(${modules}[${index}]))if(key!=='default'&&!Object.hasOwn(${namespace},key))Object.defineProperty(${namespace},key,{enumerable:true,get:()=>${modules}[${index}][key]});`).join('\n');
  const outputFile = file.slice(0, -3) + '.cjs';
  let runtime = path.relative(path.dirname(outputFile), path.join(root, 'shared/cjs-runtime.cjs')).replaceAll('\\', '/');
  if (!runtime.startsWith('.')) runtime = './' + runtime;
  // PM2 may require() its entry from a container rather than setting it as the
  // Node main module. Native boot modules must start in either case, while the
  // runtime's private factory evaluation must never recursively bootstrap.
  const entryCondition = path.basename(file) === 'boot.js'
    ? 'require.main===module||require.cache[__filename]===module' : 'require.main===module';
  // A private getter scope preserves ESM live imports, including bindings read
  // after initRpc(). Native lexical scopes still handle parameter shadowing
  // and shorthand properties correctly. Only the outer factory uses `with`;
  // the original module body remains strict and exposes no mutable import API.
  return `module.exports={imports:${JSON.stringify(imports)},execute:function(${modules},${dynamic},${meta}){\nconst ${scope}=Object.create(null);Object.defineProperties(${scope},{${importGetters}});\nwith(${scope})return (async function(){"use strict";\n${body}\nconst ${namespace}=Object.create(null);Object.defineProperties(${namespace},{${descriptors}});\n${starExports}\nObject.defineProperty(${namespace},Symbol.toStringTag,{value:"Module"});return Object.freeze(${namespace});\n})();\n}};\nif(${entryCondition})require(${JSON.stringify(runtime)}).start(__filename);\n`;
}
