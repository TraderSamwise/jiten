/**
 * Loads the exported bundles of the website and of the phones as the app does, page by page, and
 * fails if a module reads something of another one before that has a value. It happens where
 * modules import each other and use at once what they import. A browser throws then, and the
 * website stays blank. Hermes and Vitest give `undefined` without a word.
 *
 *   expo export -p web -p ios --no-minify --no-bytecode --output-dir <dir>
 *   node scripts/check-bundle-start.mjs <dir>
 *
 * What a phone has of its own, or a browser, are stand-ins. Packages that need more throw as they
 * load and get one too, so only what the app's pages throw counts.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { JSDOM, VirtualConsole } from "jsdom";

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
    __turboModuleProxy: standIn,
    nativeModuleProxy: new Proxy({}, { get: (_, name) => standIn(String(name)) }),
    nativeFabricUIManager: standIn("fabric"),
    RN$Bridgeless: true,
    expo: {
      ...{ EventEmitter, NativeModule: Native, SharedObject: Native, SharedRef: Native },
      modules: new Proxy({}, { get: (_, name) => standIn(`expo.${String(name)}`) }),
      uuidv4: () => "0",
      uuidv5: () => "0",
      getViewConfig: () => ({ validAttributes: {}, directEventTypes: {} }),
    },
  });
  for (const timer of ["setTimeout", "setInterval", "setImmediate"]) context[timer] = () => 1;
  for (const timer of ["clearTimeout", "clearInterval", "clearImmediate"])
    context[timer] = () => {};
  context.queueMicrotask = () => {};
  return { context, run: (code, filename) => vm.runInContext(code, context, { filename }) };
}

function browser() {
  const { window } = new JSDOM('<!doctype html><div id="root"></div>', {
    url: "https://jiten.test/",
    runScripts: "outside-only",
    virtualConsole: new VirtualConsole(),
  });
  const observer = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(window, {
    CSSFontFaceRule: class {},
    ResizeObserver: observer,
    IntersectionObserver: observer,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    // Only the loading counts here. Nothing is to go on afterwards.
    setTimeout: () => 1,
    setInterval: () => 1,
    requestAnimationFrame: () => 1,
    queueMicrotask: () => {},
    fetch: () => new Promise(() => {}),
  });
  const context = window;
  return {
    context,
    run: (code) => window.eval(code),
  };
}

const isTooEarly = (err) => /before initialization/.test(String(err?.message));

/** Runs a bundle with an eye on what its modules read of each other, and then every page. */
function load(file, { context, run }, inOrder) {
  const early = new Map();
  const loading = [];
  const names = new Map();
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
              // Metro itself asks for the first two, to tell what kind of module it is.
              const isMeant = typeof key === "string" && !["__esModule", "$$typeof"].includes(key);
              const isOwn = loading.at(-1) === id;
              if (error || (value === undefined && isMeant && !isDone && !isOwn))
                early.set(`${String(key)} of ${id} read by ${loading.at(-1)}`, {
                  key: String(key),
                  of: id,
                  by: loading.at(-1),
                });
              return value;
            },
          });
          module.exports = proxy;
          try {
            factory.call(this, global, require, importDefault, importAll, module, proxy, map);
          } catch (err) {
            if (!names.has(id)) names.set(id, String(err?.message).split("\n")[0]);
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

  run(fs.readFileSync(file, "utf8"), file);
  if (pages === undefined) throw new Error("There is no module with the pages of the app.");
  const routes = context.__r(pages);
  const files = routes.keys().filter((name) => /\.tsx$/.test(name) && !LAYOUTS.includes(name));
  const failed = [];
  for (const name of [...LAYOUTS, ...inOrder(files)]) {
    try {
      if (!routes(name).default) failed.push(`${name} has no page`);
    } catch (err) {
      failed.push(`${name}: ${err?.message}`);
    }
  }
  return { early: [...early.values()], failed, pages: LAYOUTS.length + files.length, threw: names };
}

/** The names that a module exports, to tell which one it is. */
function describe(context, id) {
  try {
    return `module ${id} {${Object.keys(context.__r(id)).slice(0, 4).join(", ")}}`;
  } catch {
    return `module ${id}`;
  }
}

const findBundles = (dir, platform) =>
  fs
    .readdirSync(path.join(dir, "_expo", "static", "js", platform))
    .filter((name) => /^entry-.*\.js$/.test(name))
    .map((name) => path.join(dir, "_expo", "static", "js", platform, name));

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("Which export? node scripts/check-bundle-start.mjs <dir>");
let isFine = true;
for (const [platform, makeWorld] of [
  ["web", browser],
  ["ios", phone],
]) {
  const [file] = findBundles(dir, platform);
  if (!file) throw new Error(`There is no bundle for ${platform} in ${dir}.`);
  // A page opened by its address comes before those that are mostly seen first.
  for (const [order, inOrder] of [
    ["first to last", (files) => files],
    ["last to first", (files) => files.toReversed()],
  ]) {
    const world = makeWorld();
    const { early, failed, pages, threw } = load(file, world, inOrder);
    console.log(
      `${platform}, ${order}: ${pages} pages, ${failed.length} failed, ${early.length} values read too early, ${threw.size} modules with a stand-in`,
    );
    for (const { key, of, by } of early)
      console.log(
        `  ${key} of ${describe(world.context, of)}, read by ${describe(world.context, by)}`,
      );
    for (const failure of failed) console.log(`  ${failure}`);
    if (process.env.VERBOSE) for (const [id, why] of threw) console.log(`  (${id}: ${why})`);
    if (early.length > 0 || failed.length > 0) isFine = false;
  }
}
// Something of the app can still wait for an answer.
process.exit(isFine ? 0 : 1);
