import { billingConfigSchema, DEFAULT_BILLING_CONFIG, type BillingConfig } from "@phos/studio-core";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import type { Env } from "../env";
import { open, seal, type Sealed } from "./envelope";

export type BillingSettings = { version: number; config: BillingConfig };
/** Who changed the config, kept with every version for the console's audit (T13) */
export type ConfigAuthor = { operator: string; ip: string };
type StoredVersion = BillingSettings & ConfigAuthor & { at: string };

const razorpayKeysSchema = z.strictObject({
  keyId: z.string().regex(/^rzp_(test|live)_[A-Za-z0-9]{6,32}$/),
  keySecret: z.string().min(8).max(128),
  webhookSecret: z.string().min(8).max(128),
});
export type RazorpayKeys = z.infer<typeof razorpayKeysSchema>;

/** The one instance's name: billing config is global, not per account */
export const CONFIG_STORE_NAME = "global";

/**
 * Versioned billing prices and rules, and the Razorpay keys sealed under `CONFIG_MASTER_KEY`. Seeded with the PRD 3.15
 * values on first read; after that only the Operator Console (T13) changes them, each change a new version
 */
export class BillingConfigStore extends DurableObject<Env> {
  async readCurrent(): Promise<BillingSettings> {
    const current = await this.ctx.storage.get<number>("current");
    if (current !== undefined) {
      const stored = await this.ctx.storage.get<StoredVersion>(versionKey(current));
      if (!stored) throw new Error(`billing config version ${current} is missing from storage`);
      return { version: stored.version, config: stored.config };
    }
    return this.store(DEFAULT_BILLING_CONFIG, 1, { operator: "seed", ip: "" });
  }

  /** Refuses anything outside the schema's bounds, so a typo never reaches a price */
  async saveConfig(value: unknown, author: ConfigAuthor): Promise<BillingSettings> {
    const config = billingConfigSchema.parse(value);
    const { version } = await this.readCurrent();
    return this.store(config, version + 1, author);
  }

  async setRazorpayKeys(value: unknown, author: ConfigAuthor): Promise<void> {
    const keys = razorpayKeysSchema.parse(value);
    const sealed = await seal(JSON.stringify(keys), this.masterKey());
    await this.ctx.storage.put({ razorpay: { sealed, setBy: author.operator, ip: author.ip, at: new Date().toISOString() } });
  }

  /** For the Worker's own Razorpay calls only; never returned to any client */
  async readRazorpayKeys(): Promise<RazorpayKeys | null> {
    const stored = await this.ctx.storage.get<{ sealed: Sealed }>("razorpay");
    if (!stored) return null;
    return razorpayKeysSchema.parse(JSON.parse(await open(stored.sealed, this.masterKey())));
  }

  private masterKey(): string {
    const key = this.env.CONFIG_MASTER_KEY;
    if (!key) throw new Error("CONFIG_MASTER_KEY is not set; Razorpay keys cannot be sealed or opened");
    return key;
  }

  private async store(config: BillingConfig, version: number, author: ConfigAuthor): Promise<BillingSettings> {
    const stored: StoredVersion = { version, config, ...author, at: new Date().toISOString() };
    await this.ctx.storage.put({ [versionKey(version)]: stored, current: version });
    return { version, config };
  }
}

function versionKey(version: number): string {
  return `version:${String(version).padStart(6, "0")}`;
}
