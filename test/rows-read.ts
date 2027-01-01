/**
 * How many rows the hosted database reads for a device. It counts as libsql-server does: each row that a query looks at, and once more where SQLite has to sort them
 * (`USE TEMP B-TREE`). Checked against the server itself on a library of two years. The server also
 * counts the ids that a query is given, so a look at single rows costs it about twice as much.
 */
import type Database from "better-sqlite3";
import type { Client, InStatement } from "@libsql/client/web";

/** Those that grow with the library. The rest is notes of a few rows. */
const TABLES =
  "lists|list_entries|srs_cards|books|user_kanji_notes|furigana_pins|confusion_pairs|course_progress|built_in_lists|practice_sessions|review_logs|practice_events";

/** Whether there is an OR outside of all brackets. */
function hasOuterOr(sql: string): boolean {
  let depth = 0;
  for (const [part] of sql.matchAll(/'[^']*'|[()]| OR /g)) {
    if (part === "(") depth++;
    else if (part === ")") depth--;
    else if (part === " OR " && depth === 0) return true;
  }
  return false;
}

export function countRowsRead(server: Database.Database, turso: Client) {
  const count = { rows: 0 };
  let visited = 0;
  // Not deterministic, so SQLite asks it for each row that the index leads to.
  server.function("visit", () => ((visited += 1), 1));
  const note = (statement: InStatement | string) => {
    const { sql, args = [] } =
      typeof statement === "string" ? { sql: statement, args: [] } : statement;
    if (!/^\s*(SELECT|WITH)/i.test(sql)) return;
    const from = new RegExp(`\\b(FROM|JOIN) (${TABLES})\\b(\\s+(?!WHERE)\\w+)?(\\s+WHERE)?`, "g");
    // The server counts a whole table without looking at its rows.
    const looking = sql.replace(new RegExp(`COUNT\\(\\*\\) FROM (${TABLES})\\)`, "g"), "0)");
    const counting = looking.replace(from, (found, _from, _table, alias, where) => {
      if (/JOIN|ORDER|GROUP|LIMIT/.test(`${_from}${alias ?? ""}`) || (!where && alias))
        throw new Error(`The rows of this cannot be counted: ${sql}`);
      return where ? `${found} visit() AND` : `${found} WHERE visit()`;
    });
    // "visit() AND b OR c" would be another question.
    if (hasOuterOr(sql)) throw new Error(`The rows of this cannot be counted: ${sql}`);
    visited = 0;
    server.prepare(counting).all(...(args as unknown[]));
    const plan = server.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(args as unknown[]));
    count.rows += visited * (/TEMP B-TREE/.test(JSON.stringify(plan)) ? 2 : 1);
  };
  const counted: Client = Object.assign(Object.create(turso), {
    execute: (statement: InStatement) => (note(statement), turso.execute(statement)),
    batch: (statements: InStatement[], mode?: "read" | "write") => {
      statements.forEach((statement) => note(statement as InStatement));
      return turso.batch(statements, mode);
    },
  });
  return { counted, count };
}
