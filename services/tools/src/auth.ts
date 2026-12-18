import { createMiddleware } from "hono/factory";
import { errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { parseList, type AppEnv } from "./env";
import { buildErrorBody } from "./errors";
import { verifyAccessToken } from "./google";
import { writeLog } from "./log";
import { isSignedOut } from "./revocation";

const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

// Studio identity comes only from the verified token's `sub`; no route reads it from the request
export function requireGoogleUser(getGoogleKey: JWTVerifyGetKey) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const correlationId = c.get("correlationId");
    const audiences = parseList(c.env.GOOGLE_CLIENT_IDS);
    if (audiences.length === 0) throw new Error("GOOGLE_CLIENT_IDS is empty; cannot verify ID tokens");

    const token = c.req.header("Authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) return c.json(buildErrorBody("UNAUTHENTICATED", "Sign in with Google to continue", correlationId), 401);

    const verified = await verifySub(token, getGoogleKey, audiences, correlationId);
    const sub = verified?.sub;
    if (!sub) return c.json(buildErrorBody("UNAUTHENTICATED", "Your sign-in is not valid. Sign in again", correlationId), 401);

    if (parseList(c.env.DENYLISTED_ACCOUNTS).includes(sub)) {
      writeLog("warn", "denylisted account refused", { correlationId, studioId: sub });
      return c.json(buildErrorBody("ACCOUNT_SUSPENDED", "This account is suspended", correlationId), 403);
    }
    if (await isSignedOut(c.env, sub, verified.iat)) {
      writeLog("info", "id token from before sign out everywhere refused", { correlationId, studioId: sub });
      return c.json(buildErrorBody("SIGNED_OUT", "You signed out everywhere. Sign in again", correlationId), 401);
    }
    c.set("studioId", sub);
    await next();
  });
}

async function verifySub(token: string, getGoogleKey: JWTVerifyGetKey, audiences: string[], correlationId: string) {
  try {
    const { payload } = await jwtVerify(token, getGoogleKey, {
      issuer: GOOGLE_ISSUERS,
      audience: audiences,
      algorithms: ["RS256"],
      requiredClaims: ["sub", "exp", "iat"],
    });
    return payload.sub && payload.iat !== undefined ? { sub: payload.sub, iat: payload.iat } : null;
  } catch (err) {
    // Only problems with the token itself become 401; a Google key endpoint outage stays a 500 so it alerts
    if (!isTokenProblem(err)) throw err;
    writeLog("info", "id token rejected", { correlationId, reason: err.code });
    return null;
  }
}

const TOKEN_PROBLEMS = [
  errors.JWTExpired,
  errors.JWTClaimValidationFailed,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JOSEAlgNotAllowed,
  errors.JWKSNoMatchingKey,
];

function isTokenProblem(err: unknown): err is errors.JOSEError {
  return TOKEN_PROBLEMS.some((problem) => err instanceof problem);
}

export function limitPerStudio(limiter: "ASK_RATE_LIMITER" | "LIVE_TOKEN_RATE_LIMITER" | "TOOLS_RATE_LIMITER" | "WHATSAPP_RATE_LIMITER") {
  return createMiddleware<AppEnv>(async (c, next) => {
    const { success } = await c.env[limiter].limit({ key: c.get("studioId") });
    if (!success) {
      return c.json(buildErrorBody("RATE_LIMITED", "Too many requests. Try again in a minute", c.get("correlationId")), 429);
    }
    await next();
  });
}

export const ACCESS_TOKEN_HEADER = "X-Google-Access-Token";

// Routes that read the owner's Drive need their Google access token too; it must match the signed-in account
export function requireGoogleAccess() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const correlationId = c.get("correlationId");
    const token = c.req.header(ACCESS_TOKEN_HEADER)?.trim();
    if (!token) return c.json(buildErrorBody("GOOGLE_ACCESS_MISSING", "Connect Google to continue", correlationId), 401);
    const isValid = await verifyAccessToken(token, c.get("studioId"), parseList(c.env.GOOGLE_CLIENT_IDS));
    if (!isValid) {
      writeLog("warn", "google access token rejected", { correlationId, studioId: c.get("studioId") });
      return c.json(buildErrorBody("GOOGLE_TOKEN_INVALID", "Your Google access is not valid. Sign in again", correlationId), 401);
    }
    c.set("googleAccessToken", token);
    await next();
  });
}
