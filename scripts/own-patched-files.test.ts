import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const FILE = "node_modules/a-package/lib/index.js";
const PATCH = `diff --git a/${FILE} b/${FILE}
index 0000000..1111111 100755
--- a/${FILE}
+++ b/${FILE}
@@ -1,2 +1,2 @@
 // the same line
-module.exports = "as published";
+module.exports = "patched";
diff --git a/node_modules/a-package/lib/added.js b/node_modules/a-package/lib/added.js
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/node_modules/a-package/lib/added.js
@@ -0,0 +1 @@
+module.exports = "added";
`;

let folder: string;
const at = (checkout: string, file = FILE) => path.join(folder, checkout, file);
const read = (checkout: string) => fs.readFileSync(at(checkout), "utf8");

/** What `postinstall` does before the web views are built. */
function install(checkout: string) {
  const cwd = path.join(folder, checkout);
  const { postinstall } = JSON.parse(
    fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
  ).scripts;
  const [own, patch] = postinstall.split(" && ");
  expect([own, patch]).toEqual(["node scripts/own-patched-files.mjs", "patch-package"]);
  for (const script of [own.split(" ")[1], "node_modules/patch-package/index.js"])
    execFileSync(process.execPath, [path.join(ROOT, script)], { cwd, stdio: "pipe" });
}

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "own-patched-files-"));
  const published = '// the same line\nmodule.exports = "as published";\n';
  for (const checkout of ["one", "other"]) {
    fs.mkdirSync(path.dirname(at(checkout)), { recursive: true });
    fs.mkdirSync(at(checkout, "patches"));
    fs.writeFileSync(at(checkout, "patches/a-package+1.0.0.patch"), PATCH);
    fs.writeFileSync(at(checkout, "package.json"), "{}");
    fs.writeFileSync(at(checkout, "yarn.lock"), "");
  }
  fs.writeFileSync(at("one"), published, { mode: 0o755 });
  const info = JSON.stringify({ name: "a-package", version: "1.0.0" });
  fs.writeFileSync(at("one", "node_modules/a-package/package.json"), info);
  for (const file of [FILE, "node_modules/a-package/package.json"])
    fs.linkSync(at("one", file), at("other", file));
});
afterEach(() => fs.rmSync(folder, { recursive: true }));

it("leaves the files of a checkout alone that shares them by hard links", () => {
  const what = ({ ino, mtimeMs, mode }: fs.Stats) => ({ ino, mtimeMs, mode });
  const before = what(fs.statSync(at("other")));
  install("one");
  expect(read("one")).toContain('"patched"');
  expect(read("other")).toContain('"as published"');
  expect(what(fs.statSync(at("other")))).toEqual(before);
  expect(fs.statSync(at("one")).mode).toBe(before.mode);
  expect(fs.readdirSync(path.dirname(at("one"))).sort()).toEqual(["added.js", "index.js"]);
});

it("changes nothing when it runs again, and patches the other on its own", () => {
  install("one");
  const { ino } = fs.statSync(at("one"));
  install("one");
  expect(fs.statSync(at("one")).ino).toBe(ino);
  install("other");
  expect(read("other")).toBe(read("one"));
});
