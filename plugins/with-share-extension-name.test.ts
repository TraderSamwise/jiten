// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import plist from "@expo/plist";
import { compileModsAsync } from "expo/config-plugins";
import withShareExtension from "expo-share-extension/plugin/build/index";
import { afterEach, beforeEach, expect, it } from "vitest";

import withShareExtensionName from "./with-share-extension-name";

const TEMPLATE = path.resolve(__dirname, "../node_modules/expo/template.tgz");

let folder: string;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "share-extension-name-"));
  execFileSync("tar", ["-xzf", TEMPLATE, "-C", folder]);
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

it("names the share extension as the share sheet is to show it, and changes nothing else", async () => {
  const projectRoot = path.join(folder, "package");
  const config = () => ({
    name: "jiten",
    slug: "jiten",
    scheme: "jiten",
    version: "1.0.0",
    ios: { bundleIdentifier: "tokyo.jiten.mobile" },
    _internal: { projectRoot },
  });
  const file = path.join(projectRoot, "ios/jitenShareExtension/Info.plist");
  const read = () => plist.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  const options = { projectRoot, platforms: ["ios" as const] };

  await compileModsAsync(withShareExtension(config(), {} as never), options);
  const before = read();
  expect(before.CFBundleDisplayName).not.toBe("Jiten");

  await compileModsAsync(
    withShareExtensionName(withShareExtension(config(), {} as never), "Jiten"),
    options,
  );
  expect(read()).toEqual({ ...before, CFBundleDisplayName: "Jiten" });
});
