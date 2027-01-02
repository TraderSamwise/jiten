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
  // The text of the error that stopped the app before, sent with it. In our own reports the stack
  // of a crash, see lib/native-crashes.ts.
  "CrashData",
  "OtherDiagnosticData", // Error reports, on phones from build 27 on.
];

/** A list that somebody exported, in a file that ends in .jiten. */
const LIST_TYPE = "tokyo.jiten.list";
const LIST_MIME = "application/vnd.jiten.list+json";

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
        // Files that other apps can open with Jiten, see lib/incoming-file.ts. It gets a copy.
        LSSupportsOpeningDocumentsInPlace: false,
        CFBundleDocumentTypes: [
          {
            CFBundleTypeName: "Jiten list",
            CFBundleTypeRole: "Viewer",
            LSHandlerRank: "Owner",
            LSItemContentTypes: [LIST_TYPE],
          },
          {
            CFBundleTypeName: "Text",
            CFBundleTypeRole: "Viewer",
            // Offered, but never what a text opens with by itself.
            LSHandlerRank: "Alternate",
            LSItemContentTypes: ["public.plain-text"],
          },
        ],
        UTExportedTypeDeclarations: [
          {
            UTTypeIdentifier: LIST_TYPE,
            UTTypeDescription: "Jiten list",
            UTTypeConformsTo: ["public.json"],
            UTTypeTagSpecification: {
              "public.filename-extension": ["jiten"],
              "public.mime-type": [LIST_MIME],
            },
          },
        ],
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
      // They come in with Expo's template and with packages, and nothing here needs them: files go
      // through Android's own picker and share sheet, no sound plays once the app is closed, and no
      // sign-in asks for a fingerprint.
      blockedPermissions: [
        "READ_EXTERNAL_STORAGE",
        "WRITE_EXTERNAL_STORAGE",
        "SYSTEM_ALERT_WINDOW",
        "FOREGROUND_SERVICE",
        "FOREGROUND_SERVICE_MEDIA_PLAYBACK",
        "USE_BIOMETRIC",
        "USE_FINGERPRINT",
      ].map((name) => `android.permission.${name}`),
      // Each by itself, as Android mixes what stands in one filter.
      intentFilters: ["text/plain", LIST_MIME].map((mimeType) => ({
        action: "VIEW",
        category: ["DEFAULT"],
        data: [{ scheme: "content", mimeType }],
      })),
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
            "crash-reports",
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
