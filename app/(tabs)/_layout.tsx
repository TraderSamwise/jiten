import { useEffect, useSyncExternalStore } from "react";
import { Platform, View } from "react-native";
import { Tabs, useRouter } from "expo-router";
import { BottomTabBar } from "@react-navigation/bottom-tabs";
import { useIsFocused } from "@react-navigation/native";
import { useColorScheme } from "nativewind";
import type { LucideIcon } from "lucide-react-native";
import { Search, BookOpen, BookText, GraduationCap, Settings } from "@/lib/icons";
import { useUserDb } from "@/db/user-provider";
import { isClosedUserDbConnectionError } from "@/db/db-errors";
import { hydrateUserStores } from "@/lib/hydrate-user-stores";
import { captureException } from "@/lib/sentry";
import { webHeaderStyle } from "@/lib/navigation";
import { markSessionNavigated } from "@/lib/session-navigation";
import { BackgroundDownloadBanner } from "@/components/BackgroundDownloadBanner";
import { FirstSyncNotice } from "@/components/FirstSyncNotice";
import { LateLibraryNotice } from "@/components/LateLibraryNotice";
import { LostLibraryNotice } from "@/components/LostLibraryNotice";
import { SignedOutNotice } from "@/components/SignedOutNotice";
import { SyncButton } from "@/components/SyncButton";
import { useFeature } from "@/stores/flags";

export { ErrorBoundary } from "@/components/ErrorBoundary";

const isWeb = Platform.OS === "web";

/**
 * On the website the names of the tabs stand beside the signs, but under them where a phone is held
 * upright. Not by `useWindowDimensions()`: its height shrinks when the keyboard opens.
 */
const UPRIGHT = "(max-width: 767.98px) and (orientation: portrait)";
const isUpright = () => isWeb && window.matchMedia(UPRIGHT).matches;
const onTurn = (tell: () => void) => {
  if (!isWeb) return () => {};
  const query = window.matchMedia(UPRIGHT);
  query.addEventListener("change", tell);
  return () => query.removeEventListener("change", tell);
};
/** Of a sign with its name under it. The bar stays as high as it is, as its height counts for every page. */
const SMALL_SIGN = 21;

export default function TabLayout() {
  const userDb = useUserDb();
  const router = useRouter();
  const hasRtk = useFeature("rtk");
  // A start at "/" has expo-router put other tabs below the ones in use.
  const isOnScreen = useIsFocused();

  useEffect(() => {
    if (!userDb) return;
    // On a user switch a slow load of the old database must not land last and
    // leave the previous account's words in the store.
    let current = true;
    hydrateUserStores(userDb).catch((err) => {
      if (!current || isClosedUserDbConnectionError(err)) return;
      console.error("[TabLayout] could not load saved words and lists", err);
      captureException(err, { tags: { type: "store-hydration" } });
    });
    return () => {
      current = false;
    };
    // The lists are others without the course.
  }, [userDb, hasRtk]);

  // Note: the has-navbar body class (web tab bar backdrop) is toggled in
  // AuthGate (_layout.tsx) based on auth state, not here.

  const { colorScheme } = useColorScheme();
  const isDark = colorScheme === "dark";
  const isBelow = useSyncExternalStore(onTurn, isUpright);
  const sign = (Sign: LucideIcon) => {
    const draw = ({ color, size }: { color: string; size: number }) => (
      <Sign color={color} size={isBelow ? SMALL_SIGN : size} />
    );
    return draw;
  };
  const activeTint = isDark ? "#fafafa" : "#18181b";

  return (
    <View style={{ flex: 1 }}>
      <Tabs
        backBehavior="history"
        // At the bottom either way. On the web the tabs are at the top.
        tabBar={(props) => (
          <>
            {!isWeb && <LateLibraryNotice />}
            {!isWeb && <FirstSyncNotice />}
            {!isWeb && <SignedOutNotice />}
            {!isWeb && isOnScreen && <BackgroundDownloadBanner inRow />}
            <BottomTabBar {...props} />
          </>
        )}
        screenListeners={({ navigation }) => ({
          tabPress: (e) => {
            // Switching tabs counts as navigating, so a first visit to the
            // dictionary this way focuses its search (see lib/session-navigation).
            markSessionNavigated();

            // The stack of the open tab goes to its first page by itself, unless a link
            // opened it with another one.
            if (!navigation.isFocused()) return;
            const { routes, index } = navigation.getState();
            const pages = routes[index].state?.routes;
            if (!pages || pages[0].name === "index") return;
            e.preventDefault();
            if (pages.at(-1)!.name !== "index") router.replace(`/${routes[index].name}` as any);
          },
        })}
        screenOptions={{
          tabBarActiveTintColor: activeTint,
          headerShown: true,
          freezeOnBlur: true,
          ...(isWeb
            ? {
                tabBarPosition: "top" as any,
                tabBarStyle: {
                  borderWidth: 1,
                  borderColor: isDark ? "hsl(240,3.7%,15.9%)" : "hsl(240,5.9%,90%)",
                  borderRadius: 12,
                  marginHorizontal: 8,
                  marginTop: 8,
                  marginBottom: 16,
                  paddingTop: isBelow ? 1 : 10,
                  paddingBottom: isBelow ? 1 : 10,
                  overflow: "hidden",
                },
                tabBarLabelPosition: isBelow ? "below-icon" : "beside-icon",
                tabBarIconStyle: isBelow ? { height: SMALL_SIGN } : undefined,
                tabBarLabelStyle: {
                  // Five of them, with the course, have to fit into 320 points.
                  ...(isBelow ? { fontSize: 10, letterSpacing: -0.1 } : { fontSize: 13 }),
                  fontWeight: "500" as const,
                },
              }
            : undefined),
        }}
      >
        <Tabs.Screen
          name="dictionary"
          options={{
            title: "Dictionary",
            headerShown: false,
            tabBarIcon: sign(Search),
          }}
        />
        <Tabs.Screen
          name="lists"
          options={{
            title: "Lists",
            headerShown: false,
            tabBarIcon: sign(BookOpen),
          }}
        />
        <Tabs.Screen
          name="learn"
          options={{
            title: "Learn",
            href: hasRtk ? undefined : null,
            headerShown: false,
            tabBarIcon: sign(GraduationCap),
          }}
        />
        <Tabs.Screen
          name="reader"
          options={{
            title: "Reader",
            headerShown: false,
            tabBarIcon: sign(BookText),
          }}
        />
        <Tabs.Screen
          name="settings"
          options={{
            title: "Settings",
            // As in the other tabs, whose titles iOS draws: its bar does not grow with the text.
            headerTitleAllowFontScaling: Platform.OS !== "ios",
            tabBarIcon: sign(Settings),
            headerStyle: webHeaderStyle,
          }}
        />
      </Tabs>
      {isWeb && <LateLibraryNotice />}
      {isWeb && <FirstSyncNotice />}
      {isWeb && <SignedOutNotice />}
      {isWeb && <LostLibraryNotice />}
      {isWeb && isOnScreen && <BackgroundDownloadBanner inRow />}
      {isWeb && <SyncButton />}
    </View>
  );
}
