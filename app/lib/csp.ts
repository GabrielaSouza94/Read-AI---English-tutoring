/**
 * The Content-Security-Policy for every page (T5.1; TR-15, TRD §8.3). Scripts run only from this
 * origin, from Turnstile, or inline with the request's nonce (React Router's hydration scripts), so
 * an injected `<script>` or `onerror=` attribute does not run.
 *
 * - `blob:` scripts: the recorder's AudioWorklet is loaded from a blob URL (`~/audio/capture`).
 * - `blob:` media and connect: a recording is played back from a blob URL, and can be read back
 *   from it (the recorder E2E test does). Only this page can create its blob URLs.
 * - Styles allow inline `style` attributes (the recorder's level bar) and Google Fonts.
 * - No host names of our own: `'self'` works on workers.dev and on the own domain (§14.1).
 *
 * Runtime-neutral: entry.server.tsx sets it; the unit test checks it.
 */

export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

/** A fresh 128-bit nonce, base64. */
export function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}

export function contentSecurityPolicy(nonce: string): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", `'nonce-${nonce}'`, TURNSTILE_ORIGIN, "blob:"],
    "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    "font-src": ["'self'", "https://fonts.gstatic.com"],
    "img-src": ["'self'", "data:"],
    "media-src": ["'self'", "blob:"],
    "connect-src": ["'self'", "blob:"],
    "frame-src": [TURNSTILE_ORIGIN],
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}
