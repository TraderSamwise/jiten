import { quietDatabases } from "@/db/quiet";

/** For a stand-in of a reload, which ends nothing: the app that starts then holds nothing back. */
export const startAnew = async () => (await quietDatabases(0))();
