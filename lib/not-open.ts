import { alert } from "@/lib/confirm";

/** For a tap that needs the user's database while that is opened, or if it did not open. */
export const tellLibraryNotOpen = (title: string) =>
  alert(
    title,
    "The library is not open. Please try again in a moment, or close Jiten and open it again.",
  );
