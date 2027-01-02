import type React from "react";
import type { SharedArticle } from "@/lib/share-extension/article-link";

interface PageReaderProps {
  /** As `withoutPage()` gives it. */
  address: string;
  onRead: (article: SharedArticle) => void;
  onFail: () => void;
}

/** Opens a page out of sight and reads the article in it, as the share button in Safari does. The first answer counts. */
export function PageReader(props: PageReaderProps): React.ReactElement | null;
