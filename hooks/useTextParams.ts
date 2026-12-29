import { useLocalSearchParams } from "expo-router";

/** The parameters of the address. One that it repeats arrives as an array, of which the first counts. */
export function useTextParams<T extends Record<string, string | undefined>>(): T {
  const params: Record<string, string | string[] | undefined> = useLocalSearchParams();
  const text = Object.entries(params).map(([name, value]) => [
    name,
    Array.isArray(value) ? value[0] : value,
  ]);
  return Object.fromEntries(text);
}
