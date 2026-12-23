import type { FreeKind, PlanRefusal } from "@phos/studio-core";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnv, Env } from "../env";
import { AppError, buildErrorBody } from "../errors";
import { writeLog } from "../log";
import { accountKey } from "../revocation";
import type { HoldRequest, SettleRequest } from "./account-ledger";
import { CONFIG_STORE_NAME, type BillingSettings } from "./config-store";

/** Every metered call reads the config; a console change reaches every isolate within this long */
const CONFIG_CACHE_MS = 30_000;
const configCache = new WeakMap<object, { settings: BillingSettings; at: number }>();

export async function readBillingSettings(env: Env): Promise<BillingSettings> {
  const cached = configCache.get(env.BILLING_CONFIG);
  if (cached && Date.now() - cached.at < CONFIG_CACHE_MS) return cached.settings;
  const settings = await env.BILLING_CONFIG.get(env.BILLING_CONFIG.idFromName(CONFIG_STORE_NAME)).readCurrent();
  configCache.set(env.BILLING_CONFIG, { settings, at: Date.now() });
  return settings;
}

/** The account comes only from the verified token's `sub`, hashed; no request field can name another ledger */
export async function ledgerFor(env: Env, studioId: string) {
  return env.ACCOUNTS.get(env.ACCOUNTS.idFromName(await accountKey(studioId)));
}

function refusalError(refusal: PlanRefusal): AppError {
  return new AppError(refusal.status, refusal.code, refusal.message);
}

/**
 * Every studio route that is not an AI answer asks the ledger first: after the grace or a trial, it is refused. Free
 * uses (briefing, sheet reads, setup, Full Jarvis) are counted for the Usage tab
 */
export function requirePlan(free: (c: Context<AppEnv>) => FreeKind | null) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const refusal = await admitStudio(c.env, c.get("studioId"), free(c));
    if (refusal) return c.json(buildErrorBody(refusal.code, refusal.message, c.get("correlationId")), refusal.status);
    await next();
  });
}

export async function admitStudio(env: Env, studioId: string, free: FreeKind | null): Promise<PlanRefusal | null> {
  const settings = await readBillingSettings(env);
  return (await ledgerFor(env, studioId)).admitRequest(settings, free);
}

export type Hold = { id: string; liveSeconds: number; settle(used: SettleRequest): Promise<void>; refund(): Promise<void> };

/** Reserves the charge before the AI call; a refusal is the owner's 402. Settle after the answer, refund on any failure */
export async function holdCharge(c: Context<AppEnv>, request: HoldRequest): Promise<Hold> {
  const settings = await readBillingSettings(c.env);
  const ledger = await ledgerFor(c.env, c.get("studioId"));
  const held = await ledger.hold(settings, request);
  if (!held.ok) throw refusalError(held.refusal);
  return {
    id: held.id,
    liveSeconds: held.liveSeconds,
    settle: (used) => ledger.settleHold(settings, held.id, used),
    refund: () => ledger.refundHold(settings, held.id),
  };
}

/**
 * Runs `answer` under a hold: charged only when it returns, refunded when it throws. A ledger failure never costs the
 * owner the answer or hides the real error: an unsettled hold is charged as held when it expires, an unrefunded one too
 */
export async function metered<T>(c: Context<AppEnv>, hold: Hold, answer: () => Promise<{ value: T; used: SettleRequest }>): Promise<T> {
  let result: { value: T; used: SettleRequest };
  try {
    result = await answer();
  } catch (err) {
    await hold.refund().catch((refundError: unknown) => logLedgerFailure(c, "refund", refundError));
    throw err;
  }
  await hold.settle(result.used).catch((settleError: unknown) => logLedgerFailure(c, "settle", settleError));
  return result.value;
}

export function logLedgerFailure(c: Context<AppEnv>, step: "settle" | "refund", err: unknown): void {
  writeLog("error", "billing ledger failed", { correlationId: c.get("correlationId"), step, error: err instanceof Error ? err.message : String(err) });
}
