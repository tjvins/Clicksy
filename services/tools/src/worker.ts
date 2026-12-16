import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import type { JWTVerifyGetKey } from "jose";
import { buildApp } from "./app";
import type { Env } from "./env";
import { mcpHandler } from "./mcp";
import { exchangeGoogleTokens, MCP_SCOPE } from "./oauth";

const OAUTH_PATHS = new Set(["/authorize", "/callback", "/token", "/register"]);
// The provider refreshes a grant through Google at most this long after the last use
const GRANT_IDLE_SECONDS = 30 * 86_400;

/** The whole Worker: the OAuth provider guards `/mcp` and serves `/token` and `/register`; every other path is the app */
export function buildWorker(getGoogleKey: JWTVerifyGetKey) {
  const app = buildApp(getGoogleKey);
  const providers = new Map<string, OAuthProvider<Env>>();
  // The resource URL must be the exact `/mcp` URL clients use, so it comes from the host each request reached
  const providerFor = (origin: string) => {
    const existing = providers.get(origin);
    if (existing) return existing;
    const created = buildProvider(origin, app.fetch);
    providers.set(origin, created);
    return created;
  };
  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      const { pathname, origin } = new URL(request.url);
      if (OAUTH_PATHS.has(pathname)) {
        // Unauthenticated by nature, so limited per client IP
        const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
        const { success } = await env.OAUTH_RATE_LIMITER.limit({ key: ip });
        if (!success) return Response.json({ error: "temporarily_unavailable", error_description: "Too many requests. Try again in a minute" }, { status: 429 });
      }
      // A copy per request: the provider fills `env.OAUTH_PROVIDER` only when unset, and Workers reuse `env` across
      // requests, so a shared object would keep the first origin's helpers
      return providerFor(origin).fetch(request, { ...env }, ctx);
    },
  };
}

function buildProvider(origin: string, appFetch: (request: Request, env: Env, ctx: ExecutionContext) => Response | Promise<Response>) {
  return new OAuthProvider<Env>({
    resourceMetadata: { resource: `${origin}/mcp`, resource_name: "Clicksy" },
    apiRoute: "/mcp",
    apiHandler: mcpHandler,
    defaultHandler: { fetch: (request, env, ctx) => appFetch(request, env, ctx) },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
    clientRegistrationEndpoint: "/register",
    scopesSupported: [MCP_SCOPE],
    refreshTokenIdleTTL: GRANT_IDLE_SECONDS,
    tokenExchangeCallback: exchangeGoogleTokens,
  });
}
