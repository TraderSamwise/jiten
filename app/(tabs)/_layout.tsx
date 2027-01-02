import { useEffect } from "react";
import { Platform, View } from "react-native";
import { Tabs, useRouter } from "expo-router";
import { BottomTabBar } from "@react-navigation/bottom-tabs";
import { useIsFocused } from "@react-navigation/native";
import { useColorScheme } from "nativewind";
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
import { SignedOutNotice } from "@/components/SignedOutNotice";
import { SyncButton } from "@/components/SyncButton";
import { useFeature } from "@/stores/flags";

export { ErrorBoundary } from "@/components/ErrorBoundary";

const isWeb = Platform.OS === "web";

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
                  paddingTop: 10,
                  paddingBottom: 10,
                  overflow: "hidden",
                },
                tabBarLabelStyle: {
                  fontSize: 13,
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
            tabBarIcon: ({ color, size }) => <Search color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="lists"
          options={{
            title: "Lists",
            headerShown: false,
            tabBarIcon: ({ color, size }) => <BookOpen color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="learn"
          options={{
            title: "Learn",
            href: hasRtk ? undefined : null,
            headerShown: false,
            tabBarIcon: ({ color, size }) => <GraduationCap color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="reader"
          options={{
            title: "Reader",
            headerShown: false,
            tabBarIcon: ({ color, size }) => <BookText color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="settings"
          options={{
            title: "Settings",
            tabBarIcon: ({ color, size }) => <Settings color={color} size={size} />,
            headerStyle: webHeaderStyle,
          }}
        />
      </Tabs>
      {isWeb && <LateLibraryNotice />}
      {isWeb && <FirstSyncNotice />}
      {isWeb && <SignedOutNotice />}
      {isWeb && isOnScreen && <BackgroundDownloadBanner inRow />}
      {isWeb && <SyncButton />}
    </View>
  );
}
