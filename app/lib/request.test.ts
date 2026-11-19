import { describe, expect, it } from "vitest";

import { type ApiErrorBody, apiError } from "./errors";
import {
  finaliseResponse,
  REQUEST_ID_HEADER,
  routeOf,
  SECURITY_HEADERS,
  withRequestId,
} from "./request";

const url = (path: string) => new URL(`https://read-ai.example${path}`);

describe("withRequestId", () => {
  it("replaces a request id sent by the client", () => {
    const request = new Request("https://read-ai.example/", {
      headers: { [REQUEST_ID_HEADER]: "spoofed" },
    });
    expect(withRequestId(request, "ours").headers.get(REQUEST_ID_HEADER)).toBe("ours");
  });
});

describe("routeOf", () => {
  it("drops the query string, which can hold a searched name", () => {
    expect(routeOf(url("/portal?q=Ana%20Souza"))).toBe("/portal");
  });
});

describe("finaliseResponse", () => {
  it("adds the request id header", () => {
    const response = finaliseResponse(new Response("ok"), url("/"), "req-1");
    expect(response.headers.get(REQUEST_ID_HEADER)).toBe("req-1");
  });

  it("adds the security headers to pages and API responses (T6.4)", () => {
    for (const path of ["/", "/api/health", "/api/export/results.csv"]) {
      const response = finaliseResponse(new Response("ok"), url(path), "req-1");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
      expect(response.headers.get("permissions-policy")).toMatch(
        /^microphone=\(self\), camera=\(\)/,
      );
    }
    expect(Object.keys(SECURITY_HEADERS)).toHaveLength(4);
  });

  it("keeps a header a route set itself", () => {
    const own = new Response("ok", { headers: { "Referrer-Policy": "no-referrer" } });
    expect(finaliseResponse(own, url("/"), "r").headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("turns a plain-text 500 from an API route into S-1 JSON with the request id", async () => {
    const response = finaliseResponse(
      new Response("Unexpected Server Error", { status: 500 }),
      url("/api/debug/error"),
      "req-2",
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: {
        code: "INTERNAL",
        message: "Something went wrong. Please try again.",
        retryable: true,
        requestId: "req-2",
      },
    });
  });

  it("keeps an API route's own JSON error", async () => {
    const response = finaliseResponse(
      apiError("PROVIDER_ERROR", "Scorer failed", { retryable: true }),
      url("/api/attempts"),
      "req-3",
    );
    expect(response.status).toBe(502);
    expect(((await response.json()) as ApiErrorBody).error.code).toBe("PROVIDER_ERROR");
  });

  it("leaves page errors to the React error boundary", async () => {
    const response = finaliseResponse(
      new Response("<html>Oops</html>", { status: 500, headers: { "content-type": "text/html" } }),
      url("/portal"),
      "req-4",
    );
    expect(await response.text()).toBe("<html>Oops</html>");
  });
});
