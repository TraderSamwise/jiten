import React, { useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { Redirect } from "expo-router";
import { CourseNotReady } from "@/components/CourseNotReady";
import { CustomHeaderScreen } from "@/components/CustomHeaderScreen";
import { LoadFailed } from "@/components/LoadFailed";
import { useDatabase } from "@/db/provider";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { useBuiltInLists, type BuiltInLists } from "@/hooks/useBuiltInLists";
import { useTextParams } from "@/hooks/useTextParams";
import { ChevronLeft } from "@/lib/icons";
import { isCourseList } from "@/lib/list-scope";
import { useSafeGoBack } from "@/lib/navigation";
import { isRtkReviewList } from "@/lib/rtk-review";
import { useBuiltInListsStore } from "@/stores/built-in-lists";
import { useFeature } from "@/stores/flags";
import { useListsStore } from "@/stores/lists";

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
  id,
  hasHeader,
  children,
}: {
  id: string;
  hasHeader: boolean;
  children: React.ReactNode;
}) {
  const deletions = useBuiltInListsStore((s) => s.deletions);
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  // An open page stays as it is, also if a refresh from the cloud wants the lists looked through:
  // it would make room for "Preparing" meanwhile, and a study session in it would be lost.
  const isOpen = openedAt === deletions;
  const lists = useBuiltInLists(!isOpen);
  const hasWords = useListsStore((s) => s.lists.some((l) => l.id === id && !!l.entryCount));
  // Without its words a lesson has to wait for the course, which is to come as the flag is on.
  const { course } = useDatabase();
  const lacksCourse = isCourseList(id) && !course && !hasWords;
  // What failed may be another list, or a repair. The Lists page tells of it.
  const canOpen = !lacksCourse && (lists.isReady || (!!lists.failure && hasWords));
  if (canOpen && !isOpen) setOpenedAt(deletions);
  if (canOpen || isOpen) return children;
  const preparing = (
    <View className="flex-1 items-center justify-center bg-background">
      {lacksCourse ? <CourseNotReady /> : <PreparingLists {...lists} />}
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

/** The course makes the list of its reviews by itself. */
const isBuiltInList = (id: string) => id.startsWith("default-") && !isRtkReviewList(id);

/**
 * A page of one list, whose id it has from `param` of its address. If that is a built-in list,
 * the page opens once these are made: a link can lead here before the Lists page was ever open.
 */
export function withBuiltInLists(
  Page: React.ComponentType,
  { param, hasHeader }: { param: "id" | "listId"; hasHeader: boolean },
) {
  return function ListPage() {
    const id = useTextParams<Record<string, string | undefined>>()[param];
    const hasRtk = useFeature("rtk");
    if (id && isCourseList(id) && !hasRtk) return <Redirect href="/lists" />;
    if (!id || !isBuiltInList(id)) return <Page />;
    return (
      <AfterPreparing key={id} id={id} hasHeader={hasHeader}>
        <Page />
      </AfterPreparing>
    );
  };
}
