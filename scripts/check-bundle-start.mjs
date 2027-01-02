/**
 * Loads the exported bundles of the website and of the phones, once for each page, as if that were
 * the first to be opened. It fails if anything throws meanwhile, and if a module reads something
 * of another one before that has a value. That happens where modules import each other and use at
 * once what they import. A browser throws then, and the website stays blank. Hermes and Vitest
 * give `undefined` without a word.
 *
 *   expo export -p web -p ios --no-minify --no-bytecode --output-dir <dir>
 *   node scripts/check-bundle-start.mjs <dir>
 *
 * What a phone has of its own, or a browser, are stand-ins. Not seen: what only Android does, what
 * loads later (the web workers, a dynamic import), what fails only as React draws it or in a
 * promise, and on phones a function that reads early for the very module that is loading, which
 * the website's bundle shows.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { JSDOM, VirtualConsole } from "jsdom";

/** Packages of the phones that refuse to load without their native part. Nothing else may throw. */
const NEEDS_PHONE = [
  /^\[Worklets\] Native part of Worklets/,
  /^\[Reanimated\] Native part of Reanimated/,
  /^OPSqlite native object is not available/,
];

/** Where a stand-in is not enough: the settings of the app are read as it loads. */
const MODULES = {
  ExponentConstants: { manifest: "{}" },
  // Without these the app goes by the settings above.
  EXDevLauncher: null,
  EXUpdates: null,
  ExpoUpdates: null,
};

const LAYOUTS = ["./_layout.tsx", "./(tabs)/_layout.tsx"];

/** Is whatever it is taken for, and has everything. */
function standIn(name) {
  const own = function () {
    return standIn(`${name}()`);
  };
  return new Proxy(own, {
    get(target, key) {
      if (key === Symbol.toPrimitive) return (hint) => (hint === "number" ? 1 : name);
      if (["then", "$$typeof", "__esModule", Symbol.iterator].includes(key)) return undefined;
      if (key === "prototype") return target.prototype;
      if (key === "length") return 0;
      if (key === "toString") return () => name;
      if (key === "getColorScheme") return () => "light";
      return standIn(`${name}.${String(key)}`);
    },
    has: () => true,
    construct: () => standIn(`new ${name}`),
  });
}

/** What the native side puts there before the bundle runs. */
function phone() {
  const quiet = Object.fromEntries(
    ["log", "warn", "error", "info", "debug", "trace", "group", "groupEnd"].map((name) => [
      name,
      () => {},
    ]),
  );
  class EventEmitter {
    addListener = () => ({ remove() {} });
    removeListener() {}
    removeAllListeners() {}
    emit() {}
  }
  class Native extends EventEmitter {}
  const context = vm.createContext({
    console: quiet,
    performance: { now: () => Date.now(), mark() {}, measure() {} },
    nativePerformanceNow: () => Date.now(),
    nativeLoggingHook() {},
    __turboModuleProxy: (name) => (name in MODULES ? MODULES[name] : standIn(name)),
    nativeModuleProxy: new Proxy(
      {},
      { get: (_, name) => (name in MODULES ? MODULES[name] : standIn(String(name))) },
    ),
    nativeFabricUIManager: standIn("fabric"),
    RN$registerCallableModule() {},
    RN$Bridgeless: true,
    expo: {
      ...{ EventEmitter, NativeModule: Native, SharedObject: Native, SharedRef: Native },
      modules: new Proxy(
        {},
        { get: (_, name) => (name in MODULES ? MODULES[name] : standIn(`expo.${String(name)}`)) },
      ),
      uuidv4: () => "0",
      uuidv5: () => "0",
      getViewConfig: () => ({ validAttributes: {}, directEventTypes: {} }),
    },
  });
  for (const timer of ["setTimeout", "setInterval", "setImmediate"]) context[timer] = () => 1;
  for (const timer of ["clearTimeout", "clearInterval", "clearImmediate"])
    context[timer] = () => {};
  context.queueMicrotask = () => {};
  return {
    context,
    run: (script) => script.runInContext(context),
    mayThrow: NEEDS_PHONE,
  };
}

function browser() {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: "https://jiten.test/",
    runScripts: "outside-only",
    virtualConsole: new VirtualConsole(),
  });
  const { window } = dom;
  const observer = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(window, {
    CSSFontFaceRule: class {},
    ResizeObserver: observer,
    IntersectionObserver: observer,
    matchMedia: () => ({
      ...{ matches: false, addListener() {}, removeListener() {} },
      ...{ addEventListener() {}, removeEventListener() {} },
    }),
    // Only the loading counts here. Nothing is to go on afterwards.
    setTimeout: () => 1,
    setInterval: () => 1,
    requestAnimationFrame: () => 1,
    queueMicrotask: () => {},
    fetch: () => new Promise(() => {}),
  });
  return { context: window, run: (script) => script.runInContext(dom.getInternalVMContext()) };
}

