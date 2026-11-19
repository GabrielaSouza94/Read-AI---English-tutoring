import { describe, expect, it } from "vitest";

import { BOM, csvCell, parseCsv, toCsv } from "./csv";

describe("csvCell", () => {
  it("leaves plain text and numbers alone", () => {
    expect(csvCell("Ana S. · K7Q2")).toBe("Ana S. · K7Q2");
    expect(csvCell(97.5)).toBe("97.5");
    expect(csvCell(0)).toBe("0");
  });

  it("quotes commas, quotes and line breaks, doubling the quotes", () => {
    expect(csvCell("slow, then fast")).toBe('"slow, then fast"');
    expect(csvCell('she said "hi"')).toBe('"she said ""hi"""');
    expect(csvCell("line one\nline two")).toBe('"line one\nline two"');
    expect(csvCell("a\r\nb")).toBe('"a\r\nb"');
  });

  it("disarms cells a spreadsheet would run as a formula", () => {
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\tx")).toBe("'\tx");
    expect(csvCell("a=b")).toBe("a=b");
  });

  it("writes empty for null and undefined, Yes and No for booleans", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(true)).toBe("Yes");
    expect(csvCell(false)).toBe("No");
  });
});

describe("toCsv", () => {
  it("starts with a byte order mark and ends every row with CRLF", () => {
    expect(toCsv(["A", "B"], [[1, "x,y"]])).toBe(`${BOM}A,B\r\n1,"x,y"\r\n`);
  });
});

describe("parseCsv (T6.9)", () => {
  it("reads back what toCsv writes: quotes, commas, line breaks, booleans, formula prefix", () => {
    const rows = [
      ["Ana S. · K7Q2", 1, 120.5, true, 'She said "hi", then\r\nstopped', "=SUM(A1)", null],
      ["Bo B. · AB12", 4, 0, false, "", "-3", ""],
    ];
    const text = toCsv(["Participant", "Test", "WCPM", "Trusted", "Note", "Odd", "Empty"], rows);
    expect(parseCsv(text)).toEqual([
      {
        Participant: "Ana S. · K7Q2",
        Test: "1",
        WCPM: "120.5",
        Trusted: "Yes",
        Note: 'She said "hi", then\r\nstopped',
        Odd: "=SUM(A1)",
        Empty: "",
      },
      {
        Participant: "Bo B. · AB12",
        Test: "4",
        WCPM: "0",
        Trusted: "No",
        Note: "",
        Odd: "-3",
        Empty: "",
      },
    ]);
  });

  it("takes LF files and files without a byte order mark, and skips blank lines", () => {
    expect(parseCsv("a,b\nx,y\n\n")).toEqual([{ a: "x", b: "y" }]);
    expect(parseCsv("a,b")).toEqual([]);
    expect(parseCsv("'kept,b\n'plain,2")).toEqual([{ "'kept": "'plain", b: "2" }]);
  });
});
