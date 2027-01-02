import React, { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import {
  ClerkProvider,
  useAuth as useClerkAuth,
  useClerk,
  useUser as useClerkUser,
} from "@clerk/clerk-expo";
import { tokenCache } from "@clerk/clerk-expo/token-cache";

import { clerkInstance } from "@/lib/clerk-instance";
import { accountDeletion, isSessionGone, type AccountDeletion } from "@/lib/delete-account";
import { env } from "@/lib/env";
import { isTokenOf } from "@/lib/token-claims";
import { forgetTursoToken } from "@/lib/turso-token";
import { storeFlags, useFlagsStore } from "@/stores/flags";

export interface AuthState {
  isSignedIn: boolean;
  isLoaded: boolean;
  userId: string | null;
  signOut: () => Promise<void>;
  /**
   * Null if `userId` is not the one who is signed in by then. `skipCache` asks the server, which
   * knows whether the account still exists.
   */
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
  const clerk = useClerk();
  return {
    isSignedIn: isSignedIn ?? false,
    isLoaded: isLoaded ?? false,
    userId: userId ?? null,
    signOut: async () => {
      // Before, as on the web Clerk loads the page anew. After, as a sync may have asked again.
      if (userId) await forgetTursoToken(userId);
      await storeFlags([]);
      await signOut().catch(async (err) => {
        // Nothing is left to end but what the app shows, or nobody could leave it.
        if (isSessionGone(err)) return clerk.setActive({ session: null });
        // Clerk can also fail once the account has left.
        if (userId && clerk.user?.id === userId) await storeFlags(useFlagsStore.getState().account);
        throw err;
      });
      if (userId) await forgetTursoToken(userId);
    },
    // Only one of this account, as whoever asks belongs to it.
    getToken: async (options) => {
      const token = await getToken(options);
      return token && userId && isTokenOf(token, userId) ? token : null;
    },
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

/** Safe useUser — returns { user: null } when Clerk is absent or user is not signed in. */
export function useUser() {
  if (LOCAL_MODE) return { user: null };
  const clerk = useClerk();
  const { user } = useClerkUser();
  // The hook keeps the user it had if the server gives one that is dated earlier.
  return { user: user ? (clerk.user ?? user) : null };
}

/**
 * Whether what Clerk says of who is signed in is from its server. `isLoaded` does not say so:
 * once it has given up on the server it is loaded too, with nobody or, on the web, with a user
 * made up from the cookie. The client then has no id, or this one.
 */
export function useIsAccountConfirmed(): boolean {
  if (LOCAL_MODE) return true;
  const { isLoaded } = useClerkAuth();
  const clerk = useClerk();
  // Clerk's hooks say nothing if the server only confirms what they said before.
  const subscribe = useCallback((tell: () => void) => clerk.addListener(tell), [clerk]);
  const readId = () => clerk.client?.id;
  const id = useSyncExternalStore(subscribe, readId, readId);
  return !!isLoaded && !!id && id !== "client_init";
}

/**
 * Whether Clerk's server says that nobody is signed in. Without a connection Clerk says so too, in
 * the end. An answer without a client has no id either, but every answer dates the client. The one
 * that Clerk makes up in a browser is dated too, and has an id.
 */
export function useIsSignedOut(): boolean {
  if (LOCAL_MODE) return false;
  const { isLoaded, isSignedIn } = useClerkAuth();
  const isConfirmed = useIsAccountConfirmed();
  const { client } = useClerk();
  const hasAnswer = !client?.id && !!client?.updatedAt;
  return !!isLoaded && !isSignedIn && (isConfirmed || hasAnswer);
}

/** Undefined when Clerk is absent or user is not signed in. */
export function useAccountDeletion(): AccountDeletion | undefined {
  if (LOCAL_MODE) return undefined;
  const clerk = useClerk();
  const { user } = useClerkUser();
  return user ? accountDeletion(clerk, user.id) : undefined;
}
/* eslint-enable react-hooks/rules-of-hooks */
