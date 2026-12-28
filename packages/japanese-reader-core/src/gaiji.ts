import { GAIJI_ROWS } from "./gaiji-table";

/** U+25954, or 1-88-85: the plane, row and cell of JIS X 0213. A page and line are two numbers. */
const CODE = /U\+([\dA-F]{4,6})|(?<![\d-])([12])-(\d{1,2})-(\d{1,2})(?![\d-])/i;

/** The character that a note of Aozora's describes, such as ［＃「目＋爭」、第3水準1-88-85］, or ※. */
export function describedCharacter(note: string): string {
  const [, unicode, plane, row, cell] = CODE.exec(note) ?? [];
  if (unicode) {
    const code = parseInt(unicode, 16);
    return code >= 0x20 && code <= 0x10ffff ? String.fromCodePoint(code) : "※";
  }
  return GAIJI_ROWS[`${plane}-${Number(row)}`]?.split(" ")[Number(cell) - 1] || "※";
}
