import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { AccountLedger } from "./billing/account-ledger";
import type { BillingConfigStore } from "./billing/config-store";

export type Env = {
  ENVIRONMENT: "development" | "staging" | "production";
  // Comma-separated OAuth client ids (Mac app, web) accepted as the ID token audience
  GOOGLE_CLIENT_IDS: string;
  // Comma-separated Google account ids (`sub`) that are suspended
  DENYLISTED_ACCOUNTS: string;
  GEMINI_API_KEY?: string;
  // Demo WhatsApp key, limited to the demo session in OpenWA: used when the owner enters a connection ID with no key
  WHATSAPP_DEMO_KEY?: string;
  ASK_RATE_LIMITER: RateLimit;
  LIVE_TOKEN_RATE_LIMITER: RateLimit;
  TOOLS_RATE_LIMITER: RateLimit;
  // Lower than the tools limit: bursts from the shared studio number are what get it banned
  WHATSAPP_RATE_LIMITER: RateLimit;
  // MCP OAuth grants (encrypted by the provider) and per-account sign-out cutoffs; no studio data
  OAUTH_KV: KVNamespace;
  // Injected by the OAuth provider into every non-MCP request
  OAUTH_PROVIDER: OAuthHelpers;
  // Google web client that signs in Claude and ChatGPT; the secret is a Worker secret
  GOOGLE_WEB_CLIENT_ID?: string;
  GOOGLE_WEB_CLIENT_SECRET?: string;
  // Per IP on /authorize, /callback, /token and /register; per grant on /mcp
  OAUTH_RATE_LIMITER: RateLimit;
  MCP_RATE_LIMITER: RateLimit;
  // One plan and usage ledger per account, named by SHA-256 of `sub` (T12)
  ACCOUNTS: DurableObjectNamespace<AccountLedger>;
  // One versioned store of billing prices and rules, and the sealed Razorpay keys
  BILLING_CONFIG: DurableObjectNamespace<BillingConfigStore>;
  // 32 random bytes in base64 that seal the Razorpay keys in BILLING_CONFIG; a Worker secret
  CONFIG_MASTER_KEY?: string;
};

export type AppEnv = { Bindings: Env; Variables: { correlationId: string; studioId: string; googleAccessToken: string } };

export function parseList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}
