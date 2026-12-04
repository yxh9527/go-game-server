import path from "node:path";
import { parse } from "acorn";
import { stripTypeScriptTypes } from "node:module";
import { applySourceEdits } from "../shared/hot-source-pins.ts";
import type {
  AnyNode,
  Property,
  RestElement,
  Identifier,
  Literal,
  FunctionDeclaration,
  ClassDeclaration,
} from "acorn";
import type { HotSourceEdit } from "../shared/hot-loader-types.ts";
import type { CjsCompileOptions } from "./cjs-types.cts";

function visit(node: AnyNode, callback: (node: AnyNode) => void | boolean): void {
  if (callback(node) === false) return;
  for (const value of Object.values(node) as unknown[]) {
    if (Array.isArray(value)) {
      for (const child of value as readonly unknown[])
        if ((child as AnyNode | null)?.type) visit(child as AnyNode, callback);
    } else if ((value as AnyNode | null)?.type) visit(value as AnyNode, callback);
  }
}
function boundNames(node: AnyNode | null | undefined, result: string[] = []): string[] {
  if (!node) return result;
  if (node.type === "Identifier") result.push(node.name);
  else if (node.type === "RestElement") boundNames(node.argument, result);
  else if (node.type === "AssignmentPattern") boundNames(node.left, result);
  else if (node.type === "ArrayPattern")
    for (const child of node.elements) boundNames(child, result);
  else if (node.type === "ObjectPattern")
    for (const child of node.properties)
      boundNames((child as Property).value || (child as RestElement).argument, result);
  return result;
}

