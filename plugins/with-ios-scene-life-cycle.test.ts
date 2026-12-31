// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import plist from "@expo/plist";
import { compileModsAsync, IOSConfig } from "expo/config-plugins";
import { afterEach, beforeEach, expect, it } from "vitest";

import withIosSceneLifeCycle from "./with-ios-scene-life-cycle";

// The project that `expo prebuild` starts from, as it comes with the installed Expo.
const TEMPLATE = path.resolve(__dirname, "../node_modules/expo/template.tgz");

let folder: string;
let projectRoot: string;
const inApp = (file: string) => path.join(projectRoot, "ios/HelloWorld", file);
const read = (file: string) => fs.readFileSync(inApp(file), "utf8");

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "scene-life-cycle-"));
  execFileSync("tar", ["-xzf", TEMPLATE, "-C", folder]);
  projectRoot = path.join(folder, "package");
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

const prebuild = () =>
  compileModsAsync(
    withIosSceneLifeCycle({
      name: "jiten",
      slug: "jiten",
      ios: { bundleIdentifier: "tokyo.jiten.mobile" },
      _internal: { projectRoot },
    }),
    { projectRoot, platforms: ["ios"] },
  );

const compiledFiles = () => {
  const project = IOSConfig.XcodeUtils.getPbxproj(projectRoot);
  const app = project.getFirstTarget().uuid;
  return project
    .pbxSourcesBuildPhaseObj(app)
    .files.map(({ comment }: { comment: string }) => comment)
    .filter((comment: string) => comment.startsWith("SceneDelegate.swift"));
};

it("lets a scene own the window, also when run over its own result", async () => {
  expect(read("AppDelegate.swift")).toContain("UIWindow(frame:");

  for (let run = 0; run < 2; run++) {
    await prebuild();

    const appDelegate = read("AppDelegate.swift");
    expect(appDelegate).not.toContain("UIWindow(frame:");
    expect(appDelegate).not.toContain("startReactNative(");
    // What SceneDelegate.swift takes from it.
    expect(appDelegate).toContain("var window: UIWindow?");
    expect(appDelegate).toContain("reactNativeFactory = factory");
    expect(appDelegate).toContain("RCTLinkingManager.application(app, open: url");

    // As in the template of Expo SDK 58. iOS passes over a misspelt key, and stops the app.
    expect(plist.parse(read("Info.plist")).UIApplicationSceneManifest).toEqual({
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: "Default Configuration",
            UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate",
          },
        ],
      },
    });
    expect(read("SceneDelegate.swift")).toMatch(/^class SceneDelegate: .*UIWindowSceneDelegate/m);
    expect(read("SceneDelegate.swift")).toContain("factory.startReactNative(");
    expect(compiledFiles()).toHaveLength(1);
  }
});

it("stops the build if Expo's app delegate starts React Native in another way", async () => {
  fs.writeFileSync(
    inApp("AppDelegate.swift"),
    read("AppDelegate.swift").replace("UIScreen.main.bounds", ".zero"),
  );

  await expect(prebuild()).rejects.toThrow("does not start React Native as in Expo SDK 54");
});
