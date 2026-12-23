import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { buildApp } from "../src/app";
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Env } from "../src/env";
import { buildWorker } from "../src/worker";
import { AccountLedger } from "../src/billing/account-ledger";
import { BillingConfigStore } from "../src/billing/config-store";
import { createNamespace } from "./durable";

export const CLIENT_ID = "mac-client.apps.googleusercontent.com";
export const STUDIO_ID = "112233445566778899000";

const signingKeys = await generateKeyPair("RS256");
const googleJwk = { ...(await exportJWK(signingKeys.publicKey)), kid: "google-test", alg: "RS256" };

export const app = buildApp(createLocalJWKSet({ keys: [googleJwk] }));
/** The full Worker with the OAuth provider in front, for MCP tests */
export const worker = buildWorker(createLocalJWKSet({ keys: [googleJwk] }));
export const WEB_CLIENT_ID = "web-client.apps.googleusercontent.com";

export function allowAll(): RateLimit {
  return { limit: async () => ({ success: true }) };
}

/** In-memory stand-in for Workers KV with the calls the Worker and the OAuth provider make */
export function createMemoryKV(): KVNamespace & { store: Map<string, string> } {
  const store = new Map<string, string>();
  const kv = {
    store,
    get: async (key: string, type?: unknown) => {
      const value = store.get(key) ?? null;
      const wanted = typeof type === "object" && type !== null ? (type as { type?: string }).type : type;
      return value !== null && wanted === "json" ? JSON.parse(value) : value;
    },
    put: async (key: string, value: string) => void store.set(key, value),
    delete: async (key: string) => void store.delete(key),
    list: async ({ prefix = "" }: { prefix?: string } = {}) => ({
      keys: [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
      cacheStatus: null,
    }),
  };
  return kv as unknown as KVNamespace & { store: Map<string, string> };
}

/**
 * Billing Durable Objects for one test: pass the same pair to several `buildEnv` calls to keep one ledger across requests.
 * The objects read the env given to `bind`, so the config store sees that env's CONFIG_MASTER_KEY
 */
export function buildBilling() {
  let bound: Env | undefined;
  const envOf = () => {
    if (!bound) throw new Error("billing namespaces used before buildEnv bound them");
    return bound;
  };
  return {
    ACCOUNTS: createNamespace((ctx, env) => new AccountLedger(ctx, env), envOf),
    BILLING_CONFIG: createNamespace((ctx, env) => new BillingConfigStore(ctx, env), envOf),
    bind(env: Env) {
      bound = env;
    },
  };
}

export function buildEnv(overrides: Partial<Env> & { billing?: ReturnType<typeof buildBilling> } = {}): Env {
  const { billing = buildBilling(), ...rest } = overrides;
  const env: Env = {
    ACCOUNTS: billing.ACCOUNTS as unknown as Env["ACCOUNTS"],
    BILLING_CONFIG: billing.BILLING_CONFIG as unknown as Env["BILLING_CONFIG"],
    ENVIRONMENT: "staging",
    GOOGLE_CLIENT_IDS: `web-client.apps.googleusercontent.com, ${CLIENT_ID}`,
    DENYLISTED_ACCOUNTS: "",
    ASK_RATE_LIMITER: allowAll(),
    LIVE_TOKEN_RATE_LIMITER: allowAll(),
    TOOLS_RATE_LIMITER: allowAll(),
    WHATSAPP_RATE_LIMITER: allowAll(),
    OAUTH_KV: createMemoryKV(),
    // Requests sent straight to the app skip the provider, so its helpers are stood in for: no AI app grants
    OAUTH_PROVIDER: { listUserGrants: async () => ({ items: [] }), revokeGrant: async () => undefined } as unknown as OAuthHelpers,
    GOOGLE_WEB_CLIENT_ID: WEB_CLIENT_ID,
    GOOGLE_WEB_CLIENT_SECRET: "test-web-client-secret",
    OAUTH_RATE_LIMITER: allowAll(),
    MCP_RATE_LIMITER: allowAll(),
    ...rest,
  };
  billing.bind(env);
  return env;
}

export function signIdToken(claims: JWTPayload = {}, key = signingKeys.privateKey) {
  return new SignJWT({ sub: STUDIO_ID, aud: CLIENT_ID, iss: "https://accounts.google.com", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "google-test" })
    .setIssuedAt(typeof claims.iat === "number" ? claims.iat : undefined)
    .setExpirationTime(typeof claims.exp === "number" ? claims.exp : "1h")
    .sign(key);
}
