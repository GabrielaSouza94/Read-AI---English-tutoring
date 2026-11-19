/**
 * CSV for the portal exports (T4.3; BR-13, TR-12): RFC 4180 quoting, CRLF line ends and a UTF-8
 * byte order mark so Excel reads accents correctly. Cells that a spreadsheet would run as a
 * formula (starting with =, +, -, @, tab or carriage return) get a leading apostrophe.
 */
export type CsvValue = string | number | boolean | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  let text = typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export const BOM = "﻿";

/** The whole file: the header row, then one row per record. */
export function toCsv(headers: readonly string[], rows: CsvValue[][]): string {
  return BOM + [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** A download response for a CSV file. */
export function csvResponse(filename: string, body: string): Response {
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Reads a file written by `toCsv` (T6.9): RFC 4180 quoting, CRLF or LF, an optional byte order
 * mark, and the apostrophe `csvCell` puts before a formula-like cell is taken off again. Returns
 * one object per row, keyed by the header.
 */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const body = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        cell += c;
      }
    } else if (c === '"' && cell === "") {
      quoted = true;
    } else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && body[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += c;
    }
  }
  if (cell !== "" || row.length > 0) rows.push([...row, cell]);
  const unprefix = (value: string) =>
    value.startsWith("'") && FORMULA_START.test(value.slice(1)) ? value.slice(1) : value;
  const [headers = [], ...records] = rows;
  return records
    .filter((r) => r.some((value) => value !== ""))
    .map((r) => Object.fromEntries(headers.map((h, i) => [h, unprefix(r[i] ?? "")])));
}
