// @vitest-environment jsdom

/**
 * A text file on its way into the library, through the real screen, decoder and
 * database. Only the file picker and the phone's file reader are stand-ins.
 */
import { readFileSync } from "fs";
import React, { useEffect } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Encoding from "encoding-japanese";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseStoredBook } from "@tradersamwise/jiten-reader-core";
import { createNativeTestDb } from "@/test/native-user-db";

const h = vi.hoisted(() => ({
  db: null as any,
  os: "web",
  file: new Uint8Array() as Uint8Array,
  pick: vi.fn(),
  push: vi.fn(),
  alert: vi.fn(),
  confirm: vi.fn(async (_title: string, _message: string) => true),
  sync: { triggerSync: vi.fn(), isDirty: false, syncStatus: "disabled" },
}));

type Box = { children?: React.ReactNode };
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return h.os;
    },
  },
  View: ({ children }: Box) => <div>{children}</div>,
  Pressable: ({ children }: Box) => <div>{children}</div>,
  ActivityIndicator: () => <i>busy</i>,
  RefreshControl: () => null,
  SectionList: () => null,
  Linking: {},
  useWindowDimensions: () => ({ width: 400, height: 800 }),
}));
vi.mock("expo-document-picker", () => ({ getDocumentAsync: h.pick }));
vi.mock("expo-file-system/legacy", () => ({
  EncodingType: { UTF8: "utf8", Base64: "base64" },
  // As UTF-8, iOS fails on a byte that is not, and Android replaces it.
  readAsStringAsync: async (_uri: string, { encoding }: { encoding: string }) =>
    encoding === "base64"
      ? Buffer.from(h.file).toString("base64")
      : new TextDecoder("utf-8", { fatal: h.os === "ios", ignoreBOM: true }).decode(h.file),
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@react-navigation/native", () => ({
  useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
}));
vi.mock("@/components/ui/text", () => ({ Text: ({ children }: Box) => <span>{children}</span> }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress }: any) => <button onClick={onPress}>{label}</button>,
}));
vi.mock("@/components/BookCard", () => ({ BookCard: () => null }));
vi.mock("@/components/SwipeableRow", () => ({ SwipeableRow: () => null }));
vi.mock("@/components/SyncChoiceModal", () => ({ SyncChoiceModal: () => null }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/icons", () => ({ Trash2: null, ExternalLink: null, Bookmark: null }));
vi.mock("@/lib/confirm", () => ({ alert: h.alert, confirm: h.confirm }));
vi.mock("@/lib/seed-default-lists", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  seedDefaultBookIfNeeded: async () => {},
}));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.db }));
vi.mock("@/db/sync-provider", () => ({ useSync: () => h.sync }));

import LibraryScreen from "@/app/(tabs)/reader/index";
import { decodeText } from "@/lib/decode-text";

const TEXT = "　吾輩は猫である。\r\n名前はまだ無い。\r\n";
const utf8 = (text: string) => new TextEncoder().encode(text);
const as = (to: "SJIS" | "EUCJP" | "UTF16LE" | "UTF16BE", text = TEXT) =>
  new Uint8Array(Encoding.convert(Encoding.stringToCode(text), { to, from: "UNICODE" }));

/** With one byte of its second character gone wrong. */
const damaged = utf8(TEXT);
damaged[4] = 0xff;

const books = () => h.db.getAllAsync("SELECT id, title, raw_content FROM books");

