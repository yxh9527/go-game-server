import * as path from "path";
import * as fs from "fs";
import * as crypto from "crypto";
import { pathToFileURL } from "url";
import chokidar, { type FSWatcher } from "chokidar";
import { setupSignalHandlers } from "./processSignals";

const watchedFiles = new Set<string>();

export let isJSCMode: boolean = !!process.argv[1]?.endsWith(".jsc") || process.env.JSC_MODE === "1";

/**
 * 统一的文件监听配置。
 * alwaysStat 必须开启，否则 change 事件在部分平台上拿不到 stats，热更新会被静默跳过。
 */
export const HOT_IMPORT_WATCHER_OPTIONS = {
  ignored: /(^|[\/\\])\../,
  persistent: true,
  usePolling: false,
  ignoreInitial: true,
  alwaysStat: true,
} as const;

const VERBOSE_HOT_RELOAD = process.env.VERBOSE_HOT_RELOAD === "1";
const DEBOUNCE_DELAY = 1500;
const CHANGE_COOLDOWN = 2000;

let globalWatcher: FSWatcher | null = null;
let debounceTimer: NodeJS.Timeout | null = null;
let runtimeInitialized = false;
let importRuntimeInstalled = false;

const pendingFiles = new Set<string>();
const clearedModules = new Set<string>();
const fileHashes = new Map<string, string>();
const fileLastChangeTime = new Map<string, number>();
const runtimeDependencies = new Map<string, Set<string>>();

function syncJSCModeEnv(): void {
  if (isJSCMode && !process.env.JSC_MODE) {
    process.env.JSC_MODE = "1";
    isJSCMode = true;
    console.log("主线程设置 JSC_MODE 环境变量");
  }
}

syncJSCModeEnv();

/**
 * 判断一个路径是否属于 hotImport 自身的运行文件。
 * 当前项目热更新只支持 Node 运行产物，因此这里只识别 js/jsc 两种形态。
 */
export function isHotImportRuntimeFile(fileName: string): boolean {
  const normalizedPath = path.normalize(fileName);
  return /(^|[\/\\])hotImport\.(js|jsc)$/i.test(normalizedPath);
}

/**
 * 返回热更新运行时是否已经真正初始化。
 * 仅用于测试和诊断，避免 helper 导入时误触发 watcher 副作用。
 */
export function isHotImportRuntimeInitialized(): boolean {
  return runtimeInitialized;
}

/**
 * 获取真实调用方文件路径，用于把相对导入解析到调用者目录。
 */
function getCaller(): string | null {
  const originalPrepareStackTrace = Error.prepareStackTrace;
  Error.prepareStackTrace = (_, stack) => stack;
  const stack = new Error().stack as any;
  Error.prepareStackTrace = originalPrepareStackTrace;

  if (!stack || stack.length <= 1) {
    return null;
  }

  for (let i = 1; i < stack.length; i++) {
    const fileName = stack[i]?.getFileName();
    if (fileName && !isHotImportRuntimeFile(fileName)) {
      return fileName;
    }
  }

  return null;
}

/**
 * 为热更新批次调度统一的防抖执行，避免短时间内重复清缓存。
 */
function schedulePendingFilesProcessing(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }

  debounceTimer = setTimeout(() => {
    processPendingFiles();
  }, DEBOUNCE_DELAY).unref();
}

/**
 * 根据文件内容 hash 判断是否需要把该文件加入当前热更新批次。
 */
