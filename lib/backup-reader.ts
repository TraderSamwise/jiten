/**
 * Reads a backup without ever holding all of it: after two years it has a hundred million
 * characters, which as one string and as rows is more than a phone may have memory for.
 *
 * The file is JSON, in one of two layouts. `{ version: 1, tables: { lists: [{…}, …], … } }`,
 * indented until December 2026, and `{ version: 2, data: { lists: { columns, rows: [[…], …] } },
 * counts }`, which names the columns of a table once.
 */
export interface FileToRead {
  /** In bytes. */
  size: number;
  read(from: number, length: number): Promise<Uint8Array>;
}

/** Nothing of such a file is taken. Its message is for the user. */
export class UnreadableBackupError extends Error {
  constructor(message = "The file is damaged or not complete.") {
    super(message);
    this.name = "UnreadableBackupError";
  }
}

const NEWEST_VERSION = 2;
const PIECE_BYTES = 1_000_000;
/** About how many characters of rows are given at once. */
const BATCH_LENGTH = 500_000;
/** The long tables. They are only counted at first, and read again as they are wanted. */
export const HISTORY = new Set(["review_logs", "practice_events"]);

/** UTF-8 by what every engine does natively: on a phone `TextDecoder` is slow JavaScript. */
function decode(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192) as unknown as number[]);
  if (!/[\x80-\xff]/.test(text)) return text;
  try {
    return decodeURIComponent(escape(text));
  } catch {
    throw new UnreadableBackupError();
  }
}

/** A place in the file: so many characters after one of its bytes. */
interface Place {
  byte: number;
  characters: number;
}

/** The text of a file from some place on, of which only the part being looked at is held. */
class JsonText {
  private text = "";
  private at = 0;
  private nextByte: number;
  /** The pieces that `text` is made of, by where each begins there. */
  private pieces: Place[] = [];

  constructor(
    private file: FileToRead,
    from: Place = { byte: 0, characters: 0 },
  ) {
    this.nextByte = from.byte;
    this.at = from.characters;
  }

  /** Whether there was any more. */
  private async readMore(): Promise<boolean> {
    if (this.nextByte >= this.file.size) return false;
    let bytes = await this.file.read(this.nextByte, PIECE_BYTES).catch((err) => {
      throw new UnreadableBackupError(`The file could not be read: ${err?.message ?? err}`);
    });
    if (bytes.length === 0) throw new UnreadableBackupError();
    if (this.nextByte + bytes.length < this.file.size) {
      // Without the last character, if it has more than one byte: it may not be whole.
      let end = bytes.length;
      while ((bytes[end - 1] & 0xc0) === 0x80) end--;
      if (bytes[end - 1] >= 0xc0) end--;
      if (end > 0) bytes = bytes.subarray(0, end);
    }
    const passed = Math.min(this.at, this.text.length);
    this.pieces = this.pieces.map((piece) => ({
      ...piece,
      characters: piece.characters - passed,
    }));
    this.pieces = this.pieces.filter((_, i) => (this.pieces[i + 1]?.characters ?? 1) > 0);
    this.pieces.push({ byte: this.nextByte, characters: this.text.length - passed });
    this.text = this.text.slice(passed) + decode(bytes);
    this.at -= passed;
    this.nextByte += bytes.length;
    return true;
  }

  place(): Place {
    const piece = this.pieces.filter(({ characters }) => characters <= this.at).at(-1)!;
    return { byte: piece.byte, characters: this.at - piece.characters };
  }

  /** The next character that is no space, or "" at the end. */
  async peek(): Promise<string> {
    for (;;) {
      while (this.at < this.text.length && /[\s\uFEFF]/.test(this.text[this.at])) this.at++;
      if (this.at < this.text.length) return this.text[this.at];
      if (!(await this.readMore())) return "";
    }
  }

  async take(character: string): Promise<void> {
    if ((await this.peek()) !== character) throw new UnreadableBackupError();
    this.at++;
  }

