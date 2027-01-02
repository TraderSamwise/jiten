/** For `vi.mock("expo-file-system/legacy")` without a factory, for the reason in `../expo-sqlite.ts`. */
import { fileSystem } from "../../test/native-files";

type Name = Exclude<keyof typeof fileSystem, "EncodingType">;
/** What the object has at the time of the call, which a test can have spied on. */
const now =
  (name: Name) =>
  (...args: unknown[]) =>
    (fileSystem[name] as (...args: unknown[]) => unknown)(...args);

export { documentDirectory } from "../../test/native-files";
export const { EncodingType } = fileSystem;
export const makeDirectoryAsync = now("makeDirectoryAsync");
export const getInfoAsync = now("getInfoAsync");
export const readAsStringAsync = now("readAsStringAsync");
export const getFreeDiskStorageAsync = now("getFreeDiskStorageAsync");
export const deleteAsync = now("deleteAsync");
export const moveAsync = now("moveAsync");
export const createDownloadResumable = now("createDownloadResumable");