function handleChangedFile(changedPath: string): void {
  const normalizedPath = path.resolve(changedPath);

  if (!fs.existsSync(normalizedPath)) {
    if (VERBOSE_HOT_RELOAD) {
      console.log(`文件已删除，跳过处理: ${normalizedPath}`);
    }
    return;
  }

  try {
    const content = fs.readFileSync(normalizedPath);
    const newHash = crypto.createHash("md5").update(content).digest("hex");
    const oldHash = fileHashes.get(normalizedPath);

    if (VERBOSE_HOT_RELOAD) {
      console.log(`\n文件变化检测: ${normalizedPath}`);
      console.log(`  旧 hash: ${oldHash ?? "(首次加载)"}`);
      console.log(`  新 hash: ${newHash}`);
    }

    if (oldHash && oldHash === newHash) {
      if (VERBOSE_HOT_RELOAD) {
        console.log("  跳过更新，文件内容未变化");
      }
      return;
    }

    const now = Date.now();
    const lastChangeAt = fileLastChangeTime.get(normalizedPath) ?? 0;

    fileHashes.set(normalizedPath, newHash);
    pendingFiles.add(normalizedPath);

    if (now - lastChangeAt < CHANGE_COOLDOWN && VERBOSE_HOT_RELOAD) {
      console.log(`  文件在 ${now - lastChangeAt}ms 内重复变化，进入防抖队列`);
    }

    fileLastChangeTime.set(normalizedPath, now);
    schedulePendingFilesProcessing();
  } catch (error) {
    console.error(`处理文件变化失败 ${normalizedPath}:`, error);
    pendingFiles.add(normalizedPath);
    schedulePendingFilesProcessing();
  }
}

/**
 * 收集当前变更模块以及直接依赖它的父模块，确保父模块顶层 require 也会重新执行。
 */
function collectDependencies(modulePath: string, collected: Set<string>): void {
  try {
    const resolved = require.resolve(modulePath);
    if (collected.has(resolved) || resolved.includes("hotImport")) {
      return;
    }

    collected.add(resolved);

    for (const [cachedPath, module] of Object.entries(require.cache)) {
      if (
        !module ||
        cachedPath.includes("hotImport") ||
        cachedPath.includes("node_modules") ||
        collected.has(cachedPath) ||
        !module.children
      ) {
        continue;
      }

      for (const child of module.children) {
        if (child.filename === resolved) {
          if (VERBOSE_HOT_RELOAD) {
            console.log(`  收集父模块: ${path.basename(cachedPath)}`);
          }
          collected.add(cachedPath);
          break;
        }
      }
    }
  } catch (error) {
    console.log(`收集依赖失败: ${modulePath}`, (error as Error).message || error);
  }
}

/**
 * 清理模块缓存，避免同一轮更新里重复处理同一个模块。
 */
function clearRequireCache(modulePath: string): void {
  const resolved = require.resolve(modulePath);
  if (clearedModules.has(resolved) || resolved.includes("hotImport")) {
    return;
  }

  clearedModules.add(resolved);
  if (require.cache[resolved]) {
    delete require.cache[resolved];
  }
}

/**
 * 处理当前防抖窗口内积累的所有文件变化，统一清理相关模块缓存。
 */
function processPendingFiles(): void {
  clearedModules.clear();
  const modulesToUpdate = new Set<string>();

  for (const file of pendingFiles) {
    try {
      const resolved = require.resolve(file);
      if (require.cache[resolved]) {
        collectDependencies(file, modulesToUpdate);
      }
    } catch {
      for (const [cachedPath] of Object.entries(require.cache)) {
        if (cachedPath === file) {
          collectDependencies(file, modulesToUpdate);
          break;
        }
      }
    }
  }

  for (const modulePath of modulesToUpdate) {
    try {
      clearRequireCache(modulePath);
      console.log(`热更新已加载模块: ${path.basename(modulePath)}`);
    } catch (error) {
      console.error(`更新文件缓存失败 ${modulePath}:`, error);
    }
  }

  pendingFiles.clear();
  debounceTimer = null;
}

/**
 * 初始化全局 watcher，并把文件变更统一接到热更新处理逻辑上。
 */
function initGlobalWatcher(): FSWatcher {
  if (globalWatcher) {
    return globalWatcher;
  }

  globalWatcher = chokidar.watch([], HOT_IMPORT_WATCHER_OPTIONS);
  globalWatcher.on("change", (changedPath: string) => {
    handleChangedFile(changedPath);
  });
  globalWatcher.on("error", (error) => {
    console.error("全局文件监听错误:", error);
  });

  return globalWatcher;
}

