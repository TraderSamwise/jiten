import type { Client } from "@libsql/client/web";

/** A search reads all rows of the account on the server, which is what the hosting bills for. */
const COMPARE_INTERVAL_MS = 10 * 60_000;

export const isRecent = (at: string) => {
  const age = Date.now() - Date.parse(at);
  return age >= 0 && age < COMPARE_INTERVAL_MS;
};

/**
 * What a search of the server found, for the tries that follow if that sync then fails. They
 * come every 30 seconds. Kept in memory, for the account that the client is of.
 */
export class LastFound<T extends { at: string }> {
  private readonly byClient = new WeakMap<Client, T>();

  recent(turso: Client): T | null {
    const found = this.byClient.get(turso);
    return found && isRecent(found.at) ? found : null;
  }
  keep(turso: Client, found: T): T {
    this.byClient.set(turso, found);
    return found;
  }
  forget(turso: Client): void {
    this.byClient.delete(turso);
  }
}
