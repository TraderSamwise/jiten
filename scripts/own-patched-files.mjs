#!/usr/bin/env node
// Runs before patch-package, which writes into the files it patches. In a checkout whose
// node_modules was made with hard links ("cp -al"), other checkouts have the same files.
// So each file that a patch names gets a copy of its own first.
import fs from "node:fs";
import path from "node:path";

const named = fs
  .readdirSync("patches")
  .filter((name) => name.endsWith(".patch"))
  .flatMap((name) => [
    ...fs.readFileSync(path.join("patches", name), "utf8").matchAll(/^diff --git a\/(.+) b\/\1$/gm),
  ])
  .map(([, file]) => file);

for (const file of named) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink === 1) continue; // One that is not there is made by its patch.
  const copy = `${file}.own-${process.pid}`;
  fs.copyFileSync(file, copy);
  fs.renameSync(copy, file);
}