// Each artifact is actual CommonJS. An async factory preserves top-level await
// and gives the resident loader ownership of versions instead of require.cache.
export function compileCjs(
  source: string,
  file: string,
  { root, files }: CjsCompileOptions,
): string {
  if (/\.[cm]?ts$/.test(file)) source = stripTypeScriptTypes(source, { mode: "strip" });
  const ast = parse(source, { ecmaVersion: "latest", sourceType: "module" });
  const edits: HotSourceEdit[] = [],
    imports: string[] = [],
    exports: [string, string][] = [],
    stars: number[] = [],
    bindings: [string, string][] = [],
    removed = new Set<AnyNode>();
  let prefix = "__gogameCjs";
  while (source.includes(prefix)) prefix += "_";
  const modules = prefix + "Modules",
    dynamic = prefix + "Import",
    meta = prefix + "Meta";
  const namespace = prefix + "Namespace",
    defaultName = prefix + "Default";
  const scope = prefix + "Scope";
  const rewrite = (value: string): string => {
    if (value === ".ts" || value === ".js") return ".cjs";
    if (value === "src/boot.ts") return "src/boot.cjs";
    if (!/\.[jt]s$/.test(value)) return value;
    const local = path.resolve(path.dirname(file), value);
    const rooted = path.resolve(root, value);
    return files.has(local) || files.has(rooted) ? value.slice(0, -3) + ".cjs" : value;
  };
  for (const statement of ast.body) {
    if (statement.type === "ImportDeclaration") {
      removed.add(statement);
      const index = imports.push(rewrite(statement.source.value as string)) - 1;
      for (const item of statement.specifiers) {
        if (item.type === "ImportNamespaceSpecifier") {
          bindings.push([item.local.name, `${modules}[${index}]`]);
          continue;
        }
        const field =
          item.type === "ImportDefaultSpecifier"
            ? "default"
            : ((item.imported as Identifier).name ?? (item.imported as Literal).value);
        const rel =
          field === "rel" && /\/(?:rel|hot-import)\.[jt]s$/.test(statement.source.value as string);
        bindings.push([
          item.local.name,
          rel ? dynamic + ".rel" : modules + "[" + index + "][" + JSON.stringify(field) + "]",
        ]);
      }
      edits.push({ start: statement.start, end: statement.end, text: "" });
    } else if (statement.type === "ExportNamedDeclaration") {
      if (statement.declaration) {
        const declaration = statement.declaration;
        const names =
          declaration.type === "VariableDeclaration"
            ? declaration.declarations.flatMap((item) => boundNames(item.id))
            : [declaration.id.name];
        for (const name of names) exports.push([name, name]);
        edits.push({ start: statement.start, end: declaration.start, text: "" });
      } else {
        removed.add(statement);
        const index = statement.source
          ? imports.push(rewrite(statement.source.value as string)) - 1
          : null;
        for (const item of statement.specifiers) {
          const local = ((item.local as Identifier).name ??
            (item.local as Literal).value) as string;
          exports.push([
            ((item.exported as Identifier).name ?? (item.exported as Literal).value) as string,
            index === null ? local : `${modules}[${index}][${JSON.stringify(local)}]`,
          ]);
        }
        edits.push({ start: statement.start, end: statement.end, text: "" });
      }
    } else if (statement.type === "ExportAllDeclaration") {
      removed.add(statement);
      const index = imports.push(rewrite(statement.source.value as string)) - 1;
      if (statement.exported)
        exports.push([(statement.exported as Identifier).name, `${modules}[${index}]`]);
      else stars.push(index);
      edits.push({ start: statement.start, end: statement.end, text: "" });
    } else if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration;
      if (
        ["ClassDeclaration", "FunctionDeclaration"].includes(declaration.type) &&
        (declaration as ClassDeclaration | FunctionDeclaration).id
      ) {
        exports.push(["default", (declaration as ClassDeclaration | FunctionDeclaration).id!.name]);
        edits.push({ start: statement.start, end: declaration.start, text: "" });
      } else {
        exports.push(["default", defaultName]);
        edits.push({
          start: statement.start,
          end: declaration.start,
          text: `const ${defaultName}=({default:(`,
        });
        edits.push({ start: declaration.end, end: statement.end, text: ")}).default;" });
      }
    }
  }
  visit(ast, (node) => {
    if (removed.has(node)) return false;
    if (node.type === "ImportExpression")
      edits.push({ start: node.start, end: node.start + 6, text: dynamic });
    if (
      node.type === "MemberExpression" &&
      node.object?.type === "MetaProperty" &&
      node.object.meta.name === "import"
    ) {
      if (node.computed || (node.property as Identifier).name !== "url")
        throw new Error("Unsupported import.meta in " + file);
      edits.push({ start: node.start, end: node.end, text: meta });
      return false;
    }
    if (node.type === "Literal" && typeof node.value === "string") {
      const value = rewrite(node.value);
      if (value !== node.value)
        edits.push({ start: node.start, end: node.end, text: JSON.stringify(value) });
    }
  });
  if (source.startsWith("#!")) edits.push({ start: 0, end: source.indexOf("\n"), text: "" });
  const descriptors = exports
    .map(([name, expression]) => `${JSON.stringify(name)}:{enumerable:true,get:()=>${expression}}`)
    .join(",");
  const importGetters = bindings
    .map(([name, expression]) => `${JSON.stringify(name)}:{enumerable:true,get:()=>${expression}}`)
    .join(",");
  const body = applySourceEdits(source, edits);
  const starExports = stars
    .map(
      (index) =>
        `for(const key of Object.keys(${modules}[${index}]))if(key!=='default'&&!Object.hasOwn(${namespace},key))Object.defineProperty(${namespace},key,{enumerable:true,get:()=>${modules}[${index}][key]});`,
    )
    .join("\n");
  const outputFile = file.slice(0, -3) + ".cjs";
  let runtime = path
    .relative(path.dirname(outputFile), path.join(root, "shared/cjs-runtime.cjs"))
    .replaceAll("\\", "/");
  if (!runtime.startsWith(".")) runtime = "./" + runtime;
  // PM2 may require() its entry from a container rather than setting it as the
  // Node main module. Native boot modules must start in either case, while the
  // runtime's private factory evaluation must never recursively bootstrap.
  const entryCondition =
    path.basename(file) === "boot.ts"
      ? "require.main===module||require.cache[__filename]===module"
      : "require.main===module";
  // A private getter scope preserves ESM live imports, including bindings read
  // after initRpc(). Native lexical scopes still handle parameter shadowing
  // and shorthand properties correctly. Only the outer factory uses `with`;
  // the original module body remains strict and exposes no mutable import API.
  return `module.exports={imports:${JSON.stringify(imports)},execute:function(${modules},${dynamic},${meta}){\nconst ${scope}=Object.create(null);Object.defineProperties(${scope},{${importGetters}});\nwith(${scope})return (async function(){"use strict";\n${body}\nconst ${namespace}=Object.create(null);Object.defineProperties(${namespace},{${descriptors}});\n${starExports}\nObject.defineProperty(${namespace},Symbol.toStringTag,{value:"Module"});return Object.freeze(${namespace});\n})();\n}};\nif(${entryCondition})require(${JSON.stringify(runtime)}).start(__filename);\n`;
}
