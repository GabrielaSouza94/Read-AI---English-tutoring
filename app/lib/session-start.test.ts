import { describe, expect, it } from "vitest";

import { readGroupCodeCookie } from "./session-start";

const withCookie = (cookie?: string) =>
  new Request("https://read-ai.example/", cookie ? { headers: { cookie } } : {});

describe("readGroupCodeCookie", () => {
  it("reads the group code among other cookies", () => {
    expect(readGroupCodeCookie(withCookie("a=1; group_code=ENG-2026B; b=2"))).toBe("ENG-2026B");
  });

  it("is null without the cookie, or with an invalid code", () => {
    expect(readGroupCodeCookie(withCookie())).toBeNull();
    expect(readGroupCodeCookie(withCookie("group_code=<script>"))).toBeNull();
  });
});
