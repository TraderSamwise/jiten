import React, { useRef } from "react";
import { FlashList, type FlashListProps, type FlashListRef } from "@shopify/flash-list";
import { useStartAtTop } from "@/hooks/useStartAtTop";

interface ResultListProps<T> extends FlashListProps<T> {
  /** What was searched for. The results of another search are read from the top. */
  search: string;
}

/**
 * A list of what a search found. FlashList alone keeps the row in place that is on top of the
 * screen, so better results came in above it, unseen, and the list seemed to be the old one.
 */
export function ResultList<T>({ search, ...props }: ResultListProps<T>) {
  const list = useRef<FlashListRef<T>>(null);
  useStartAtTop(search, props.data, () =>
    list.current?.scrollToOffset({ offset: 0, animated: false }),
  );
  return <FlashList ref={list} maintainVisibleContentPosition={{ disabled: true }} {...props} />;
}
