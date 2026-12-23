#!/usr/bin/env node
// Generate a proto3 file from a webcrack-deobfuscated PG slot game bundle.
//
//   node generate_proto.mjs <webcrack-out-dir-or-deobfuscated.js> [-o output.proto]
//
// Why this exists: the game never ships a .proto file and never fills protobufjs
// `roots`. Each message is defined by decorators on a Cocos module class:
//
//   __decorate([X.messageName("WildBountySdBetRequest")], Z);
//   __decorate([X.api("id", 5, "string", false, false, false)], Z.prototype, "id", undefined);
//   { ctor: g, givenName: "WildBountyShownDownBetRequest", isRoot: true }
//
// `createProtoMessages` merges the decorators along the class prototype chain and
// names the resulting protobufjs Type with `givenName`. `messageName` is a no-op
// at runtime; it is kept only as a lookup label.
//
// A single module can declare several messages (for example a game transaction
// model module also declares SymbolTransformation / UltraWinBlock / FreeSpin), and
// several modules can share the same message label or refer to an imported base
// model. The parser therefore works on the AST and resolves classes through
// module imports and prototype inheritance instead of a per-module regex.

import fs from "node:fs";
import path from "node:path";
import { parse } from "acorn";
import {
  REQUEST_ENVELOPE,
  RESPONSE_ENVELOPE,
  GAME_INFO_REQUEST,
  SYSTEM_ENVELOPE,
  FRAMEWORK_TYPES,
  NULLABLE_WRAPPERS,
} from "./envelope.mjs";

// protoMessage("Name", true)[0]().addInt32("pf", 3)... chain helpers.
const FIELD_ADD_TYPES = {
  addInt32: "int32",
  addUint32: "uint32",
  addUInt32: "uint32",
  addSInt32: "sint32",
  addInt64: "int64",
  addUint64: "uint64",
  addSInt64: "sint64",
  addDouble: "double",
  addFloat: "float",
  addBool: "bool",
  addBoolean: "bool",
  addString: "string",
  addBytes: "bytes",
};

const SCALARS = new Set([
  "double", "float", "int32", "int64", "uint32", "uint64",
  "sint32", "sint64", "fixed32", "fixed64", "sfixed32", "sfixed64",
  "bool", "string", "bytes",
]);

const args = process.argv.slice(2);
if (!args.length || args.includes("-h") || args.includes("--help")) {
  console.error("Usage: node generate_proto.mjs <webcrack-out-dir|deobfuscated.js> [-o output.proto] [--package pg.slot]");
  process.exit(args.length ? 0 : 2);
}
const input = args.find((a) => !a.startsWith("-") && a !== "proto");
const outIdx = args.indexOf("-o");
const outputPath = outIdx >= 0 ? args[outIdx + 1] : null;
const packageIndex = args.indexOf("--package");
const packageName = packageIndex < 0 ? "pg.slot" : args[packageIndex + 1];
if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(packageName ?? "")) throw Error("Invalid proto package");

function readSource(target) {
  const stat = fs.statSync(target);
  if (stat.isFile()) return fs.readFileSync(target, "utf8");
  const preferred = path.join(target, "deobfuscated.js");
  if (fs.existsSync(preferred)) return fs.readFileSync(preferred, "utf8");
  const files = fs.readdirSync(target).filter((f) => f.endsWith(".js")).sort();
  return files.map((f) => fs.readFileSync(path.join(target, f), "utf8")).join("\n");
}

const src = readSource(input);
const ast = parse(src, { ecmaVersion: "latest", sourceType: "script" });

const parents = new Map();
function walk(node, fn, parent = null) {
  if (!node || typeof node !== "object" || typeof node.type !== "string") return;
  parents.set(node, parent);
  fn(node, parent);
  for (const key of Object.keys(node)) {
    if (key === "start" || key === "end" || key === "loc" || key === "range") continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item.type === "string") walk(item, fn, node);
      }
    } else if (value && typeof value.type === "string") {
      walk(value, fn, node);
    }
  }
}

// Walk only the current lexical level: do not descend into nested function bodies.
function walkShallow(node, fn, isRoot = true) {
  if (!node || typeof node !== "object" || typeof node.type !== "string") return;
  fn(node);
  if (!isRoot && (
    node.type === "FunctionExpression" ||
    node.type === "FunctionDeclaration" ||
    node.type === "ArrowFunctionExpression"
  )) {
    return;
  }
  for (const key of Object.keys(node)) {
    if (key === "start" || key === "end" || key === "loc" || key === "range") continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item.type === "string") walkShallow(item, fn, false);
      }
    } else if (value && typeof value.type === "string") {
      walkShallow(value, fn, false);
    }
  }
}

function isIdent(node, name) {
  return !!node && node.type === "Identifier" && (name === undefined || node.name === name);
}

function isMember(node, objectName, propertyName) {
  return !!node &&
    node.type === "MemberExpression" &&
    !node.computed &&
    isIdent(node.object, objectName) &&
    isIdent(node.property, propertyName);
}

