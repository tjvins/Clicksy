export type Env = {
  ENVIRONMENT: "development" | "staging" | "production";
  // Comma-separated OAuth client ids (Mac app, web) accepted as the ID token audience
  GOOGLE_CLIENT_IDS: string;
  // Comma-separated Google account ids (`sub`) that are suspended
  DENYLISTED_ACCOUNTS: string;
  GEMINI_API_KEY?: string;
  ASK_RATE_LIMITER: RateLimit;
  LIVE_TOKEN_RATE_LIMITER: RateLimit;
  TOOLS_RATE_LIMITER: RateLimit;
  // MCP OAuth grants (encrypted by the provider) and per-account sign-out cutoffs; no studio data
  OAUTH_KV: KVNamespace;
};

export type AppEnv = { Bindings: Env; Variables: { correlationId: string; studioId: string; googleAccessToken: string } };

export function parseList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}
