import { pathFor } from "@/lib/incoming-file";

/** expo-router asks this for every link that the system hands to the app, and not on the website. */
export const redirectSystemPath = ({ path, initial }: { path: string; initial: boolean }) =>
  pathFor(path, initial);