  /** Goes on to the next of an object or an array, if there is one before `end`. */
  async hasNext(isFirst: boolean, end: "}" | "]"): Promise<boolean> {
    if ((await this.peek()) === end) {
      this.at++;
      return false;
    }
    if (!isFirst) await this.take(",");
    return true;
  }

  async key(): Promise<string> {
    const key = await this.value();
    if (typeof key !== "string") throw new UnreadableBackupError();
    await this.take(":");
    return key;
  }

  async value(): Promise<unknown> {
    await this.peek();
    return this.parse(await this.endOfValue());
  }

  /** The rest of an array, after its "[", some of its values at a time. */
  async *values(): AsyncGenerator<unknown[]> {
    for (let isFirst = true; ; ) {
      if (!(await this.hasNext(isFirst, "]"))) return;
      isFirst = false;
      await this.peek();
      const some = this.guess();
      if (some) {
        yield some;
        continue;
      }
      // As many as are here already, or one.
      let end = await this.endOfValue();
      while (end - this.at < BATCH_LENGTH) {
        const comma = this.skipSpaces(end);
        if (this.text[comma] !== ",") break;
        const begin = this.skipSpaces(comma + 1);
        const next = this.findEnd(begin);
        if (next <= begin) break;
        end = next;
      }
      yield this.parse(end, "[", "]") as unknown[];
    }
  }

  /**
   * The next values, if the last bracket within reach that a comma follows ends one of them. If it
   * is in a string or in the next table, the text up to there is no JSON. Without this the whole
   * takes twice as long on a phone, as each quote and bracket is looked at.
   */
  private guess(): unknown[] | null {
    const { text, at } = this;
    const end = text.lastIndexOf(text[at] === "[" ? "]" : "}", at + BATCH_LENGTH) + 1;
    if (end <= at || text[this.skipSpaces(end)] !== ",") return null;
    try {
      const values = JSON.parse(`[${text.slice(at, end)}]`);
      this.at = end;
      return values;
    } catch {
      return null;
    }
  }

  private skipSpaces(from: number): number {
    while (/\s/.test(this.text[from] ?? "")) from++;
    return from;
  }

  private parse(end: number, before = "", after = ""): unknown {
    const text = before + this.text.slice(this.at, end) + after;
    this.at = end;
    try {
      return JSON.parse(text);
    } catch {
      throw new UnreadableBackupError();
    }
  }

  private async endOfValue(): Promise<number> {
    for (;;) {
      const end = this.findEnd(this.at);
      // A comma too many would otherwise pass for an empty value.
      if (end === this.at) throw new UnreadableBackupError();
      if (end >= 0) return end;
      // A number or a word can also end with the file.
      if (!(await this.readMore())) throw new UnreadableBackupError();
    }
  }

  /** Where the value that begins here ends, or -1 if that is not known yet. */
  private findEnd(from: number): number {
    const { text } = this;
    if (!/["{[]/.test(text[from] ?? "")) {
      const after = text.slice(from, from + 40).search(/[\s,\]}]/);
      return after < 0 ? -1 : from + after;
    }
    const marks = /["{}[\]]/g;
    marks.lastIndex = from;
    for (let depth = 0, mark; (mark = marks.exec(text)); ) {
      if (mark[0] === '"') {
        const end = endOfString(text, mark.index);
        if (end < 0) return -1;
        if (depth === 0) return end;
        marks.lastIndex = end;
      } else if (mark[0] === "{" || mark[0] === "[") depth++;
      else if (--depth <= 0) return mark.index + 1;
    }
    return -1;
  }
}

/** After the quote that closes the string which begins here, or -1. */
function endOfString(text: string, from: number): number {
  for (let quote = from; ; ) {
    quote = text.indexOf('"', quote + 1);
    if (quote < 0) return -1;
    let backslashes = 0;
    while (text[quote - 1 - backslashes] === "\\") backslashes++;
    if (backslashes % 2 === 0) return quote + 1;
  }
}

