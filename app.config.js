const { APP_VERSION } = require("./lib/version.ts");

/**
 * What leaves an iPhone and is kept, by us or by a service, as `public/privacy.html` says it. It
 * comes with the native build, so it has to name what a later update over the air is to send too.
 * App Store Connect asks the same.
 */
const LINKED_DATA = [
  "EmailAddress",
  "Name", // From Google, once sign-in with it is switched on.
  "UserID",
  "CoarseLocation", // The city of a sign-in, which Clerk works out from the internet address.
  "OtherUserContent", // Lists, notes, saved books and articles, and what the AI is asked.
  "ProductInteraction", // Study progress, practice sessions, places in books.
  "OtherUsageData", // How many requests an account made.
  "OtherDataTypes", // The internet address, the kind of device and the browser of a sign-in.
];
const UNLINKED_DATA = [
  "DeviceID", // The number of the installation, which expo-updates sends to ask for an update.
  "CrashData", // Sent with it: the text of the error that stopped the app before.
  "OtherDiagnosticData", // Error reports, on phones from build 27 on.
];

const collected = (isLinked) => (type) => ({
  NSPrivacyCollectedDataType: `NSPrivacyCollectedDataType${type}`,
  NSPrivacyCollectedDataTypeLinked: isLinked,
  NSPrivacyCollectedDataTypeTracking: false,
  NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
});

module.exports = {
  expo: {
    name: "jiten",
    slug: "jiten",
    version: APP_VERSION.version || "1.0.0",
    orientation: "portrait",
    icon: "./assets/images/icon.png",
    scheme: "jiten",
    userInterfaceStyle: "automatic",
    newArchEnabled: true,
    ios: {
      supportsTablet: true,
      bundleIdentifier: "tokyo.jiten.mobile",
      buildNumber: String(APP_VERSION.buildNumber),
      infoPlist: {
        AppGroup: "group.tokyo.jiten.mobile",
        AppGroupIdentifier: "group.tokyo.jiten.mobile",
        ITSAppUsesNonExemptEncryption: false,
        // Never shown, as nothing asks for them. Apple refuses an upload without it, since
        // expo-file-system has code that can read them.
        NSPhotoLibraryUsageDescription:
          "Jiten does not use your photos. A component it is built with can read files from them.",
        LSApplicationQueriesSchemes: [
          "midori",
          "shirabelookup",
          "dakanji",
          "imiwa",
          "googletranslate",
          "claude",
          "chatgpt",
        ],
      },
      privacyManifests: {
        NSPrivacyTracking: false,
        NSPrivacyTrackingDomains: [],
        NSPrivacyCollectedDataTypes: [
          ...LINKED_DATA.map(collected(true)),
          ...UNLINKED_DATA.map(collected(false)),
        ],
      },
    },
    android: {
      package: "tokyo.jiten.mobile",
      adaptiveIcon: {
        foregroundImage: "./assets/images/adaptive-icon.png",
        backgroundColor: "#4c3aa8",
      },
      versionCode: APP_VERSION.buildNumber,
      edgeToEdgeEnabled: true,
      predictiveBackGestureEnabled: false,
    },
    web: {
      bundler: "metro",
      output: "single",
      favicon: "./assets/images/favicon.png",
    },
    runtimeVersion: `${APP_VERSION.version}-${APP_VERSION.buildNumber}`,
    updates: {
      url: "https://u.expo.dev/cfa88854-7b95-457e-a330-fd7a1ea55da1",
      enabled: true,
      checkAutomatically: "ON_LOAD",
      fallbackToCacheTimeout: 5000,
    },
    plugins: [
      "expo-router",
      "expo-updates",
      "expo-apple-authentication",
      "./plugins/with-pod-deployment-target",
      "./plugins/with-ios-scene-life-cycle",
      [
        "expo-splash-screen",
        {
          image: "./assets/images/splash-icon.png",
          imageWidth: 200,
          resizeMode: "contain",
          backgroundColor: "#f4efe4",
          dark: {
            image: "./assets/images/splash-icon-dark.png",
            backgroundColor: "#14110c",
          },
        },
      ],
      [
        "@jamsch/expo-speech-recognition",
        {
          microphonePermission:
            "Allow $(PRODUCT_NAME) to use the microphone for voice-controlled flashcards.",
          speechRecognitionPermission:
            "Allow $(PRODUCT_NAME) to use speech recognition for voice-controlled flashcards.",
        },
      ],
      [
        "expo-share-extension",
        {
          preprocessingFile: "./lib/share-extension/preprocessing.js",
          excludedPackages: [
            "expo-apple-authentication",
            "expo-dev-client",
            "expo-splash-screen",
            "expo-updates",
            "@jamsch/expo-speech-recognition",
          ],
        },
      ],
    ],
    experiments: {
      typedRoutes: true,
    },
    extra: {
      // The page `/_sitemap` would name every page, also those that a flag hides.
      router: { sitemap: false },
      eas: {
        projectId: "cfa88854-7b95-457e-a330-fd7a1ea55da1",
      },
    },
    owner: "tradersamwise",
  },
};