/**
 * 延迟初始化热更新运行时。
 * 只有真正需要监听文件或执行热导入时才注册 watcher 和信号处理。
 */
function ensureHotImportRuntimeInitialized(): void {
  if (runtimeInitialized) {
    return;
  }

  initGlobalWatcher();
  setupSignalHandlers([cleanupWatchers]);
  runtimeInitialized = true;
}

/**
 * 递归收集一个文件在当前 require.cache 中已知的项目内依赖。
 */
function collectFileDependencies(filePath: string, collected: Set<string>): void {
  const normalizedPath = path.resolve(filePath);
  if (collected.has(normalizedPath)) {
    return;
  }

  collected.add(normalizedPath);

  try {
    let resolvedPath = normalizedPath;
    try {
      resolvedPath = require.resolve(normalizedPath);
    } catch {
      resolvedPath = normalizedPath;
    }

    const module = require.cache[resolvedPath];
    if (!module || !module.children) {
      if (VERBOSE_HOT_RELOAD) {
        console.log("  模块未加载或无项目依赖");
      }
      return;
    }

    const targetExt = isJSCMode ? ".jsc" : ".js";
    const projectChildren = module.children.filter((child) => {
      const childPath = child.filename;
      return (
        childPath &&
        !childPath.includes("node_modules") &&
        !childPath.includes("hotImport") &&
        childPath.endsWith(targetExt)
      );
    });

    if (VERBOSE_HOT_RELOAD) {
      console.log(`  模块依赖数量: ${projectChildren.length}`);
    }

    for (const child of projectChildren) {
      collectFileDependencies(child.filename, collected);
    }
  } catch (error) {
    if (VERBOSE_HOT_RELOAD) {
      console.log(`  收集文件依赖错误: ${(error as Error).message}`);
    }
  }
}

/**
 * 把目标文件及其项目内依赖加入全局 watcher。
 */
function addFileToWatch(modulePath: string): void {
  ensureHotImportRuntimeInitialized();
  const watcher = initGlobalWatcher();
  let targetPath = path.resolve(modulePath);

  if (watchedFiles.has(targetPath)) {
    return;
  }

  if (VERBOSE_HOT_RELOAD) {
    console.log(`添加文件到监听: ${targetPath}`);
  }

  watcher.add(targetPath);
  watchedFiles.add(targetPath);

  try {
    const content = fs.readFileSync(targetPath);
    fileHashes.set(targetPath, crypto.createHash("md5").update(content).digest("hex"));
  } catch {
    if (VERBOSE_HOT_RELOAD) {
      console.log("  无法读取主文件，跳过初始 hash 记录");
    }
  }

  let resolvedPath = targetPath;
  try {
    resolvedPath = require.resolve(targetPath);
  } catch {
    resolvedPath = targetPath;
  }

  if (!require.cache[resolvedPath]) {
    try {
      require(resolvedPath);
      if (VERBOSE_HOT_RELOAD) {
        console.log("  预加载模块以收集依赖");
      }
    } catch (error) {
      if (VERBOSE_HOT_RELOAD) {
        console.log(`  预加载失败: ${(error as Error).message}`);
      }
    }
  }

  const dependencies = new Set<string>();
  collectFileDependencies(resolvedPath, dependencies);

  for (const dependencyPath of dependencies) {
    if (dependencyPath === targetPath || watchedFiles.has(dependencyPath)) {
      continue;
    }

    watcher.add(dependencyPath);
    watchedFiles.add(dependencyPath);

    try {
      const content = fs.readFileSync(dependencyPath);
      fileHashes.set(dependencyPath, crypto.createHash("md5").update(content).digest("hex"));
    } catch {
      if (VERBOSE_HOT_RELOAD) {
        console.log(`  无法读取依赖文件: ${dependencyPath}`);
      }
    }
  }
}

/**
 * 基于 require 的热导入入口，用于 Node 项目的 js/jsc 模块热更新。
 */
