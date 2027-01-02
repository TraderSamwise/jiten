import { useState } from "react";
import { Redirect } from "expo-router";
import { takeLeftPage } from "@/lib/left-page";

export default function RootIndex() {
  // Here and not beside the pages, where the one to the dictionary could come later and win.
  const [page] = useState(() => takeLeftPage() ?? "/dictionary");
  return <Redirect href={page as any} />;
}
