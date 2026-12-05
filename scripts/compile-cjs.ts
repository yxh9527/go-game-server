import path from "node:path";
import { parse } from "acorn";
import { stripTypeScriptTypes } from "node:module";
import ts from "typescript";
import type {
  AnyNode,
  Property,
  RestElement,
  Identifier,
  Literal,
  FunctionDeclaration,
  ClassDeclaration,
} from "acorn";
import type { CjsCompileOptions } from "./cjs-types";

interface SourceEdit {
  start: number;
  end: number;
  text: string;
}

function applySourceEdits(source: string, edits: SourceEdit[]): string {
  const parts: string[] = [];
  let offset = 0;
  for (const { start, end, text } of edits.sort((a, b) => a.start - b.start || a.end - b.end)) {
    parts.push(source.slice(offset, start), text);
    offset = end;
  }
  parts.push(source.slice(offset));
  return parts.join("");
}

function visit(node: AnyNode, callback: (node: AnyNode) => void | boolean): void {
  if (callback(node) === false) return;
  for (const value of Object.values(node) as unknown[]) {
    if (Array.isArray(value)) {
      for (const child of value as readonly unknown[])
        if ((child as AnyNode | null)?.type) visit(child as AnyNode, callback);
    } else if ((value as AnyNode | null)?.type) visit(value as AnyNode, callback);
  }
}

// PM2 configuration and deployment helpers expose synchronous CommonJS exports.
export function compileSyncCjs(source: string, fileName: string): string {
  const js = stripTypeScriptTypes(source, { mode: "strip" });
  const replacements: Record<string, string> = {
    dirname: "__dirname",
    url: 'require("node:url").pathToFileURL(__filename).href',
    main: "(require.main === module || process.mainModule === module)",
  };
  const edits: SourceEdit[] = [];
  visit(parse(js, { ecmaVersion: "latest", sourceType: "module" }), (node) => {
    if (
      node.type !== "MemberExpression" ||
      node.object.type !== "MetaProperty" ||
      node.object.meta.name !== "import"
    ) {
      return;
    }
    const name = !node.computed && node.property.type === "Identifier" ? node.property.name : "";
    if (!Object.hasOwn(replacements, name)) throw new Error("Unsupported import.meta in " + fileName);
    edits.push({ start: node.start, end: node.end, text: replacements[name]! });
    return false;
  });
  return ts.transpileModule(applySourceEdits(js, edits), {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2023,
      esModuleInterop: true,
    },
  }).outputText;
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