export interface Backup {
  /** All but the history, as they are in the file. */
  tables: Record<string, any[]>;
  /** How many rows the tables of the history have. */
  history: Record<string, number>;
  /** Their rows, some at a time. */
  historyOf(table: string): AsyncGenerator<any[]>;
}

/** With the names of the columns, if a row has only its values. */
function asRows(values: unknown[], columns: string[] | undefined): any[] {
  if (!columns) return values;
  if (columns.length === 0 && values.length > 0) throw new UnreadableBackupError();
  return values.map((row) => {
    if (!Array.isArray(row) || row.length !== columns.length) throw new UnreadableBackupError();
    return Object.fromEntries(columns.map((column, i) => [column, row[i]]));
  });
}

/** Reads the file once to its end, so that one which is cut off is known before anything is written. */
export async function openBackup(file: FileToRead): Promise<Backup> {
  const json = new JsonText(file);
  const tables: Record<string, any[]> = {};
  const counts: Record<string, number> = {};
  const places = new Map<string, { place: Place; columns?: string[] }>();
  let version: unknown;
  let hasTables = false;
  let stated: unknown;

  const readRows = async (table: string, columns?: string[]) => {
    await json.take("[");
    if (HISTORY.has(table)) places.set(table, { place: json.place(), columns });
    else tables[table] = [];
    counts[table] = 0;
    for await (const values of json.values()) {
      const rows = asRows(values, columns);
      counts[table] += rows.length;
      if (!HISTORY.has(table)) for (const row of rows) tables[table].push(row);
    }
  };
  const readTable = async (table: string) => {
    if ((await json.peek()) === "[") return readRows(table);
    if (version === 1) {
      // No list of rows, which costs only this table.
      tables[table] = (await json.value()) as any;
      return;
    }
    await json.take("{");
    let columns: string[] | undefined;
    for (let isFirst = true; await json.hasNext(isFirst, "}"); isFirst = false) {
      const key = await json.key();
      if (key === "rows" && columns) await readRows(table, columns);
      else if (key === "columns") columns = (await json.value()) as string[];
      else throw new UnreadableBackupError();
    }
  };

  const isNoBackup = () => new UnreadableBackupError("This is not a backup of Jiten.");
  if ((await json.peek()) !== "{") throw isNoBackup();
  await json.take("{");
  for (let isFirst = true; await json.hasNext(isFirst, "}"); isFirst = false) {
    const key = await json.key();
    if (key === "version") {
      version = await json.value();
      if (typeof version === "number" && version > NEWEST_VERSION)
        throw new UnreadableBackupError(
          "This backup is from a newer version of Jiten. Update the app, and then import it again.",
        );
    } else if (key === (version === 2 ? "data" : "tables") && (await json.peek()) === "{") {
      if (!version) throw isNoBackup();
      hasTables = true;
      await json.take("{");
      for (let isFirst = true; await json.hasNext(isFirst, "}"); isFirst = false)
        await readTable(await json.key());
    } else {
      const value = await json.value();
      if (key === "counts") stated = value;
    }
  }
  if (!version || !hasTables) throw isNoBackup();
  if ((await json.peek()) !== "") throw new UnreadableBackupError();
  if (version === 2) {
    const names = Object.keys(counts);
    const said = (stated ?? {}) as Record<string, number>;
    if (names.length !== Object.keys(said).length || names.some((t) => said[t] !== counts[t]))
      throw new UnreadableBackupError();
  }

  return {
    tables,
    history: Object.fromEntries([...places.keys()].map((table) => [table, counts[table]])),
    async *historyOf(table) {
      const found = places.get(table);
      if (!found) return;
      let left = counts[table];
      for await (const values of new JsonText(file, found.place).values()) {
        left -= values.length;
        yield asRows(values, found.columns);
      }
      // The file has changed since it was read to its end.
      if (left !== 0) throw new UnreadableBackupError();
    },
  };
}

/** A file that is in memory as text already. */
export function fileOfText(text: string): FileToRead {
  const bytes = new TextEncoder().encode(text);
  return {
    size: bytes.length,
    read: async (from, length) => bytes.subarray(from, from + length),
  };
}