async function importFile(file: Uint8Array) {
  h.file = file;
  render(<LibraryScreen />);
  fireEvent.click(screen.getByText("Import .txt"));
  await waitFor(() =>
    expect(h.push.mock.calls.length + h.alert.mock.calls.length).toBeGreaterThan(0),
  );
  await waitFor(() => expect(screen.queryByText("busy")).toBeNull());
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  h.db = createNativeTestDb();
  h.pick.mockResolvedValue({ canceled: false, assets: [{ uri: "file:x", name: "猫.txt" }] });
  vi.stubGlobal("fetch", async () => new Response(h.file as BodyInit));
});
afterEach(() => {
  cleanup();
  h.db?.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(["web", "ios", "android"])("importing a file on %s", (os) => {
  beforeEach(() => {
    h.os = os;
  });

  it.each([
    ["UTF-8", utf8(TEXT), TEXT],
    ["UTF-8 with a byte order mark", utf8("\ufeff" + TEXT), TEXT],
    ["Shift_JIS", as("SJIS"), TEXT],
    [
      "Shift_JIS with a character of Windows' own",
      new Uint8Array([0xfb, 0xfc, ...as("SJIS")]),
      "髙" + TEXT,
    ],
    ["EUC-JP", as("EUCJP"), TEXT],
    ["UTF-16", new Uint8Array([0xff, 0xfe, ...as("UTF16LE")]), TEXT],
    ["big-endian UTF-16", new Uint8Array([0xfe, 0xff, ...as("UTF16BE")]), TEXT],
    ["UTF-8 with a damaged character", damaged, null],
    ["UTF-8 that was cut off in a character", utf8(TEXT + "猫").slice(0, -1), TEXT + "\ufffd"],
    ["lines that end in CR", utf8("一\r二"), "一\n二"],
    ["lines that end as Unicode has it", utf8("一\u2028二"), "一\n二"],
  ])("reads %s", async (_name, file, text) => {
    await importFile(file);
    const [book, ...others] = await books();
    expect(others).toEqual([]);
    expect(book.title).toBe("猫");
    if (text) expect(book.raw_content).toBe(text);
    // All but the one character.
    else expect(book.raw_content).toMatch(/^　\ufffd+輩は猫である。\r\n名前はまだ無い。\r\n$/);
    expect(h.push).toHaveBeenCalledWith(`/reader/${book.id}`);
    expect(h.alert).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty file", new Uint8Array()],
    ["a file of blank lines", utf8("\ufeff\r\n　\r\n")],
    ["a file of nothing that can be seen", utf8("\u200b\ufeff\n\u200b\u2060\n")],
    ["a web page without text", utf8("<!doctype html><html><body><img src='a.png'></body></html>")],
  ])("refuses %s", async (_name, file) => {
    await importFile(file);
    expect(h.alert).toHaveBeenCalledWith("Import failed", "There is no text in this file.");
    expect(await books()).toEqual([]);
    expect(h.push).not.toHaveBeenCalled();
  });

  it.each([
    ["a picture", new Uint8Array(readFileSync("assets/images/icon.png"))],
    ["a PDF", utf8("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n")],
    ["a PDF after an empty line", utf8("\n%PDF-1.7\n1 0 obj\n")],
    ["an RTF", utf8("{\\rtf1\\ansi\\ansicpg932 \\'8c\\'e1}")],
    ["an EPUB or a Word file", utf8("PK\x03\x04\x14\0\0\0\0\0mimetypeapplication/epub+zip")],
  ])("refuses %s, and says what can be imported", async (_name, file) => {
    await importFile(file);
    expect(h.alert).toHaveBeenCalledWith("Import failed", expect.stringMatching(/\.txt files/));
    expect(await books()).toEqual([]);
    expect(h.push).not.toHaveBeenCalled();
  });

  it("takes the text out of a web page", async () => {
    await importFile(
      as("SJIS", "<html><head><title>x</title></head><body><p>駅の戸が開く。</p></body></html>"),
    );
    expect((await books())[0].raw_content).toBe("駅の戸が開く。");
  });

  describe("of letters that are unusual for Japanese", () => {
    /** Маленькая станция, as Windows wrote it. */
    const RUSSIAN = new Uint8Array(Buffer.from("cce0ebe5edfceae0ff20f1f2e0edf6e8ff", "hex"));

    it("is shown before it is imported, and not imported if it is wrong", async () => {
      h.confirm.mockResolvedValue(false);
      h.file = RUSSIAN;
      render(<LibraryScreen />);
      fireEvent.click(screen.getByText("Import .txt"));
      await waitFor(() => expect(h.confirm).toHaveBeenCalledOnce());
      const [, question] = h.confirm.mock.lastCall!;
      expect(question).toContain(decodeText(RUSSIAN));
      expect(question).toMatch(/UTF-8/);
      await waitFor(() => expect(screen.queryByText("busy")).toBeNull());
      expect(await books()).toEqual([]);
      expect(h.push).not.toHaveBeenCalled();
      expect(h.alert).not.toHaveBeenCalled();
    });

    it("is asked about by the text of a web page, and not by its beginning", async () => {
      h.confirm.mockResolvedValue(false);
      const page = `<html><head>${"<meta name='x'>".repeat(3000)}</head><body>`;
      h.file = new Uint8Array([...utf8(page), ...RUSSIAN, ...utf8("</body></html>")]);
      render(<LibraryScreen />);
      fireEvent.click(screen.getByText("Import .txt"));
      await waitFor(() => expect(h.confirm).toHaveBeenCalledOnce());
      expect(h.confirm.mock.lastCall![1]).not.toContain("meta");
    });

    it("is imported if it is right", async () => {
      h.confirm.mockResolvedValue(true);
      await importFile(RUSSIAN);
      expect(await books()).toHaveLength(1);
    });
  });

  const AOZORA = `山の駅\r\n試験太郎\r\n\r\n${"-".repeat(55)}\r\n《》：ルビ\r\n${"-".repeat(55)}\r\n\r\n　駅《えき》。\r\n`;

  it("names a text of Aozora's by its title and author", async () => {
    await importFile(as("SJIS", AOZORA));
    expect(await h.db.getAllAsync("SELECT title, author FROM books")).toEqual([
      { title: "山の駅", author: "試験太郎" },
    ]);
  });

  it("opens the one that was imported under the name of its file, and leaves it that", async () => {
    await h.db.runAsync(
      `INSERT INTO books (id, title, source, raw_content, created_at, updated_at)
       VALUES ('old', '猫', 'import', ?, '', '')`,
      [AOZORA],
    );
    await importFile(as("SJIS", AOZORA));
    expect(h.push).toHaveBeenCalledWith("/reader/old");
    expect(await h.db.getAllAsync("SELECT title, author FROM books")).toEqual([
      { title: "猫", author: "" },
    ]);
  });

  it.each([
    ["別の人", 2],
    ["試験太郎", 1],
    ["", 1],
  ])(
    "gives its text to a book of that title by %j only if that can be its author",
    async (author, count) => {
      await h.db.runAsync(
        `INSERT INTO books (id, title, author, source, created_at, updated_at)
       VALUES ('old', '山の駅', ?, 'import', '', '')`,
        [author],
      );
      await importFile(as("SJIS", AOZORA));
      expect(await books()).toHaveLength(count);
    },
  );

  it("knows a name in the split letters of a Mac", async () => {
    await h.db.runAsync(
      `INSERT INTO books (id, title, source, raw_content, created_at, updated_at)
       VALUES ('old', ?, 'import', ?, '', '')`,
      ["がくもん".normalize("NFD"), TEXT],
    );
    const named = (name: string) =>
      h.pick.mockResolvedValue({ canceled: false, assets: [{ uri: "file:x", name }] });
    for (const form of ["NFD", "NFC"]) {
      named("がくもん.txt".normalize(form));
      await importFile(utf8(TEXT));
      expect(await books()).toHaveLength(1);
      cleanup();
    }
    cleanup();
    h.push.mockClear();
    named("がっこう.txt".normalize("NFD"));
    await importFile(utf8(TEXT));
    expect((await books()).map((book: any) => book.title)).toContain("がっこう");
  });

  it.each([".txt", " .txt", "　.TXT"])("names a book whose file is %j", async (name) => {
    h.pick.mockResolvedValue({ canceled: false, assets: [{ uri: "file:x", name }] });
    await importFile(utf8(TEXT));
    expect((await books())[0].title).toBe("Imported Book");
  });

  it("takes a text with NULs at its end, as some old devices fill a file up", async () => {
    await importFile(utf8(TEXT + "\0\0"));
    expect(await books()).toHaveLength(1);
  });
});

describe("the same file again", () => {
  const importAgain = async (file: Uint8Array) => {
    cleanup();
    h.push.mockClear();
    await importFile(file);
    return h.push.mock.lastCall![0];
  };

  it("opens the book that is here, at the place it was left", async () => {
    await importFile(utf8(TEXT));
    const [{ id }] = await books();
    await h.db.runAsync("UPDATE books SET char_offset = 7");
    // In another encoding it is still the same text.
    expect(await importAgain(as("SJIS"))).toBe(`/reader/${id}`);
    expect(await h.db.getAllAsync("SELECT id, char_offset, saved FROM books")).toEqual([
      { id, char_offset: 7, saved: 1 },
    ]);
  });

  it("puts a book back that was taken out of the library", async () => {
    await importFile(utf8(TEXT));
    const [{ id }] = await books();
    await h.db.runAsync("UPDATE books SET saved = 0");
    expect(await importAgain(utf8(TEXT))).toBe(`/reader/${id}`);
    expect(await h.db.getAllAsync("SELECT id, saved FROM books")).toEqual([{ id, saved: 1 }]);
  });

  it("goes on where the reader was if only the text is gone", async () => {
    await importFile(utf8(TEXT));
    const [{ id }] = await books();
    await h.db.runAsync(
      "UPDATE books SET raw_content = NULL, char_offset = 7, total_chars = ?, updated_at = '2026'",
      [parseStoredBook("import", TEXT).totalChars],
    );
    await h.db.runAsync(
      `INSERT INTO furigana_pins (id, book_id, surface, reading, created_at, updated_at)
       VALUES ('p', ?, '吾輩', 'わがはい', '', '')`,
      [id],
    );
    expect(await importAgain(utf8(TEXT))).toBe(`/reader/${id}`);
    expect(
      await h.db.getAllAsync("SELECT id, raw_content, char_offset, updated_at FROM books"),
    ).toEqual([{ id, raw_content: TEXT, char_offset: 7, updated_at: "2026" }]);
    expect(await h.db.getAllAsync("SELECT book_id FROM furigana_pins")).toEqual([{ book_id: id }]);
  });

  it("does not give another book's text to one of the same name that lacks its own", async () => {
    await importFile(utf8(TEXT));
    await h.db.runAsync("UPDATE books SET raw_content = NULL, char_offset = 7, total_chars = 9000");
    await importAgain(utf8(TEXT));
    expect((await books()).map((book: any) => book.raw_content)).toEqual([null, TEXT]);
  });

  describe("with more than one that it could be", () => {
    const { totalChars } = parseStoredBook("import", TEXT.repeat(20));
    /** Books of this name without their text, which had so many characters. */
    const addWithoutText = async (...lengths: number[]) => {
      for (const [i, length] of lengths.entries())
        await h.db.runAsync(
          `INSERT INTO books (id, title, source, char_offset, total_chars, last_read_at, created_at, updated_at)
           VALUES (?, '猫', 'import', ?, ?, ?, '', '')`,
          [`b${i}`, length && 5, length, `2026-01-0${9 - i}`],
        );
    };
    const opened = async () => {
      await importFile(utf8(TEXT.repeat(20)));
      return h.push.mock.lastCall![0];
    };

    it("gives its text to the one of the nearest length", async () => {
      await addWithoutText(totalChars - 20, totalChars + 1, totalChars + 9);
      expect(await opened()).toBe("/reader/b1");
    });

    it("gives it to none if two are as near", async () => {
      await addWithoutText(totalChars - 3, totalChars + 3);
      expect(await opened()).not.toMatch(/\/b\d$/);
      expect(await books()).toHaveLength(3);
    });

    it("gives it to one that was never opened only if no other is of that length", async () => {
      await addWithoutText(0, totalChars);
      expect(await opened()).toBe("/reader/b1");
      cleanup();
      h.file = utf8("別の本。");
      expect(await importAgain(utf8("別の本。"))).toBe("/reader/b0");
    });

    describe("under the name that a browser gives a second download", () => {
      beforeEach(() => {
        h.pick.mockResolvedValue({
          canceled: false,
          assets: [{ uri: "file:x", name: "猫 (2).txt" }],
        });
      });

      it("knows the book by the very same length", async () => {
        await addWithoutText(totalChars);
        expect(await opened()).toBe("/reader/b0");
      });

      it("knows the book by its text, if that is here", async () => {
        await h.db.runAsync(
          `INSERT INTO books (id, title, source, raw_content, created_at, updated_at)
           VALUES ('b0', '猫', 'import', ?, '', '')`,
          [TEXT.repeat(20)],
        );
        expect(await opened()).toBe("/reader/b0");
      });

      it.each([
        ["nearly as long", totalChars + 1],
        ["never opened", 0],
      ])("does not take it for another volume, which is %s", async (_what, length) => {
        await addWithoutText(length);
        expect(await opened()).not.toBe("/reader/b0");
      });

      it("gives the text also to the one of that name if another has it already", async () => {
        await addWithoutText(totalChars, totalChars);
        await h.db.runAsync("UPDATE books SET title = '猫 (2)' WHERE id = 'b1'");
        await h.db.runAsync("UPDATE books SET raw_content = ? WHERE id = 'b0'", [TEXT.repeat(20)]);
        expect(await opened()).toBe("/reader/b1");
      });

      it("opens the book that has the text, and not one that lacks it", async () => {
        await addWithoutText(totalChars, totalChars);
        await h.db.runAsync("UPDATE books SET raw_content = ? WHERE id = 'b0'", [TEXT.repeat(20)]);
        expect(await opened()).toBe("/reader/b0");
      });

      it("goes to the one that has just that name, if there is one", async () => {
        await addWithoutText(totalChars, 0);
        await h.db.runAsync("UPDATE books SET title = '猫 (2)' WHERE id = 'b1'");
        expect(await opened()).toBe("/reader/b1");
      });
    });

    it("adds a book if that one cannot be written to", async () => {
      await addWithoutText(totalChars);
      const write = h.db.runAsync;
      // As in a damaged database, whose index does not know the row.
      h.db.runAsync = (sql: string, params: any[]) =>
        /SET raw_content/.test(sql) && /WHERE id/.test(sql)
          ? Promise.resolve({ changes: 0 })
          : write(sql, params);
      expect(await opened()).not.toBe("/reader/b0");
      expect(await books()).toHaveLength(2);
    });

    it.each([
      ["got another text", "UPDATE books SET raw_content = '別の本。'"],
      ["was deleted", "UPDATE books SET deleted_at = '2026'"],
    ])("adds a book if that one %s meanwhile", async (_what, change) => {
      await addWithoutText(totalChars);
      const write = h.db.runAsync;
      h.db.runAsync = async (sql: string, params: any[]) => {
        if (/SET raw_content/.test(sql) && /WHERE id/.test(sql)) await write(change);
        return write(sql, params);
      };
      expect(await opened()).not.toBe("/reader/b0");
      const texts = (await books()).map((book: any) => book.raw_content);
      expect(texts).toContain(TEXT.repeat(20));
      expect(texts).toHaveLength(2);
    });
  });

  it("adds a book when the text or the name is another, or the first was deleted", async () => {
    await importFile(utf8(TEXT));
    await importAgain(utf8(TEXT + "続き。"));
    expect(await books()).toHaveLength(2);
    h.pick.mockResolvedValue({ canceled: false, assets: [{ uri: "file:x", name: "犬.txt" }] });
    await importAgain(utf8(TEXT));
    expect(await books()).toHaveLength(3);
    await h.db.runAsync("UPDATE books SET deleted_at = '2026-01-01' WHERE title = '犬'");
    await importAgain(utf8(TEXT));
    expect(await books()).toHaveLength(4);
  });
});

it("says that it imports until the book is opened", async () => {
  const { getAllAsync: read, runAsync: write } = h.db;
  // The library is slow to read if it has many books.
  const isSlow = (sql: string) => /FROM books WHERE deleted_at IS NULL/.test(sql);
  h.db = {
    ...h.db,
    getAllAsync: (sql: string, params: any[]) =>
      isSlow(sql) ? new Promise(() => {}) : read(sql, params),
    runAsync: async (sql: string, params: any[]) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return write(sql, params);
    },
  };
  const shown: boolean[] = [];
  h.push.mockImplementation(() => shown.push(screen.queryByText("busy") !== null));
  h.file = utf8(TEXT);
  render(<LibraryScreen />);
  fireEvent.click(screen.getByText("Import .txt"));
  await waitFor(() => expect(shown).toEqual([true]));
  await waitFor(() => expect(screen.queryByText("busy")).toBeNull());
  h.db.getAllAsync = read;
  expect(await books()).toHaveLength(1);
});

it("lists the books without reading through their texts", async () => {
  const read = vi.spyOn(h.db, "getAllAsync");
  render(<LibraryScreen />);
  const listing = /FROM books WHERE deleted_at IS NULL/;
  await waitFor(() => expect(read.mock.calls.some(([sql]) => listing.test(`${sql}`))).toBe(true));
  const [sql] = read.mock.calls.find(([sql]) => listing.test(`${sql}`))!;
  const plan = await h.db.getAllAsync(`EXPLAIN QUERY PLAN ${sql}`);
  expect(plan.map((step: any) => step.detail).join()).toMatch(/books USING COVERING INDEX/);
});

it("says so when the library is not open, and does not stay busy", async () => {
  h.db.close();
  h.db = null;
  await importFile(utf8(TEXT));
  expect(h.alert).toHaveBeenCalledWith("Import failed", expect.any(String));
  expect(h.push).not.toHaveBeenCalled();
});

it("does nothing when no file is chosen", async () => {
  h.pick.mockResolvedValue({ canceled: true, assets: null });
  render(<LibraryScreen />);
  fireEvent.click(screen.getByText("Import .txt"));
  await waitFor(() => expect(h.pick).toHaveBeenCalled());
  expect(screen.queryByText("busy")).toBeNull();
  expect(await books()).toEqual([]);
  expect(h.alert).not.toHaveBeenCalled();
});