// CommonJS stores the module definition; its asynchronous body supports top-level await.
export function compileCjs(
  source: string,
  file: string,
  { root, files, bytecode }: CjsCompileOptions,
): string {
  if (/\.[cm]?ts$/.test(file)) source = stripTypeScriptTypes(source, { mode: "strip" });
  const ast = parse(source, { ecmaVersion: "latest", sourceType: "module" });
  const edits: SourceEdit[] = [],
    imports: string[] = [],
    exports: [string, string][] = [],
    stars: number[] = [],
    bindings: [string, string][] = [],
    removed = new Set<AnyNode>();
  let browserSerializers: Set<string> | undefined;
  const extension = bytecode ? ".jsc" : ".js";
  const browserSource = bytecode ? path.join(root, "shared/browser-function-source" + extension) : null;
  let prefix = "__gogameCjs";
  while (source.includes(prefix)) prefix += "_";
  const modules = prefix + "Modules",
    dynamic = prefix + "Import",
    meta = prefix + "Meta";
  const namespace = prefix + "Namespace",
    defaultName = prefix + "Default";
  const scope = prefix + "Scope";
  const releaseGlobals = prefix + "ReleaseGlobals";
  const gameModule = path
    .relative(root, file)
    .split(path.sep)
    .join("/")
    .startsWith("game-server/src/games/");
  let usesImportEx = false;
  const rewrite = (value: string): string => {
    if (!/^\.{1,2}\//.test(value)) return value;
    const resolved = path.resolve(path.dirname(file), value);
    if (files.has(resolved + ".ts")) return value + extension;
    if (files.has(path.join(resolved, "index.ts")))
      return value.replace(/\/$/, "") + "/index" + extension;
    return value;
  };
  for (const statement of ast.body) {
    if (statement.type === "ImportDeclaration") {
      removed.add(statement);
      const specifier = rewrite(statement.source.value as string);
      const index = imports.push(specifier) - 1;
      for (const item of statement.specifiers) {
        if (
          browserSource &&
          item.type === "ImportSpecifier" &&
          ((item.imported as Identifier).name ?? (item.imported as Literal).value) === "browserFunctionSource" &&
          path.resolve(path.dirname(file), specifier) === browserSource
        ) (browserSerializers ??= new Set()).add(item.local.name);
        if (item.type === "ImportNamespaceSpecifier") {
          bindings.push([item.local.name, `${modules}[${index}]`]);
          continue;
        }
        const field =
          item.type === "ImportDefaultSpecifier"
            ? "default"
            : ((item.imported as Identifier).name ?? (item.imported as Literal).value);
        bindings.push([item.local.name, `${modules}[${index}][${JSON.stringify(field)}]`]);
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
    // V8 cached bytecode does not retain Function#toString source. Embed the stripped browser
    // function at its serialization site instead of shipping the entire server module as JS.
    if (
      node.type === "CallExpression" &&
      node.callee.type === "Identifier" &&
      browserSerializers?.has(node.callee.name)
    ) {
      const [argument] = node.arguments;
      let browserText: string | undefined;
      if (node.arguments.length === 1 && argument.type === "Identifier") {
        for (const statement of ast.body) {
          const declaration =
            statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
              ? statement.declaration
              : statement;
          if (declaration?.type === "FunctionDeclaration" && declaration.id?.name === argument.name) {
            browserText = source.slice(declaration.start, declaration.end);
            break;
          }
        }
      }
      if (browserText === undefined) throw new Error("Expected a local browser function declaration in " + file);
      edits.push({
        start: node.start,
        end: node.end,
        text: JSON.stringify(browserText),
      });
      return false;
    }
    if (node.type === "ImportExpression") {
      edits.push({ start: node.start, end: node.start + 6, text: dynamic });
      const specifier = node.source;
      if (specifier.type === "Literal" && typeof specifier.value === "string") {
        const value = rewrite(specifier.value);
        if (value !== specifier.value)
          edits.push({ start: specifier.start, end: specifier.end, text: JSON.stringify(value) });
      }
    }
    if (gameModule && node.type === "CallExpression" && node.callee.type === "MemberExpression") {
      const { object, property, computed } = node.callee;
      if (
        object.type === "Identifier" &&
        (object.name === "globalThis" || object.name === "global") &&
        (computed
          ? property.type === "Literal" && property.value === "importEx"
          : property.type === "Identifier" && property.name === "importEx")
      ) {
        usesImportEx = true;
        const { start, end, name } = object;
        edits.push({ start, end, text: `(${releaseGlobals} ? ${releaseGlobals}(${name}) : ${name})` });
      }
    }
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
  let runtime = path
    .relative(path.dirname(file), path.join(root, "shared/cjs-runtime" + extension))
    .replaceAll("\\", "/");
  if (!runtime.startsWith(".")) runtime = "./" + runtime;
  // PM2 and its cluster workers require the boot entry instead of making it the Node main module.
  const runtimeSpecifier = JSON.stringify(runtime);
  const entryCondition =
    path.basename(file) === "boot.ts" && !gameModule
      ? `module.parent?.filename!==require.resolve(${runtimeSpecifier})`
      : "require.main===module||process.mainModule===module";
  // The getter scope preserves live imports while lexical scopes in the strict
  // body still handle parameter shadowing and shorthand properties naturally.
  const factory = `module.exports={imports:${JSON.stringify(imports)},${usesImportEx ? "usesImportEx:true," : ""}execute:function(${modules},${dynamic},${meta}${usesImportEx ? "," + releaseGlobals : ""}){\nconst ${scope}=Object.create(null);Object.defineProperties(${scope},{${importGetters}});\nwith(${scope})return (async function(){"use strict";\n${body}\nconst ${namespace}=Object.create(null);Object.defineProperties(${namespace},{${descriptors}});\n${starExports}\nObject.defineProperty(${namespace},Symbol.toStringTag,{value:"Module"});return Object.freeze(${namespace});\n}).call(undefined);\n}};\n`;
  return factory + `if(${entryCondition})require(${runtimeSpecifier}).start(__filename);\n`;
}
