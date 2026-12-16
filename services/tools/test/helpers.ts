import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { buildApp } from "../src/app";
import type { Env } from "../src/env";

export const CLIENT_ID = "mac-client.apps.googleusercontent.com";
export const STUDIO_ID = "112233445566778899000";

const signingKeys = await generateKeyPair("RS256");
const googleJwk = { ...(await exportJWK(signingKeys.publicKey)), kid: "google-test", alg: "RS256" };

export const app = buildApp(createLocalJWKSet({ keys: [googleJwk] }));

export function allowAll(): RateLimit {
  return { limit: async () => ({ success: true }) };
}

export function buildEnv(overrides: Partial<Env> = {}): Env {
  return {
    ENVIRONMENT: "staging",
    GOOGLE_CLIENT_IDS: `web-client.apps.googleusercontent.com, ${CLIENT_ID}`,
    DENYLISTED_ACCOUNTS: "",
    ASK_RATE_LIMITER: allowAll(),
    LIVE_TOKEN_RATE_LIMITER: allowAll(),
    TOOLS_RATE_LIMITER: allowAll(),
    ...overrides,
  };
}

export function signIdToken(claims: JWTPayload = {}, key = signingKeys.privateKey) {
  return new SignJWT({ sub: STUDIO_ID, aud: CLIENT_ID, iss: "https://accounts.google.com", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "google-test" })
    .setIssuedAt()
    .setExpirationTime(typeof claims.exp === "number" ? claims.exp : "1h")
    .sign(key);
}
