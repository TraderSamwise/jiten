const fs = require("node:fs");
const path = require("node:path");
const plist = require("@expo/plist").default;
const { withFinalizedMod } = require("expo/config-plugins");
const { getShareExtensionName } = require("expo-share-extension/plugin/build/index");

/**
 * What the share sheet calls the app. `expo-share-extension` has no option for it, and writes
 * "jitenShareExtension Share Extension". Last of all, so that its file is there.
 */
module.exports = function withShareExtensionName(config, name) {
  return withFinalizedMod(config, [
    "ios",
    (config) => {
      const { platformProjectRoot } = config.modRequest;
      const file = path.join(platformProjectRoot, getShareExtensionName(config), "Info.plist");
      const info = plist.parse(fs.readFileSync(file, "utf8"));
      fs.writeFileSync(file, plist.build({ ...info, CFBundleDisplayName: name }));
      return config;
    },
  ]);
};