const isTooEarly = (err) => /before initialization/.test(String(err?.message));

/** Runs a bundle with an eye on its modules, and then loads the layouts and this page. */
function load(scripts, { context, run, mayThrow = [] }, page) {
  /** What is wrong, each thing once. */
  const faults = new Set();
  const loading = [];
  const nameOf = (id) => {
    const names = Object.keys(modules.get(id) ?? {}).slice(0, 4);
    return `module ${id} {${names.join(", ")}}`;
  };
  const modules = new Map();
  const early = [];
  let pages;

  // Metro defines its functions first, and then each module with `__d`.
  let define;
  Object.defineProperty(context, "__d", {
    configurable: true,
    get: () => define,
    set(real) {
      define = (factory, id, dependencies) => {
        if (/["']\.\/_layout\.tsx["']/.test(factory)) pages ??= id;
        const watched = function (global, require, importDefault, importAll, module, exports, map) {
          loading.push(id);
          const plain = module.exports;
          modules.set(id, plain);
          let isDone = false;
          const proxy = new Proxy(plain, {
            get(target, key) {
              let value;
              let error;
              try {
                value = target[key];
              } catch (err) {
                if (!isTooEarly(err)) throw err;
                error = err;
              }
              // Metro itself asks for these, to tell what kind of module it is.
              const isMeant = typeof key === "string" && !["__esModule", "$$typeof"].includes(key);
              const by = loading.at(-1);
              if (error || (value === undefined && isMeant && !isDone && by !== id))
                early.push({ key, of: id, by });
              return value;
            },
          });
          module.exports = proxy;
          try {
            factory.call(this, global, require, importDefault, importAll, module, proxy, map);
            if (module.exports !== proxy) modules.set(id, module.exports);
          } catch (err) {
            const message = String(err?.message ?? err).split("\n")[0];
            if (!mayThrow.some((known) => known.test(message)))
              faults.add(`${nameOf(id)} threw: ${message}`);
            const missing = standIn(`module ${id}`);
            module.exports = new Proxy(plain, {
              get: (target, key) => target[key] ?? (key === "__esModule" ? true : missing[key]),
            });
          } finally {
            loading.pop();
            isDone = true;
          }
        };
        return real(watched, id, dependencies);
      };
    },
  });

  for (const script of scripts) run(script);
  if (pages === undefined) throw new Error("There is no module with the pages of the app.");
  const routes = context.__r(pages);
  for (const name of page ? [...LAYOUTS, page] : LAYOUTS)
    if (!routes(name).default) faults.add(`${name} has no page`);
  for (const { key, of, by } of early)
    faults.add(`${String(key)} of ${nameOf(of)} is read too early, by ${nameOf(by)}`);
  return {
    faults,
    pages: routes.keys().filter((name) => /\.tsx$/.test(name) && !LAYOUTS.includes(name)),
  };
}

/** What is loaded at the start, in this order. */
function findScripts(dir, platform) {
  if (platform === "web") {
    // Metro takes out what several of the parts that load later have in common.
    const page = fs.readFileSync(path.join(dir, "index.html"), "utf8");
    const scripts = [...page.matchAll(/<script[^>]* src="\/([^"]+)"/g)].map(([, src]) => src);
    if (scripts.length === 0) throw new Error(`The page in ${dir} names no script.`);
    return scripts.map((src) => path.join(dir, src));
  }
  const folder = path.join(dir, "_expo", "static", "js", platform);
  const names = fs.readdirSync(folder).filter((name) => /^entry-.*\.js$/.test(name));
  if (names.length !== 1) throw new Error(`There are ${names.length} bundles in ${folder}, not 1.`);
  return [path.join(folder, names[0])];
}

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("Which export? node scripts/check-bundle-start.mjs <dir>");
let isFine = true;
for (const [platform, makeWorld] of [
  ["web", browser],
  ["ios", phone],
]) {
  const scripts = findScripts(dir, platform).map(
    (file) => new vm.Script(fs.readFileSync(file, "utf8"), { filename: file }),
  );
  const { faults, pages } = load(scripts, makeWorld());
  for (const page of pages)
    for (const fault of load(scripts, makeWorld(), page).faults) faults.add(fault);
  console.log(`${platform}: ${pages.length} pages opened first, ${faults.size} faults`);
  for (const fault of faults) console.log(`  ${fault}`);
  if (faults.size > 0) isFine = false;
}
// Something of the app can still wait for an answer.
process.exit(isFine ? 0 : 1);
