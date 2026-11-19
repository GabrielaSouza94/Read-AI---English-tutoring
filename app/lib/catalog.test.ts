import { describe, expect, it } from "vitest";

import { estimatedMinutes, parseTestId } from "./catalog";

describe("parseTestId", () => {
  it.each([
    ["1", 1],
    ["4", 4],
    ["12", 12],
    ["0", null],
    ["-1", null],
    ["1.5", null],
    ["abc", null],
    ["", null],
    [null, null],
    ["1e3", null],
  ])("%j → %j", (value, id) => {
    expect(parseTestId(value)).toBe(id);
  });
});

describe("test catalogue", () => {
  it.each([
    [5, 4],
    [6, 4],
    [7, 4],
  ])(
    "estimates %i sentences at about %i minutes, within the walkthrough's 3 to 5",
    (n, minutes) => {
      expect(estimatedMinutes(n)).toBe(minutes);
    },
  );
});
