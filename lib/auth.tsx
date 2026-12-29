import React, { createContext, useContext } from "react";
import {
  ClerkProvider,
  useAuth as useClerkAuth,
  useClerk,
  useUser as useClerkUser,
} from "@clerk/clerk-expo";
import { tokenCache } from "@clerk/clerk-expo/token-cache";

import { accountDeletion, type AccountDeletion } from "@/lib/delete-account";
import { env } from "@/lib/env";
import { forgetTursoToken } from "@/lib/turso-token";
import { storeFlags } from "@/stores/flags";

export interface AuthState {
  isSignedIn: boolean;
  isLoaded: boolean;
  userId: string | null;
  signOut: () => Promise<void>;
  /** `skipCache` asks the server, which knows whether the account still exists. */
  getToken: (options?: { skipCache?: boolean }) => Promise<string | null>;
}

/** true when no Clerk key is configured — app runs fully local */
const LOCAL_MODE = !env.CLERK_PUBLISHABLE_KEY;

/**
 * For a page that uses Clerk's own hooks, which throw in local mode. It is empty there, until
 * the root layout has sent the user on.
 */
export const withClerk = (Page: React.ComponentType): React.ComponentType =>
  LOCAL_MODE ? () => null : Page;

const noop = async () => {};
const noopToken = async () => null;

// Local-mode context: always signed in as "local" user
const LocalAuthContext = createContext<AuthState>({
  isSignedIn: true,
  isLoaded: true,
  userId: "local",
  signOut: noop,
  getToken: noopToken,
});

function useLocalAuth(): AuthState {
  return useContext(LocalAuthContext);
}

function useClerkAuthAdapter(): AuthState {
  const { isSignedIn, isLoaded, userId, signOut, getToken } = useClerkAuth();
  return {
    isSignedIn: isSignedIn ?? false,
    isLoaded: isLoaded ?? false,
    userId: userId ?? null,
    signOut: async () => {
      // Before, as on the web Clerk loads the page anew. After, as a sync may have asked again.
      if (userId) await forgetTursoToken(userId);
      await storeFlags([]);
      await signOut();
      if (userId) await forgetTursoToken(userId);
    },
    getToken: async (options) => getToken(options) ?? null,
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  if (LOCAL_MODE) {
    return (
      <LocalAuthContext.Provider
        value={{
          isSignedIn: true,
          isLoaded: true,
          userId: "local",
          signOut: noop,
          getToken: noopToken,
        }}
      >
        {children}
      </LocalAuthContext.Provider>
    );
  }

  return (
    <ClerkProvider publishableKey={env.CLERK_PUBLISHABLE_KEY!} tokenCache={tokenCache}>
      {children}
    </ClerkProvider>
  );
}

/* eslint-disable react-hooks/rules-of-hooks -- LOCAL_MODE is a build-time constant */
export function useAuth(): AuthState {
  if (LOCAL_MODE) {
    return useLocalAuth();
  }
  return useClerkAuthAdapter();
}

/** Safe useUser — returns { user: null } when Clerk is absent or user is not signed in. */
export function useUser() {
  if (LOCAL_MODE) return { user: null };
  const { user } = useClerkUser();
  return { user: user ?? null };
}

/**
 * Whether Clerk's server has said who is signed in, or that nobody is. `isLoaded` does not say
 * so: without a connection Clerk gives up after about 40 seconds, and is then loaded with nobody,
 * or on the web with a user made up from the cookie. Neither has what only the server knows.
 */
export function useIsAccountConfirmed(): boolean {
  if (LOCAL_MODE) return true;
  const { isLoaded } = useClerkAuth();
  const clerk = useClerk();
  const { user } = useClerkUser();
  if (!isLoaded) return false;
  if (user) return !!user.createdAt;
  // Nobody need have a client either, but the settings of the app come with it. Not in the types.
  const { __unstable__environment: settings } = clerk as {
    __unstable__environment?: { displayConfig?: { id?: string } } | null;
  };
  return !!(clerk.client?.id || settings?.displayConfig?.id);
}

/** Undefined when Clerk is absent or user is not signed in. */
export function useAccountDeletion(): AccountDeletion | undefined {
  if (LOCAL_MODE) return undefined;
  const clerk = useClerk();
  const { user } = useClerkUser();
  return user ? accountDeletion(clerk) : undefined;
}
/* eslint-enable react-hooks/rules-of-hooks */