function hotImport(modulePath: string) {
  let resolvedImportPath = modulePath;

  if (!path.extname(resolvedImportPath)) {
    resolvedImportPath = resolvedImportPath + (isJSCMode ? ".jsc" : ".js");
  }

  if (resolvedImportPath.startsWith("./") || resolvedImportPath.startsWith("../")) {
    const caller = getCaller();
    if (caller) {
      resolvedImportPath = path.resolve(path.dirname(caller), resolvedImportPath);
    }
  } else if (!path.isAbsolute(resolvedImportPath)) {
    resolvedImportPath = path.resolve(resolvedImportPath);
  }

  resolvedImportPath = path.normalize(resolvedImportPath);

  try {
    let finalResolvedPath = resolvedImportPath;
    try {
      finalResolvedPath = require.resolve(resolvedImportPath);
    } catch {
      finalResolvedPath = resolvedImportPath;
    }

    if (!watchedFiles.has(finalResolvedPath)) {
      addFileToWatch(finalResolvedPath);
    }

    return require(finalResolvedPath);
  } catch (error) {
    console.error(`热更新加载失败 ${resolvedImportPath}:`, error);
    throw error;
  }
}

/**
 * 关闭 watcher 并清理所有运行期状态，避免退出阶段仍触发热更新。
 */
function cleanupWatchers(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }

  if (globalWatcher) {
    void globalWatcher.close();
    globalWatcher = null;
  }

  watchedFiles.clear();
  pendingFiles.clear();
  clearedModules.clear();
  fileHashes.clear();
  fileLastChangeTime.clear();
  runtimeDependencies.clear();
  runtimeInitialized = false;
}

/**
 * 对外暴露的统一导入入口。
 * Node 项目默认走 js/jsc 热导入，只有显式非 js 文件才退回 ESM import。
 */
async function $import<TModule>(importPath: string): Promise<TModule> {
  const caller = getCaller();
  let finalPath = importPath;

  if (finalPath.startsWith("file://")) {
    const { fileURLToPath } = require("url");
    finalPath = fileURLToPath(finalPath);
    importPath = finalPath;
  }

  finalPath = path.normalize(finalPath);

  if (caller) {
    try {
      finalPath = require.resolve(importPath, {
        paths: [path.dirname(caller)],
      });

      if (!runtimeDependencies.has(caller)) {
        runtimeDependencies.set(caller, new Set());
      }
      runtimeDependencies.get(caller)!.add(finalPath);
    } catch {
      if (importPath.startsWith("./") || importPath.startsWith("../")) {
        finalPath = path.resolve(path.dirname(caller), importPath);
      } else if (!path.isAbsolute(importPath)) {
        finalPath = path.resolve(importPath);
      }
    }
  }

  finalPath = path.normalize(finalPath);

  if (isJSCMode) {
    const jscPath = finalPath.endsWith(".js")
      ? `${finalPath.slice(0, -3)}.jsc`
      : !path.extname(finalPath)
        ? `${finalPath}.jsc`
        : null;
    if (jscPath && fs.existsSync(jscPath)) {
      finalPath = jscPath;
    }
  }

  if (!path.extname(finalPath)) {
    finalPath = finalPath + ".js";
  }

  if (isJSCMode || finalPath.endsWith(".js")) {
    return hotImport(finalPath) as TModule;
  }

  const normalizedPath = path.resolve(finalPath);
  const fileUrl = pathToFileURL(normalizedPath).href;
  return await import(/* @vite-ignore */ fileUrl);
}

declare global {
  var importEx: typeof $import | undefined;
}

/**
 * 安装构建产物动态导入依赖的全局入口，并同步 jsc 运行标记。
 * 多个进程入口都可以安全调用；同一进程内重复调用不会重复创建 watcher。
 */
export function initializeHotImportRuntime(): void {
  syncJSCModeEnv();
  if (importRuntimeInstalled && global.importEx === $import) {
    return;
  }

  global.importEx = $import;
  importRuntimeInstalled = true;
}

initializeHotImportRuntime();
