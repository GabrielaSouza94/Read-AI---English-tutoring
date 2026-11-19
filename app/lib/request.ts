/**
 * Per-request plumbing for the Worker entry (T0.4): a request id on every request and response,
 * and S-1 JSON in place of React Router's plain-text 500 on API routes.
 */
import { internalError } from "./errors";

export const REQUEST_ID_HEADER = "x-request-id";

/** The request with our own id. A client-supplied `x-request-id` is replaced, never trusted. */
export function withRequestId(request: Request, requestId: string): Request {
  const headers = new Headers(request.headers);
  headers.set(REQUEST_ID_HEADER, requestId);
  return new Request(request, { headers });
}

export function requestIdOf(request: Request): string | undefined {
  return request.headers.get(REQUEST_ID_HEADER) ?? undefined;
}

export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/**
 * The pathname only. Query strings are dropped, because a portal search can carry a participant
 * name (BR-15).
 */
export function routeOf(url: URL): string {
  return url.pathname;
}

/**
 * Security headers on every response (T6.4; TRD §8.3). The Content-Security-Policy is set per page
 * in entry.server.tsx, with its nonce. HSTS waits for the own domain (T7.4).
 * - Referrer-Policy: other sites (Google Fonts, Turnstile) get the origin only, never a portal URL
 *   with a searched name in it.
 * - Permissions-Policy: the microphone for this site only; no camera, location or payments.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "microphone=(self), camera=(), geolocation=(), payment=(), usb=()",
};

export function finaliseResponse(response: Response, url: URL, requestId: string): Response {
  const isJson = response.headers.get("content-type")?.includes("application/json") ?? false;
  const result =
    response.status >= 500 && isApiPath(url.pathname) && !isJson
      ? internalError(requestId)
      : new Response(response.body, response); // a copy, so the headers are mutable
  result.headers.set(REQUEST_ID_HEADER, requestId);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!result.headers.has(name)) result.headers.set(name, value);
  }
  return result;
}