function memberProperty(node) {
  if (!node || node.type !== "MemberExpression" || node.computed) return null;
  if (node.property.type !== "Identifier") return null;
  return node.property.name;
}

function stringLiteral(node) {
  return node && node.type === "Literal" && typeof node.value === "string" ? node.value : null;
}

function numberLiteral(node) {
  return node && node.type === "Literal" && typeof node.value === "number" ? node.value : null;
}

function isRfPushCall(node) {
  if (!node || node.type !== "CallExpression") return false;
  const callee = node.callee;
  if (!callee || callee.type !== "MemberExpression" || callee.computed) return false;
  if (!isIdent(callee.property, "push")) return false;
  const object = callee.object;
  return !!object &&
    object.type === "MemberExpression" &&
    !object.computed &&
    isIdent(object.object, "cc") &&
    isIdent(object.property, "_RF");
}

function isDecoratorCall(node) {
  return node && node.type === "CallExpression" && isIdent(node.callee, "__decorate") &&
    node.arguments.length >= 2 &&
    node.arguments[0].type === "ArrayExpression" &&
    node.arguments[0].elements.length > 0;
}

function decoratorNameCall(arg) {
  if (!arg || arg.type !== "CallExpression") return null;
  const callee = arg.callee;
  if (!callee || callee.type !== "MemberExpression" || callee.computed) return null;
  if (callee.property.type !== "Identifier") return null;
  return callee.property.name;
}

// ---------------------------------------------------------------------------
// 1. Discover browserify modules from the cc._RF.push guard.
// ---------------------------------------------------------------------------
const modules = [];
const modulesByName = new Map();

walk(ast, (node) => {
  if (!isRfPushCall(node)) return;
  const name = stringLiteral(node.arguments[2]);
  if (!name) return;
  let ancestor = parents.get(node);
  let ifNode = null;
  while (ancestor) {
    if (ancestor.type === "IfStatement") {
      ifNode = ancestor;
      break;
    }
    ancestor = parents.get(ancestor);
  }
  if (!ifNode) return;
  let fnNode = parents.get(ifNode);
  while (fnNode && fnNode.type !== "FunctionExpression" && fnNode.type !== "FunctionDeclaration") {
    fnNode = parents.get(fnNode);
  }
  const mod = {
    name,
    start: node.start,
    bodyNode: ifNode.consequent,
    fnNode,
    requireParam: fnNode && fnNode.params[0] ? fnNode.params[0].name : "require",
    moduleParam: fnNode && fnNode.params[1] ? fnNode.params[1].name : "module",
    exportsParam: fnNode && fnNode.params[2] ? fnNode.params[2].name : "exports",
    imports: new Map(),
    aliasExprs: new Map(),
    outerClasses: new Map(),
    exportsMap: new Map(),
    classes: [],
  };
  modules.push(mod);
  if (!modulesByName.has(name)) modulesByName.set(name, mod);
});

modules.sort((a, b) => a.start - b.start);

// ---------------------------------------------------------------------------
// 2. Collect module-level imports, aliases, exports and class wrappers.
// ---------------------------------------------------------------------------
function requireImportFromCall(callNode, mod) {
  if (!callNode || callNode.type !== "CallExpression") return null;
  const callee = callNode.callee;
  if (!isIdent(callee) || (callee.name !== mod.requireParam && callee.name !== "require")) return null;
  const target = stringLiteral(callNode.arguments[0]);
  if (!target) return null;
  return target;
}

function importFromExpr(expr, mod) {
  if (!expr) return null;
  const direct = requireImportFromCall(expr, mod);
  if (direct) return { module: direct, property: null };
  if (expr.type === "MemberExpression" && !expr.computed && expr.property.type === "Identifier") {
    const objectImport = requireImportFromCall(expr.object, mod);
    if (objectImport) return { module: objectImport, property: expr.property.name };
  }
  return null;
}

for (const mod of modules) {
  walkShallow(mod.bodyNode, (node) => {
    if (node.type === "VariableDeclarator" && isIdent(node.id)) {
      const name = node.id.name;
      const imp = importFromExpr(node.init, mod);
      if (imp) {
        mod.imports.set(name, imp);
        return;
      }
      if (node.init) mod.aliasExprs.set(name, node.init);
    }
    if (node.type === "AssignmentExpression" && node.operator === "=") {
      const left = node.left;
      if (isIdent(left)) {
        mod.aliasExprs.set(left.name, node.right);
        return;
      }
      if (left.type === "MemberExpression" && !left.computed && left.property.type === "Identifier") {
        const prop = left.property.name;
        // exports.foo = X
        if (isIdent(left.object, mod.exportsParam) || isMember(left.object, mod.moduleParam, "exports")) {
          mod.exportsMap.set(prop, node.right);
        }
      }
    }
  });
}

// ---------------------------------------------------------------------------
// 3. Find decorated classes and their own decorators.
// ---------------------------------------------------------------------------
const classes = [];
const classByScope = new Map();

