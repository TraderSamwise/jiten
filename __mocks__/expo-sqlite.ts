/**
 * For `vi.mock("expo-sqlite")` without a factory. Of a mock from a factory vitest gives the real
 * module to whoever imports it a second time at the same moment, and two downloads do.
 */
import { sqlite } from "../test/native-files";

/** What the object has at the time of the call, which a test can have spied on. */
const now =
  <K extends keyof typeof sqlite>(name: K) =>
  (...args: unknown[]) =>
    (sqlite[name] as (...args: unknown[]) => unknown)(...args);

export const openDatabaseAsync = now("openDatabaseAsync");
export const deleteDatabaseAsync = now("deleteDatabaseAsync");
export const deserializeDatabaseAsync = now("deserializeDatabaseAsync");
