import { useFonts } from "expo-font";
import { Stack, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import React, { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";
import { useColorScheme } from "nativewind";
import { ThemeProvider, DarkTheme, DefaultTheme } from "@react-navigation/native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { ReducedMotionConfig, ReduceMotion } from "react-native-reanimated";
import { AuthProvider, useAuth, useIsAccountConfirmed } from "@/lib/auth";
import { useAccountFlags } from "@/hooks/useAccountFlags";
import { DatabaseProvider } from "@/db/provider";
import { DictDownloadGate } from "@/components/DictDownloadGate";
import { OpeningJiten } from "@/components/FullScreenGate";
import { BrowserHistory } from "@/components/BrowserHistory";
import { BackgroundDownloadBanner } from "@/components/BackgroundDownloadBanner";
import { UserDatabaseProvider } from "@/db/user-provider";
import { SyncProvider } from "@/db/sync-provider";
import { AccountQuestion } from "@/components/AccountQuestion";
import { AiConsent } from "@/components/AiConsent";
import { AssociationBackfill } from "@/components/AssociationBackfill";
import { GlobalErrorHandler } from "@/components/GlobalErrorHandler";
import { KeyboardDismissView } from "@/components/KeyboardDismissView";
import { setRecoverySignedIn } from "@/components/DbRecoveryScreen";
import { useThemeEffect } from "@/lib/theme-effect";
import { initSentry, captureException } from "@/lib/sentry";

import "../global.css";

export { ErrorBoundary } from "@/components/ErrorBoundary";

export const unstable_settings = {
  initialRouteName: "(tabs)",
};

SplashScreen.preventAutoHideAsync();
initSentry();

function useOnAuthScreen(): boolean {
  const [page] = useSegments();
  return page === "sign-in" || page === "sign-up";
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

/**
 * For 5 seconds at most, as without a connection Clerk may never load. They begin once the
 * dictionary is open: an answer that comes before then is in time for the first pages.
 */
function WaitForAccount({ onTimeout }: { onTimeout: () => void }) {
  useEffect(() => {
    const timer = setTimeout(onTimeout, 5000);
    return () => clearTimeout(timer);
  }, [onTimeout]);
  return <OpeningJiten />;
}

function AppShell({ children }: { children: React.ReactNode }) {
  const { isSignedIn, isLoaded, userId, signOut, getToken } = useAuth();
  const isAccountConfirmed = useIsAccountConfirmed();
  const areFlagsKnown = useAccountFlags();
  const onAuthScreen = useOnAuthScreen();
  const [authTimedOut, setAuthTimedOut] = useState(false);
  const giveUpOnClerk = useCallback(() => setAuthTimedOut(true), []);

  // Keep recovery screen aware of auth state (it renders outside AuthProvider)
  useEffect(() => {
    if (isLoaded) {
      setRecoverySignedIn(!!isSignedIn);
    }
  }, [isLoaded, isSignedIn]);

  useEffect(() => {
    if (Platform.OS !== "web" || !isLoaded) return;
    if (onAuthScreen) {
      document.body.classList.remove("has-navbar");
    } else {
      document.body.classList.add("has-navbar");
    }
  }, [isLoaded, onAuthScreen]);

  if (!areFlagsKnown) return null;

  // The dictionary is nobody's, so its first screen does not wait for the account. All else does.
  if (!isLoaded && !authTimedOut)
    return (
      <DatabaseProvider>
        <DictDownloadGate arePagesReady={false}>
          <WaitForAccount onTimeout={giveUpOnClerk} />
        </DictDownloadGate>
      </DatabaseProvider>
    );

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
            <AssociationBackfill />
            <AiConsent />
            <AccountQuestion>
              {children}
              <LeaveAuthScreen />
              <BackgroundDownloadBanner />
            </AccountQuestion>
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
