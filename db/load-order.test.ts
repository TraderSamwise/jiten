/**
 * Modules that import each other, and use at once what they import, only work in some orders. The
 * app's bundle can begin with any of them. Vitest gives `undefined` for what has no value yet,
 * where a browser throws, so they are built and run here as modules are in a browser.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "vite";
import { afterAll, beforeAll, it } from "vitest";
import config from "../vitest.config";

const ROOT = path.resolve(__dirname, "..");
/** The modules that import each other around the lists, and those that lead into them. */
const FIRST = [
  "db/built-in-lists",
  "db/cleared-history",
  "db/data-owner",
  "db/lost-cloud",
  "db/receipts",
  "db/missing-cards",
  "db/moved-cards",
  "db/new-words",
  "db/simple-queue",
  "db/sync-compare",
  "db/sync-engine",
  "db/sync-helpers",
  "db/sync-local",
  "db/sync-schema",
  "lib/doubled-words",
  "lib/list-scope",
  "lib/rtk-graduate",
  "lib/rtk-review",
  "lib/seed-default-lists",
  "lib/smart-review",
  "lib/studied-words",
  "lib/study-place",
  "stores/lists",
];

let out: string;
beforeAll(async () => {
  // Within the project, where the packages are found.
  out = fs.mkdtempSync(path.join(ROOT, "node_modules", ".load-order-"));
  await build({
    root: ROOT,
    configFile: false,
    logLevel: "error",
    resolve: (config as { resolve: object }).resolve,
    define: { __DEV__: "false" },
    build: {
      ssr: true,
      outDir: out,
      minify: false,
      rollupOptions: {
        input: FIRST.map((name) => path.join(ROOT, `${name}.ts`)),
        treeshake: false,
        output: {
          format: "es",
          preserveModules: true,
          preserveModulesRoot: ROOT,
          entryFileNames: "[name].mjs",
        },
      },
    },
  });
});
afterAll(() => fs.rmSync(out, { recursive: true, force: true }));

it.each(FIRST)("%s can be the first to load", async (name) => {
  await promisify(execFile)(process.execPath, [path.join(out, `${name}.mjs`)], {
    cwd: os.tmpdir(),
  });
});
