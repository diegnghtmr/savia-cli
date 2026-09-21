// The three D5 renderers: table (aligned columns, no ANSI colors -- keeping
// it simple is an explicit brief decision), JSON (the API payload as
// received, pretty-printed, stable key order -- callers pass the raw items
// straight through, never a reshaped object), and CSV (RFC 4180 field
// quoting). All three take the already-formatted string a row's column
// should show; money/date formatting (src/output/intl-format.mts) happens
// in the caller's Column.value, never here, so JSON (built straight from the
// raw items, bypassing Column entirely) is never touched by it.

export interface Column<T> {
  header: string;
  value: (row: T) => string;
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

/** Aligned columns with a header row. Trailing padding on the last column is trimmed off each line. */
export function renderTable<T>(rows: readonly T[], columns: readonly Column<T>[]): string {
  const headerCells = columns.map((column) => column.header);
  const bodyCells = rows.map((row) => columns.map((column) => column.value(row)));
  const widths = columns.map((_, index) =>
    Math.max(headerCells[index].length, ...bodyCells.map((cells) => cells[index].length)),
  );
  const formatLine = (cells: readonly string[]) =>
    cells
      .map((cell, index) => pad(cell, widths[index]))
      .join("  ")
      .trimEnd();
  return `${[headerCells, ...bodyCells].map(formatLine).join("\n")}\n`;
}

/** The raw items, pretty-printed with `JSON.stringify`'s natural (insertion order) key order. Never reformats a value. */
export function renderJson(items: readonly unknown[]): string {
  return `${JSON.stringify(items, null, 2)}\n`;
}

// RFC 4180 field quoting: a field containing a comma, a double quote, or a
// line break is wrapped in double quotes, with every internal double quote
// doubled. Line endings between records use "\n" (not RFC 4180's CRLF), to
// match every other newline-terminated output this CLI already produces.
function csvField(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** A header row plus one row per item, RFC 4180-quoted. */
export function renderCsv<T>(rows: readonly T[], columns: readonly Column<T>[]): string {
  const headerLine = columns.map((column) => csvField(column.header)).join(",");
  const bodyLines = rows.map((row) => columns.map((column) => csvField(column.value(row))).join(","));
  return `${[headerLine, ...bodyLines].join("\n")}\n`;
}
