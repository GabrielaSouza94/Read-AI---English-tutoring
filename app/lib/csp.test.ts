import { describe, expect, it } from "vitest";

import { contentSecurityPolicy, newNonce } from "./csp";

const directive = (policy: string, name: string) =>
  policy
    .split("; ")
    .find((d) => d.startsWith(`${name} `))
    ?.split(" ")
    .slice(1);

describe("contentSecurityPolicy", () => {
  const policy = contentSecurityPolicy("abc123");

  it("scripts: self, the nonce, Turnstile and blob: only; never unsafe-inline or unsafe-eval", () => {
    expect(directive(policy, "script-src")).toEqual([
      "'self'",
      "'nonce-abc123'",
      "https://challenges.cloudflare.com",
      "blob:",
    ]);
    expect(policy).not.toMatch(/script-src[^;]*unsafe/);
  });

  it("no plugins, no framing, forms and base URL stay on this origin", () => {
    expect(directive(policy, "object-src")).toEqual(["'none'"]);
    expect(directive(policy, "frame-ancestors")).toEqual(["'none'"]);
    expect(directive(policy, "form-action")).toEqual(["'self'"]);
    expect(directive(policy, "base-uri")).toEqual(["'self'"]);
  });

  it("names no host of our own (domain-ready)", () => {
    expect(policy).not.toMatch(/workers\.dev|read-ai/);
  });
});

describe("newNonce", () => {
  it("is 16 random bytes in base64, new each time", () => {
    const a = newNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(newNonce()).not.toBe(a);
  });
});
