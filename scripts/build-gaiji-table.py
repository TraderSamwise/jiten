#!/usr/bin/env python3
"""
Writes packages/japanese-reader-core/src/gaiji-table.ts: the characters of JIS X 0213 that
Aozora Bunko names by number, from Python's own codec for that standard.

    python3 scripts/build-gaiji-table.py
"""

from pathlib import Path

TARGET = Path(__file__).parent.parent / "packages/japanese-reader-core/src/gaiji-table.ts"

# The kanji of levels 1 and 2 are left out: Aozora's texts can write those themselves.
ROWS = [(1, row) for row in [*range(1, 16), 47, *range(84, 95)]]
ROWS += [(2, row) for row in [1, 3, 4, 5, 8, *range(12, 16), *range(78, 95)]]


def character(plane: int, row: int, cell: int) -> str:
    code = bytes([0xA0 + row, 0xA0 + cell])
    try:
        return (code if plane == 1 else b"\x8f" + code).decode("euc_jis_2004")
    except UnicodeDecodeError:
        return ""


lines = []
for plane, row in ROWS:
    cells = " ".join(character(plane, row, cell) for cell in range(1, 95)).rstrip(" ")
    escaped = cells.replace("\\", "\\\\").replace('"', '\\"')
    lines.append(f'  "{plane}-{row}": "{escaped}",')

TARGET.write_text(
    "/**\n"
    " * JIS X 0213 but for the kanji of levels 1 and 2, a row of 94 cells to a line, with a\n"
    " * space between them. Made by scripts/build-gaiji-table.py.\n"
    " */\n"
    "// prettier-ignore\n"
    "export const GAIJI_ROWS: Record<string, string> = {\n" + "\n".join(lines) + "\n};\n",
    encoding="utf-8",
)
