import React from "react";
import { Redirect, type Href } from "expo-router";
import type { Flag } from "@/lib/flags";
import { useFeature } from "@/stores/flags";

type Props = { flag: Flag; home: Href; children: React.ReactNode };

/** What a link opens of a part of the app that is off is its `home`. */
export function FeatureGuard({ flag, home, children }: Props) {
  return useFeature(flag) ? children : <Redirect href={home} />;
}

/**
 * For `screenLayout` of a stack: guards the pages named in `flags`. Not `Stack.Protected`, which
 * leaves the address of the page as it was, and then the browser's back button leads nowhere.
 */
export const guardPages = (flags: Partial<Record<string, Flag>>, home: Href) =>
  function PageLayout({ route, children }: { route: { name: string }; children: React.ReactNode }) {
    const flag = flags[route.name];
    if (!flag) return <>{children}</>;
    return (
      <FeatureGuard flag={flag} home={home}>
        {children}
      </FeatureGuard>
    );
  };