function findClassScope(node, mod) {
  let cur = parents.get(node);
  while (cur) {
    if (cur === mod.fnNode) return null;
    if (cur.type === "FunctionExpression" || cur.type === "FunctionDeclaration") return cur;
    cur = parents.get(cur);
  }
  return null;
}

function addClass(mod, scope, messageName, classId) {
  let rec = scope && classByScope.get(scope);
  if (rec) {
    if (!rec.messageName && messageName) rec.messageName = messageName;
    if (classId) rec.aliases.set(classId, rec);
    return rec;
  }
  rec = {
    module: mod,
    scope,
    messageName,
    classId,
    registryKey: null,
    fields: [],
    baseExpr: null,
    givenNames: [],
    givenNameEntries: [],
    primaryGivenName: null,
    aliases: new Map(),
    paramBindings: new Map(),
    outerName: null,
    finalName: null,
    baseClass: null,
    baseLabel: null,
  };
  classes.push(rec);
  mod.classes.push(rec);
  if (scope) classByScope.set(scope, rec);
  if (classId) rec.aliases.set(classId, rec);
  return rec;
}

for (const mod of modules) {
  walk(mod.bodyNode, (node) => {
    if (!isDecoratorCall(node)) return;
    const first = node.arguments[0].elements[0];
    if (decoratorNameCall(first) !== "messageName") return;
    const messageName = stringLiteral(first.arguments[0]);
    const target = node.arguments[1];
    if (!messageName || !isIdent(target)) return;
    addClass(mod, findClassScope(node, mod), messageName, target.name);
  });
}

// Some modules (for example 89 LCUTransactionModel's response model) carry
// @api decorators and createProtoMessages() but omit the no-op @messageName.
// Discover those classes from their `Class.prototype` decorators too.
for (const mod of modules) {
  walk(mod.bodyNode, (node) => {
    if (!isDecoratorCall(node)) return;
    const first = node.arguments[0].elements[0];
    if (decoratorNameCall(first) !== "api") return;
    const target = node.arguments[1];
    if (!target || target.type !== "MemberExpression" || memberProperty(target) !== "prototype") return;
    if (!isIdent(target.object)) return;
    const scope = findClassScope(node, mod);
    if (scope && !classByScope.has(scope)) {
      addClass(mod, scope, null, target.object.name);
    }
  });
}

