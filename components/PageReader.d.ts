import type React from "react";
import type { SharedArticle } from "@/lib/share-extension/article-link";

interface PageReaderProps {
  /** An address of the web. */
  address: string;
  onRead: (article: SharedArticle) => void;
  onFail: () => void;
}

/** Opens a page out of sight and reads the article in it, as the share button in Safari does. Once. */
export function PageReader(props: PageReaderProps): React.ReactElement | null;
