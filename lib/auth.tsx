import React, { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import {
  ClerkProvider,
  useAuth as useClerkAuth,
  useClerk,
  useUser as useClerkUser,
} from "@clerk/clerk-expo";
import { tokenCache } from "@clerk/clerk-expo/token-cache";

import { clerkInstance } from "@/lib/clerk-instance";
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

const nameHere = (name: string) => `${name}_${clerkInstance()}`;
/** Clerk names what it stores for every instance alike. None may be sent another's session. */
const sessionStore: typeof tokenCache = tokenCache && {
  getToken: (name) => tokenCache!.getToken(nameHere(name)),
  saveToken: (name, token) => tokenCache!.saveToken(nameHere(name), token),
};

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
    <ClerkProvider publishableKey={env.CLERK_PUBLISHABLE_KEY!} tokenCache={sessionStore}>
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

/**
 * What Clerk has now. Its own hooks keep an older answer if the server confirms what they said
 * before, or gives a user that is dated earlier.
 */
function useFromClerk<T>(read: (clerk: ReturnType<typeof useClerk>) => T): T {
  const clerk = useClerk();
  const subscribe = useCallback((tell: () => void) => clerk.addListener(tell), [clerk]);
  const readNow = () => read(clerk);
  return useSyncExternalStore(subscribe, readNow, readNow);
}

/** Safe useUser — returns { user: null } when Clerk is absent or user is not signed in. */
export function useUser() {
  if (LOCAL_MODE) return { user: null };
  return { user: useFromClerk((clerk) => clerk.user) ?? null };
}

/**
 * Whether what Clerk says of who is signed in is from its server. `isLoaded` does not say so:
 * once it has given up on the server it is loaded too, with nobody or, on the web, with a user
 * made up from the cookie. The client then has no id, or this one.
 */
export function useIsAccountConfirmed(): boolean {
  if (LOCAL_MODE) return true;
  const { isLoaded } = useClerkAuth();
  const id = useFromClerk((clerk) => clerk.client?.id);
  return !!isLoaded && !!id && id !== "client_init";
}

/** Undefined when Clerk is absent or user is not signed in. */
export function useAccountDeletion(): AccountDeletion | undefined {
  if (LOCAL_MODE) return undefined;
  const clerk = useClerk();
  const { user } = useClerkUser();
  return user ? accountDeletion(clerk) : undefined;
}
/* eslint-enable react-hooks/rules-of-hooks */
