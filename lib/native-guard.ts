/** An Expo native module, or null if the build does not have it. Safe to call at any time. */
export function optionalNativeModule<T>(moduleName: string): T | null {
  try {
    const { requireOptionalNativeModule } = require("expo-modules-core");
    return requireOptionalNativeModule(moduleName) ?? null;
  } catch {
    return null;
  }
}

export const isNativeModuleAvailable = (moduleName: string): boolean =>
  optionalNativeModule(moduleName) !== null;
