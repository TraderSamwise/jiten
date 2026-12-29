import React, { useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { CustomHeaderScreen } from "@/components/CustomHeaderScreen";
import { LoadFailed } from "@/components/LoadFailed";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { useUserDb } from "@/db/user-provider";
import {
  isBuiltInList,
  isListAtHand,
  useBuiltInLists,
  type BuiltInLists,
} from "@/hooks/useBuiltInLists";
import { useTextParams } from "@/hooks/useTextParams";
import { ChevronLeft } from "@/lib/icons";
import { useSafeGoBack } from "@/lib/navigation";

/** In the place of the built-in lists until they are made. */
export function PreparingLists({ failure, retry }: Pick<BuiltInLists, "failure" | "retry">) {
  if (failure) return <LoadFailed message={failure} onRetry={retry} />;
  return (
    <View className="items-center px-8 py-8">
      <ActivityIndicator />
      <Text className="mt-4 text-center text-muted-foreground">
        Preparing the built-in lists...
      </Text>
    </View>
  );
}

function BackHeader() {
  const goBack = useSafeGoBack("/lists");
  return (
    <View className="flex-row items-center px-4 py-3">
      <Pressable onPress={goBack} className="p-1" accessibilityLabel="Back">
        <ChevronLeft size={24} className="text-foreground" />
      </Pressable>
    </View>
  );
}

function AfterPreparing({
  hasHeader,
  children,
}: {
  hasHeader: boolean;
  children: React.ReactNode;
}) {
  const lists = useBuiltInLists();
  if (lists.isReady) return children;
  const preparing = (
    <View className="flex-1 items-center justify-center bg-background">
      <PreparingLists {...lists} />
    </View>
  );
  if (hasHeader) return preparing;
  return (
    <CustomHeaderScreen>
      <BackHeader />
      {preparing}
    </CustomHeaderScreen>
  );
}

/**
 * A page of one list, whose id it has from `param` of its address. If that is a built-in list,
 * the page opens once these are made: a link can lead here before the Lists page was ever open.
 */
export function withBuiltInLists(
  Page: React.ComponentType,
  { param, hasHeader }: { param: "id" | "listId"; hasHeader: boolean },
) {
  function PageOfList({ id }: { id: string }) {
    const userDb = useUserDb();
    const [isAtHand] = useState(() => isListAtHand(userDb, id));
    if (isAtHand) return <Page />;
    return (
      <AfterPreparing hasHeader={hasHeader}>
        <Page />
      </AfterPreparing>
    );
  }
  return function ListPage() {
    const id = useTextParams<Record<string, string | undefined>>()[param];
    return id && isBuiltInList(id) ? <PageOfList key={id} id={id} /> : <Page />;
  };
}