// Hook up outer var names for `var X = (function(){...})()` class wrappers.
for (const rec of classes) {
  if (!rec.scope) continue;
  const scope = rec.scope;
  let cur = scope;
  if (cur.type === "CallExpression") cur = cur;
  const parent = parents.get(scope);
  if (parent && parent.type === "CallExpression" && parent.callee === scope) {
    const grand = parents.get(parent);
    if (grand && grand.type === "VariableDeclarator" && isIdent(grand.id)) {
      rec.outerName = grand.id.name;
      rec.module.outerClasses.set(rec.outerName, rec);
    }
    // Parameter bindings for inheritance passed as the IIFE argument:
    // var Sub = function (Base) { ... __extends(SubClass, Base); ... }(Imported.default)
    if (scope.params) {
      scope.params.forEach((param, index) => {
        if (isIdent(param)) rec.paramBindings.set(param.name, parent.arguments[index] || null);
      });
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Parse each class scope for decorators, inheritance and alias assignments.
// ---------------------------------------------------------------------------
for (const rec of classes) {
  if (!rec.scope) continue;
  walkShallow(rec.scope.body, (node) => {
    if (node.type === "VariableDeclarator" && isIdent(node.id) && node.init) {
      if (isIdent(node.init)) rec.aliases.set(node.id.name, node.init.name);
    }
    if (node.type === "AssignmentExpression" && node.operator === "=") {
      if (isIdent(node.left)) {
        if (isDecoratorCall(node.right)) rec.aliases.set(node.left.name, rec);
        else if (isIdent(node.right)) rec.aliases.set(node.left.name, node.right.name);
        else rec.aliases.set(node.left.name, node.right);
      }
      if (isMember(node.left, undefined, "registryKey")) {
        const value = stringLiteral(node.right);
        if (value) rec.registryKey = value;
      }
    }
    if (node.type === "CallExpression" && isIdent(node.callee, "__extends")) {
      if (node.arguments.length >= 2) rec.baseExpr = node.arguments[1];
    }
    if (!isDecoratorCall(node)) return;
    const first = node.arguments[0].elements[0];
    if (decoratorNameCall(first) !== "api") return;
    const target = node.arguments[1];
    if (!target || target.type !== "MemberExpression" || memberProperty(target) !== "prototype") return;
    const a = first.arguments;
    const name = stringLiteral(a[0]);
    const id = numberLiteral(a[1]);
    const type = stringLiteral(a[2]);
    if (!name || id === null || !type) return;
    rec.fields.push({
      name,
      id,
      type,
      repeated: a[3] && a[3].type === "Literal" && a[3].value === true,
      nested: a[4] && a[4].type === "Literal" && a[4].value === true,
      nullable: a[5] && a[5].type === "Literal" && a[5].value === true,
      keyType: stringLiteral(a[6]),
    });
  });
}

// ---------------------------------------------------------------------------
// 5. Collect createProtoMessages({ ctor, givenName }) entries module-wide.
// ---------------------------------------------------------------------------
const protoEntries = [];

function objectProperty(obj, name) {
  for (const prop of obj.properties) {
    if (prop.type !== "Property" || prop.computed) continue;
    if (prop.key.type === "Identifier" && prop.key.name === name) return prop.value;
    if (prop.key.type === "Literal" && prop.key.value === name) return prop.value;
  }
  return null;
}

for (const mod of modules) {
  walk(mod.bodyNode, (node) => {
    if (node.type !== "ObjectExpression") return;
    const ctorExpr = objectProperty(node, "ctor");
    const givenName = stringLiteral(objectProperty(node, "givenName"));
    if (!ctorExpr || !givenName) return;
    // Find the class wrapper enclosing this object, if any.
    let owner = null;
    let cur = parents.get(node);
    while (cur) {
      if (classByScope.has(cur)) {
        owner = classByScope.get(cur);
        break;
      }
      cur = parents.get(cur);
    }
    protoEntries.push({ mod, owner, ctorExpr, givenName, node });
  });
}

// ---------------------------------------------------------------------------
// 6. Resolve module exports, imports and createProtoMessages constructors.
// ---------------------------------------------------------------------------
const moduleDefaultCache = new Map();
const resolvingModules = new Set();

function resolveModuleExport(moduleName, exportName, seen = new Set()) {
  const mod = modulesByName.get(moduleName);
  if (!mod) return null;
  const key = `${moduleName}#${exportName}`;
  if (seen.has(key)) return null;
  seen.add(key);
  if (exportName === "default") {
    if (moduleDefaultCache.has(moduleName)) return moduleDefaultCache.get(moduleName);
    if (resolvingModules.has(moduleName)) return null;
  }
  const expr = mod.exportsMap.get(exportName);
  if (!expr) {
    if (exportName === "default") moduleDefaultCache.set(moduleName, null);
    return null;
  }
  const result = resolveExpr(expr, { module: mod, classObj: null }, seen);
  if (exportName === "default") moduleDefaultCache.set(moduleName, result);
  return result;
}

function resolveName(name, ctx, seen) {
  const { module: mod, classObj } = ctx;
  if (classObj) {
    const local = classObj.aliases.get(name);
    if (local) {
      if (typeof local === "object" && local.module) return local; // class object
      if (typeof local === "string") return resolveName(local, { module: mod, classObj }, seen);
      return resolveExpr(local, { module: mod, classObj }, seen);
    }
    const bound = classObj.paramBindings.get(name);
    if (bound) return resolveExpr(bound, { module: mod, classObj: null }, seen);
  }
  const outer = mod.outerClasses.get(name);
  if (outer) return outer;
  const alias = mod.aliasExprs.get(name);
  if (alias) {
    const key = `${mod.name}:alias:${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    return resolveExpr(alias, { module: mod, classObj: null }, seen);
  }
  const imp = mod.imports.get(name);
  if (imp) {
    return resolveModuleExport(imp.module, imp.property || "default", seen);
  }
  // Fall back to a unique classId inside the same module.
  const candidates = mod.classes.filter((c) => c.classId === name || c.outerName === name);
  if (candidates.length === 1) return candidates[0];
  return null;
}

function resolveExpr(expr, ctx, seen = new Set()) {
  if (!expr) return null;
  if (expr.type === "Identifier") return resolveName(expr.name, ctx, seen);
  if (expr.type === "CallExpression" && isDecoratorCall(expr)) {
    // __decorate(...) returns its target class; alias assignment already maps
    // the return alias, so this is only a fallback.
    const target = expr.arguments[1];
    if (isIdent(target)) return resolveName(target.name, ctx, seen);
    return null;
  }
  if (expr.type === "MemberExpression" && !expr.computed && expr.property.type === "Identifier") {
    const prop = expr.property.name;
    const directImport = importFromExpr(expr, ctx.module);
    if (directImport) return resolveModuleExport(directImport.module, directImport.property || "default", seen);
    if (expr.object.type === "Identifier") {
      const imp = ctx.module.imports.get(expr.object.name);
      if (imp) return resolveModuleExport(imp.module, prop === "default" ? (imp.property || "default") : prop, seen);
      // A class/module object stored in an alias?
      const target = resolveName(expr.object.name, ctx, seen);
      if (target && typeof target === "object" && target.module && prop === "default") return target;
    }
  }
  return null;
}

// Assign givenNames to classes.
const unresolvedEntries = [];
for (const entry of protoEntries) {
  const ctx = { module: entry.mod, classObj: entry.owner };
  const target = resolveExpr(entry.ctorExpr, ctx);
  if (target && target.module) {
    if (!target.givenNames.includes(entry.givenName)) target.givenNames.push(entry.givenName);
    target.givenNameEntries.push({
      givenName: entry.givenName,
      isRoot: objectProperty(entry.node, "isRoot")?.type === "Literal" &&
        objectProperty(entry.node, "isRoot").value === true,
    });
  } else {
    unresolvedEntries.push({
      module: entry.mod.name,
      owner: entry.owner ? entry.owner.messageName : null,
      givenName: entry.givenName,
      ctor: src.slice(entry.ctorExpr.start, entry.ctorExpr.end),
    });
  }
}

// Resolve base classes after all module exports and aliases are known.
function externalBaseModule(expr, ctx, seen = new Set()) {
  if (!expr) return null;
  if (expr.type === "Identifier") {
    const { module: mod, classObj } = ctx;
    if (classObj && classObj.paramBindings.has(expr.name)) {
      return externalBaseModule(classObj.paramBindings.get(expr.name), { module: mod, classObj: null }, seen);
    }
    const imp = mod.imports.get(expr.name);
    if (imp) return imp.module;
    const alias = mod.aliasExprs.get(expr.name);
    if (alias && !seen.has(alias)) {
      seen.add(alias);
      return externalBaseModule(alias, ctx, seen);
    }
    return null;
  }
  if (expr.type === "MemberExpression" && !expr.computed && isIdent(expr.object)) {
    const imp = ctx.module.imports.get(expr.object.name);
    if (imp) return imp.module;
    if (ctx.classObj && ctx.classObj.paramBindings.has(expr.object.name)) {
      return externalBaseModule(ctx.classObj.paramBindings.get(expr.object.name), { module: ctx.module, classObj: null }, seen);
    }
  }
  return null;
}

for (const rec of classes) {
  if (!rec.baseExpr) continue;
  const ctx = { module: rec.module, classObj: rec };
  rec.baseClass = resolveExpr(rec.baseExpr, ctx);
  rec.baseLabel = externalBaseModule(rec.baseExpr, ctx) ||
    src.slice(rec.baseExpr.start, rec.baseExpr.end);
}

// External base classes live in bvframework, not in the game bundle. The game
// still declares the concrete shared model in its own SlotTransactionModel /
// SlotSystemModel (givenName Data / Common), so use those fields to complete
// subclasses that extend TransactionModel / SystemModel directly.
const EXTERNAL_BASE_MAP = new Map([
  ["TransactionModel", "GeneralSlotTransactionModel"],
  ["SystemModel", "GeneralSlotSystemModel"],
]);
for (const rec of classes) {
  if (rec.baseClass) continue;
  const targetRegistry = EXTERNAL_BASE_MAP.get(rec.baseLabel);
  if (!targetRegistry || rec.registryKey === targetRegistry) continue;
  const base = classes.find((c) => c !== rec && c.registryKey === targetRegistry);
  if (base) rec.baseClass = base;
}

// ---------------------------------------------------------------------------
// 6b. Request messages declared through protoMessage(...).add*.() chains.
//     Example: K.protoMessage("DoubleFortuneBetRequest", true)[0]()
//                .addInt32("pf", 3).addString("id", 5)...
// ---------------------------------------------------------------------------
const chainMessages = new Map();

function parseProtoMessageChain(node) {
  const fields = [];
  let cur = node;
  let givenName = null;
  while (cur && cur.type === "CallExpression") {
    const cal = cur.callee;
    if (!cal || cal.type !== "MemberExpression") break;
    if (!cal.computed && cal.property.type === "Identifier") {
      const prop = cal.property.name;
      if (prop === "protoMessage") {
        givenName = stringLiteral(cur.arguments[0]);
        break;
      }
      const type = FIELD_ADD_TYPES[prop];
      if (type) {
        const name = stringLiteral(cur.arguments[0]);
        const id = numberLiteral(cur.arguments[1]);
        if (name && id !== null) fields.push({ name, id, type, repeated: false, nullable: false });
        cur = cal.object;
        continue;
      }
      break;
    }
    if (cal.computed && cal.property.type === "Literal" && cal.property.value === 0) {
      const inner = cal.object;
      if (inner && inner.type === "CallExpression" &&
          inner.callee.type === "MemberExpression" && !inner.callee.computed &&
          isIdent(inner.callee.property, "protoMessage")) {
        givenName = stringLiteral(inner.arguments[0]);
      }
      break;
    }
    break;
  }
  return givenName ? { givenName, fields } : null;
}

for (const mod of modules) {
  const bindings = new Map();
  walk(mod.bodyNode, (node, parent) => {
    if (node.type !== "CallExpression") return;
    const method = memberProperty(node.callee);
    if (!FIELD_ADD_TYPES[method]) return;
    const chain = parseProtoMessageChain(node);
    const scope = findClassScope(node, mod) ?? mod.fnNode;
    if (!chain) {
      const builder = node.callee.object;
      if (!isIdent(builder)) return;
      const entry = bindings.get(scope)?.get(builder.name);
      const name = stringLiteral(node.arguments[0]);
      const id = numberLiteral(node.arguments[1]);
      if (entry && name && id !== null) {
        entry.fields.set(id, { name, id, type: FIELD_ADD_TYPES[method] });
      }
      return;
    }
    let entry = chainMessages.get(chain.givenName);
    if (!entry) {
      entry = { module: mod, givenName: chain.givenName, fields: new Map() };
      chainMessages.set(chain.givenName, entry);
    }
    for (const field of chain.fields) entry.fields.set(field.id, field);
    if (parent?.type === "VariableDeclarator" && isIdent(parent.id)) {
      if (!bindings.has(scope)) bindings.set(scope, new Map());
      bindings.get(scope).set(parent.id.name, entry);
    }
  });
}

// ---------------------------------------------------------------------------
// 7. Decide final message names (disambiguate rare runtime-name collisions).
// ---------------------------------------------------------------------------
for (const rec of classes) {
  const entries = rec.givenNameEntries;
  const matched = entries.find((e) => e.givenName === rec.messageName) ||
    entries.find((e) => e.givenName === rec.registryKey) ||
    entries.find((e) => e.isRoot) ||
    entries[0];
  rec.primaryGivenName = matched ? matched.givenName : null;
  rec.desiredName = rec.primaryGivenName || rec.messageName || rec.registryKey || rec.module.name;
}

const groups = new Map();
for (const rec of classes) {
  const list = groups.get(rec.desiredName) || [];
  list.push(rec);
  groups.set(rec.desiredName, list);
}

const usedNames = new Set();
function claimName(candidate, rec) {
  const fallback = `${rec.desiredName}_${rec.module.name}`;
  let name = candidate && /^[A-Za-z_][A-Za-z0-9_]*$/.test(candidate) ? candidate : fallback;
  if (!usedNames.has(name)) {
    usedNames.add(name);
    return name;
  }
  if (!usedNames.has(fallback)) {
    usedNames.add(fallback);
    return fallback;
  }
  let i = 2;
  while (usedNames.has(`${name}_${i}`)) i += 1;
  name = `${name}_${i}`;
  usedNames.add(name);
  return name;
}

function inferredFallbackName(rec, desired) {
  if (/TransactionModel$/.test(rec.module.name)) return "SlotCommonResponse";
  if (/SystemModel$/.test(rec.module.name)) return "SlotGameInfoResponse";
  return `${desired}_${rec.module.name}`;
}

for (const [desired, group] of groups) {
  if (group.length === 1) {
    group[0].finalName = claimName(desired, group[0]);
    continue;
  }
  const keepIndex = group.findIndex((c) => c.messageName === desired || c.registryKey === desired);
  const ordered = [...group];
  if (keepIndex > 0) ordered.unshift(ordered.splice(keepIndex, 1)[0]);
  for (let i = 0; i < ordered.length; i++) {
    const rec = ordered[i];
    if (i === 0) {
      rec.finalName = claimName(desired, rec);
    } else {
      const candidate = rec.messageName && rec.messageName !== desired
        ? rec.messageName
        : rec.registryKey && rec.registryKey !== desired
          ? rec.registryKey
          : inferredFallbackName(rec, desired);
      rec.finalName = claimName(candidate, rec);
    }
  }
}

// Type lookup by messageName / all givenNames / registryKey / finalName.
const typeCandidates = new Map();
for (const rec of classes) {
  const keys = new Set([
    rec.messageName,
    ...rec.givenNames,
    rec.finalName,
    ...(rec.registryKey ? [rec.registryKey] : []),
  ]);
  for (const key of keys) {
    if (!key) continue;
    const list = typeCandidates.get(key) || [];
    list.push(rec);
    typeCandidates.set(key, list);
  }
}

const usedFrameworkTypes = new Set();

function resolveFieldType(type, owner) {
  if (SCALARS.has(type)) return { type, unresolved: null };
  if (FRAMEWORK_TYPES.has(type)) {
    usedFrameworkTypes.add(type);
    return { type, unresolved: null };
  }
  const list = typeCandidates.get(type);
  if (list && list.length) {
    const sameModule = list.find((c) => c.module === owner?.module);
    return { type: (sameModule || list[0]).finalName, unresolved: null };
  }
  return { type: "bytes", unresolved: type };
}

// ---------------------------------------------------------------------------
// 8. Merge inherited fields and emit proto3.
// ---------------------------------------------------------------------------
function withEnvelope(fields, envelope, label) {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const byName = new Map(fields.map((f) => [f.name, f]));
  for (const item of envelope) {
    const existing = byId.get(item.id);
    if (existing) {
      if (existing.name !== item.name) {
        console.error(`warning: ${label} field id ${item.id} already declared as ${existing.name}; envelope ${item.name} skipped`);
      }
      continue;
    }
    if (byName.has(item.name)) continue;
    const field = { ...item };
    byId.set(field.id, field);
    byName.set(field.name, field);
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

function isTransactionResponse(rec, fields) {
  return rec.registryKey !== "GeneralSlotTransactionModel" && !isBetRequest(rec) &&
    fields.some((f) => f.id === 51 && f.name === "ml") &&
    fields.some((f) => f.id === 52 && f.name === "cs");
}

function isBetRequest(rec) {
  const names = [rec.finalName, rec.registryKey, rec.messageName, ...rec.givenNames].filter(Boolean);
  return names.some((name) => /BetRequest$/.test(name));
}

function fieldsOf(rec, seen = new Set()) {
  if (!rec || seen.has(rec)) return [];
  seen.add(rec);
  const byId = new Map();
  const byName = new Map();
  function add(field) {
    if (byId.has(field.id)) {
      const old = byId.get(field.id);
      if (byName.get(old.name) === old) byName.delete(old.name);
    }
    if (byName.has(field.name)) {
      const old = byName.get(field.name);
      if (old.id !== field.id) byId.delete(old.id);
    }
    byId.set(field.id, field);
    byName.set(field.name, field);
  }
  for (const field of fieldsOf(rec.baseClass, seen)) add(field);
  for (const field of rec.fields) add(field);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

// Match the owning message, not just the field name. These fields were present
// on Spin wire and matched to BetHistory for the same sid.
const scalarPosition = { name: "sspt", id: 1, type: "PositionTransformation", keyType: "int32" };
const lineWin = { name: "lwa", id: 114, type: "double" };
const wireFields = new Map([
  ["DoubleFortuneFreeSpin", [
    { name: "lwm", id: 4, type: "double", keyType: "int32" },
    { name: "nk", id: 6, type: "int32", keyType: "int32" },
  ]],
  ["MahjongWaysRespin", [scalarPosition]],
  ["MahjongWays2Respin", [scalarPosition]],
  ["WildBanditoRespin", [scalarPosition]],
  ["GaneshaFortuneRespin", [{ name: "espt", id: 2, type: "PositionTransformation", keyType: "int32" }]],
  ["WaysOfQilinRespin", [{ name: "espt", id: 3, type: "PositionTransformation", keyType: "int32" }]],
  ["SpeedWinnerRespin", [{ name: "espt", id: 1, type: "PositionTransformation", keyType: "int32" }]],
]);
// Identify the shared response by its game-specific nested type.
const responseWireFields = new Map([
  ["WildApe3258Respin", [{ name: "twbm", id: 117, type: "double" }]],
  ["DoubleFortuneFreeSpin", [{ name: "sc", id: 108, type: "int32" }]],
  ["MahjongWaysRespin", [{ name: "wm", id: 113, type: "int32" }, lineWin]],
  ["MahjongWays2Respin", [lineWin]],
  ["GaneshaFortuneRespin", [{ name: "sc", id: 121, type: "int32" }]],
  ["SpeedWinnerRespin", [{ name: "wire124", id: 124, type: "uint64",
    note: "Spin 顶层 varint，样本仅见 1；uint64 用于保留原值，业务名与具体类型未知" }]],
]);
const modelFields = new Map(classes.map((rec) => {
  const fields = fieldsOf(rec);
  const observedFields = isTransactionResponse(rec, fields)
    ? responseWireFields.get(fields.find((f) => responseWireFields.has(f.type))?.type)
    : wireFields.get(rec.finalName);
  for (const observed of observedFields ?? []) {
    const index = fields.findIndex((f) => f.id === observed.id || f.name === observed.name);
    const declared = fields[index];
    if (declared && (declared.id !== observed.id || declared.name !== observed.name ||
        declared.type !== observed.type || declared.keyType !== observed.keyType || declared.repeated || declared.nullable)) {
      throw Error(`${rec.finalName}.${observed.name}: static declaration conflicts with captured wire`);
    }
    const field = { note: "confirmed on Spin wire", ...observed };
    if (declared) fields[index] = field;
    else fields.push(field);
  }
  if (observedFields) fields.sort((a, b) => a.id - b.id);
  return [rec, fields];
}));
const systemModels = classes.filter((rec) =>
  rec.registryKey === "GeneralSlotSystemModel" ||
  (rec.baseClass?.registryKey === "GeneralSlotSystemModel" && /SystemModel$/.test(rec.module.name)));
const payloadModels = systemModels.filter((rec) => !systemModels.some((other) => other.baseClass === rec));
const responses = classes.filter((rec) => isTransactionResponse(rec, modelFields.get(rec)));
if (payloadModels.length !== 1 || responses.length !== 1) {
  throw Error(`Expected one system payload and one transaction response; found ${payloadModels.length} and ${responses.length}`);
}
const [payloadModel] = payloadModels;
const [response] = responses;

// sspt values contain scalar varints, espt values contain packed int32 arrays.
// Only the owner/field pairs above have been matched against actual Spin bytes.
const positionTypes = new Map();
function emitField(f, owner) {
  let type = f.type;
  let note = f.note;
  if (f.nullable && !f.repeated && !f.keyType) type = NULLABLE_WRAPPERS.get(type) ?? type;
  if (systemModels.includes(owner) && f.name === "wt" && f.id === 22 && type === "bytes" && typeCandidates.has("WinThreshold")) {
    // SystemModel reads the bytes first; WinThresholdsModel decodes them separately.
    type = "WinThreshold";
  }
  if (type === "PositionTransformation" && !typeCandidates.has(type) && (f.name === "sspt" || f.name === "espt")) {
    const repeated = f.name === "espt";
    type = repeated ? "PositionTransformation" : "ScalarPositionTransformation";
    positionTypes.set(type, repeated);
    note ??= "inferred from related game decorators and BetHistory; not wire-verified";
  } else {
    const resolved = resolveFieldType(type, owner);
    type = resolved.type;
    if (resolved.unresolved) note = `unresolved framework type: ${resolved.unresolved}`;
  }
  const declaration = f.keyType && !f.repeated ? `map<${f.keyType}, ${type}>` :
    `${f.repeated ? "repeated " : f.nullable && SCALARS.has(type) ? "optional " : ""}${type}`;
  return `  ${declaration} ${f.name} = ${f.id};${note ? `  // ${note}` : ""}`;
}

const out = [
  "// Auto-generated from PG slot game decorators and framework descriptors. Do not edit by hand.",
  'syntax = "proto3";',
  "",
  `package ${packageName};`,
  "",
];

let emitted = 0;
const emittedNames = new Set();
for (const rec of classes) {
  let fields = modelFields.get(rec);
  if (!fields.length) continue;
  if (rec === response) {
    fields = withEnvelope(fields, RESPONSE_ENVELOPE, rec.finalName);
  } else if (isBetRequest(rec)) {
    fields = withEnvelope(fields, REQUEST_ENVELOPE, rec.finalName);
  } else if (systemModels.includes(rec)) {
    fields = withEnvelope(fields, SYSTEM_ENVELOPE, rec.finalName);
  }
  const resolvedBase = rec.baseClass || null;
  const comments = [
    `// module: ${rec.module.name}`,
    rec.registryKey ? `// registryKey: ${rec.registryKey}` : null,
    rec.primaryGivenName && rec.primaryGivenName !== rec.messageName
      ? `// givenName: ${rec.primaryGivenName}`
      : null,
    rec.finalName !== rec.desiredName
      ? `// renamed from ${rec.desiredName}: duplicate runtime message name`
      : null,
    resolvedBase
      ? `// base: ${resolvedBase.module.name}.${resolvedBase.messageName || resolvedBase.finalName}`
      : rec.baseLabel
        ? `// base: ${rec.baseLabel} (external)`
        : null,
  ].filter(Boolean);
  out.push(...comments);
  out.push(`message ${rec.finalName} {`);
  for (const f of fields) out.push(emitField(f, rec));
  if (rec === response) out.push(`  ${payloadModel.finalName} ci = 900;  // v4/GameInfo/Get only`);
  out.push("}", "");
  emitted += 1;
  emittedNames.add(rec.finalName);
}

for (const entry of chainMessages.values()) {
  if (emittedNames.has(entry.givenName)) continue;
  const fields = withEnvelope(
    [...entry.fields.values()].sort((a, b) => a.id - b.id),
    REQUEST_ENVELOPE,
    entry.givenName,
  );
  if (!fields.length) continue;
  out.push(`// module: ${entry.module.name}`);
  out.push(`// source: protoMessage("${entry.givenName}")`);
  out.push(`message ${entry.givenName} {`);
  for (const f of fields) {
    const label = f.repeated ? "repeated " : f.nullable ? "optional " : "";
    out.push(`  ${label}${f.type} ${f.name} = ${f.id};`);
  }
  out.push("}", "");
  emitted += 1;
  emittedNames.add(entry.givenName);
}

out.push("// APIClient.getGameInfo", "message SlotGameInfoRequest {");
for (const field of GAME_INFO_REQUEST) out.push(emitField(field));
out.push("}", "");
emitted += 1;

for (const [name, repeated] of positionTypes) {
  const type = repeated ? "repeated int32" : "int32";
  out.push(`message ${name} {`, `  ${type} op = 1;`, `  ${type} np = 2;`, "}", "");
}

const frameworkDeclarations = new Map();
// Set iteration includes dependencies discovered while rendering a descriptor.
for (const name of usedFrameworkTypes) {
  const fields = FRAMEWORK_TYPES.get(name);
  frameworkDeclarations.set(name, Object.entries(fields).map(([name, field]) =>
    emitField({ name, ...field, repeated: field.rule === "repeated" })));
}
for (const name of [...frameworkDeclarations.keys()].sort()) {
  out.push("// framework type (bvframework/common)", `message ${name} {`, ...frameworkDeclarations.get(name), "}", "");
}

if (unresolvedEntries.length) {
  console.error(`warning: ${unresolvedEntries.length} createProtoMessages ctor entries unresolved:`);
  for (const item of unresolvedEntries.slice(0, 20)) {
    console.error(`  ${item.module} ${item.owner || "-"} ${item.givenName} ctor=${item.ctor}`);
  }
}

const text = `${out.join("\n").trimEnd()}\n`;
if (outputPath) fs.writeFileSync(outputPath, text, "utf8");
else process.stdout.write(text);
console.error(`modules: ${modules.length}, classes: ${classes.length}, messages: ${emitted}${outputPath ? ` -> ${outputPath}` : ""}`);
