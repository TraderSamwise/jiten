import { useFonts } from "expo-font";
import { Stack, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import React, { useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { useColorScheme } from "nativewind";
import { ThemeProvider, DarkTheme, DefaultTheme } from "@react-navigation/native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { ReducedMotionConfig, ReduceMotion } from "react-native-reanimated";
import { AuthProvider, useAuth, useIsAccountConfirmed } from "@/lib/auth";
import { useAccountFlags } from "@/hooks/useAccountFlags";
import { DatabaseProvider } from "@/db/provider";
import { DictDownloadGate } from "@/components/DictDownloadGate";
import { BrowserHistory } from "@/components/BrowserHistory";
import { BackgroundDownloadBanner } from "@/components/BackgroundDownloadBanner";
import { UserDatabaseProvider } from "@/db/user-provider";
import { SyncProvider, useSync, type SyncChoice } from "@/db/sync-provider";
import { SyncChoiceModal } from "@/components/SyncChoiceModal";
import { AiConsent } from "@/components/AiConsent";
import { AssociationBackfill } from "@/components/AssociationBackfill";
import { GlobalErrorHandler } from "@/components/GlobalErrorHandler";
import { KeyboardDismissView } from "@/components/KeyboardDismissView";
import { setRecoverySignedIn } from "@/components/DbRecoveryScreen";
import { useThemeEffect } from "@/lib/theme-effect";
import { confirm } from "@/lib/confirm";
import { initSentry, setSentryUser, captureException } from "@/lib/sentry";

import "../global.css";

export { ErrorBoundary } from "@/components/ErrorBoundary";

export const unstable_settings = {
  initialRouteName: "(tabs)",
};

SplashScreen.preventAutoHideAsync();
initSentry();

function ReconciliationCheck() {
  const { needsReconciliation, hasUnsentChanges, switchError, resolveReconciliation } = useSync();
  const prompted = useRef(false);

  useEffect(() => {
    if (!needsReconciliation || prompted.current) return;
    prompted.current = true;

    const question = hasUnsentChanges
      ? "This device has data from a different account, and some of its changes may not have been uploaded. If you continue, they will be lost. To keep them, cancel and sign in to that account again so it can sync, or cancel and export your data in Settings first. Continue?"
      : "This device has data from a different account. Signing in will replace local data with your cloud data. To keep a copy, cancel and export your data in Settings first. Continue?";
    // One dialog for both: on Android a second one would close the first.
    confirm("Different account", switchError ? `${switchError}\n\n${question}` : question).then(
      (proceed) => {
        resolveReconciliation(proceed);
        prompted.current = false;
      },
    );
  }, [needsReconciliation, hasUnsentChanges, switchError, resolveReconciliation]);

  return null;
}

function FirstSyncCheck() {
  const { needsFirstSyncChoice, switchError, resolveFirstSyncChoice } = useSync();

  // A new account's cloud is empty, so one wrong tap could take all there is.
  const choose = async (choice: SyncChoice) => {
    const isSure =
      choice === "merge" ||
      (await confirm(
        "Delete the data on this device?",
        "All lists, cards, books and notes on this device are deleted, and only what is in your cloud account is left. If the account is new, that is nothing.",
      ));
    if (isSure) resolveFirstSyncChoice(choice);
    return isSure;
  };

  return (
    <SyncChoiceModal
      visible={needsFirstSyncChoice}
      onChoice={choose}
      description={switchError ? `${switchError}\n\nPlease choose again.` : undefined}
    />
  );
}

function useOnAuthScreen(): boolean {
  const [page] = useSegments();
  return page === "sign-in" || page === "sign-up" || page === "sso-callback";
}

/**
 * Sends signed-in users on from the auth screens. Beside the pages, so not before they are
 * there: until then expo-router would mount the whole app anew, and load every database twice.
 */
function LeaveAuthScreen() {
  const { isSignedIn, isLoaded } = useAuth();
  const onAuthScreen = useOnAuthScreen();
  const router = useRouter();

  useEffect(() => {
    if (isLoaded && isSignedIn && onAuthScreen) router.replace("/dictionary");
  }, [isSignedIn, isLoaded, onAuthScreen]);

  return null;
}

function AppShell({ children }: { children: React.ReactNode }) {
  const { isSignedIn, isLoaded, userId, signOut, getToken } = useAuth();
  const isAccountConfirmed = useIsAccountConfirmed();
  const areFlagsKnown = useAccountFlags();
  const onAuthScreen = useOnAuthScreen();
  const [authTimedOut, setAuthTimedOut] = useState(false);

  // Fall back to unsigned mode if Clerk fails to load within 5 seconds
  useEffect(() => {
    if (isLoaded) return;
    const timer = setTimeout(() => setAuthTimedOut(true), 5000);
    return () => clearTimeout(timer);
  }, [isLoaded]);

  // Keep recovery screen aware of auth state (it renders outside AuthProvider)
  useEffect(() => {
    if (isLoaded) {
      setRecoverySignedIn(!!isSignedIn);
      setSentryUser(userId ?? null);
    }
  }, [isLoaded, isSignedIn, userId]);

  useEffect(() => {
    if (Platform.OS !== "web" || !isLoaded) return;
    if (onAuthScreen) {
      document.body.classList.remove("has-navbar");
    } else {
      document.body.classList.add("has-navbar");
    }
  }, [isLoaded, onAuthScreen]);

  if ((!isLoaded && !authTimedOut) || !areFlagsKnown) return null;

  const effectiveUserId = userId ?? "local";

  return (
    <DatabaseProvider>
      <DictDownloadGate>
        {/* Everything below holds one account's data, so none of it outlives the account. */}
        <UserDatabaseProvider key={effectiveUserId} userId={effectiveUserId}>
          <SyncProvider
            userId={effectiveUserId}
            isAccountConfirmed={isAccountConfirmed}
            onSignOut={signOut}
            getToken={getToken}
          >
            <ReconciliationCheck />
            <FirstSyncCheck />
            <AssociationBackfill />
            <AiConsent />
            <View style={{ flex: 1 }}>
              {children}
              <LeaveAuthScreen />
              <BackgroundDownloadBanner />
            </View>
          </SyncProvider>
        </UserDatabaseProvider>
      </DictDownloadGate>
    </DatabaseProvider>
  );
}

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceMono: require("../assets/fonts/SpaceMono-Regular.ttf"),
    RtkPrimitives: require("../assets/fonts/RtkPrimitives.ttf"),
  });
  const { colorScheme } = useColorScheme();

  useThemeEffect();

  // Check for OTA updates on app launch (native only)
  useEffect(() => {
    if (__DEV__ || Platform.OS === "web") return;
    (async () => {
      try {
        const Updates = await import("expo-updates");
        const update = await Updates.checkForUpdateAsync();
        if (update.isAvailable) {
          await Updates.fetchUpdateAsync();
          await Updates.reloadAsync();
        }
      } catch (e) {
        console.log("OTA update check failed:", e);
        captureException(e, { tags: { type: "ota_update" } });
      }
    })();
  }, []);

  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) return null;

  const navTheme = colorScheme === "dark" ? DarkTheme : DefaultTheme;

  return (
    <GlobalErrorHandler>
      <BrowserHistory />
      <ReducedMotionConfig mode={ReduceMotion.Never} />
      <GestureHandlerRootView
        style={{
          flex: 1,
          ...(Platform.OS === "web"
            ? { maxWidth: 960, width: "100%" as any, alignSelf: "center" as const }
            : undefined),
        }}
      >
        <ThemeProvider value={navTheme}>
          <AuthProvider>
            <AppShell>
              <KeyboardDismissView>
                <Stack>
                  <Stack.Screen name="index" options={{ headerShown: false }} />
                  <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                  <Stack.Screen
                    name="sign-in"
                    options={{ headerShown: false, presentation: "modal" }}
                  />
                  <Stack.Screen
                    name="sign-up"
                    options={{ headerShown: false, presentation: "modal" }}
                  />
                  <Stack.Screen name="sso-callback" options={{ headerShown: false }} />
                  <Stack.Screen
                    name="import-article"
                    options={{ headerShown: false, animation: "none" }}
                  />
                </Stack>
              </KeyboardDismissView>
            </AppShell>
          </AuthProvider>
        </ThemeProvider>
      </GestureHandlerRootView>
    </GlobalErrorHandler>
  );
}
