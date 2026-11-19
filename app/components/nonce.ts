/**
 * The request's CSP nonce (`~/lib/csp`), from entry.server.tsx to the root layout's `<Scripts>`
 * and `<ScrollRestoration>`. Undefined in the browser: the nonce only matters in the server's HTML.
 */
import { createContext, useContext } from "react";

export const NonceContext = createContext<string | undefined>(undefined);

export const useNonce = () => useContext(NonceContext);
