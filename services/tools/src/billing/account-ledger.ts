import {
  admit,
  aiCostMicroPaise,
  createLedger,
  creditPack,
  describeUsage,
  grantTeam,
  questionsForAnswer,
  refreshLedger,
  refund,
  reserve,
  settle,
  startYearly,
  todayInTimeZone,
  type CalendarDate,
  type FreeKind,
  type GeminiTokens,
  type LedgerChange,
  type LedgerEvent,
  type LedgerState,
  type PlanRefusal,
  type Reserved,
  type UsageView,
} from "@phos/studio-core";
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import type { BillingSettings } from "./config-store";

export type HoldRequest = { kind: "question" } | { kind: "drop" } | { kind: "live"; maxSeconds: number };
export type SettleRequest = { kind: "question"; tokens: GeminiTokens; hasReadDocument: boolean } | { kind: "drop"; tokens: GeminiTokens } | { kind: "live"; seconds: number };

/**
 * The plan and usage ledger of one account, named by SHA-256 of the Google `sub` (no studio data). A Durable Object
 * runs one request at a time, and every method mutates the in-memory ledger without awaiting in between, so two Macs
 * can never both spend the last question. Every change is stored with its append-only events
 */
export class AccountLedger extends DurableObject<Env> {
  private state: LedgerState | undefined;
  private eventCount = 0;
  private readonly loaded: Promise<void>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.loaded = ctx.blockConcurrencyWhile(async () => {
      this.state = await ctx.storage.get<LedgerState>("ledger");
      this.eventCount = (await ctx.storage.get<number>("eventCount")) ?? 0;
    });
  }

  async hold(settings: BillingSettings, request: HoldRequest): Promise<Reserved> {
    const { change, today } = await this.begin(settings);
    const id = crypto.randomUUID();
    const charge = request.kind === "live" ? request : { kind: request.kind, questions: request.kind === "drop" ? change.state.plan.terms.dropWeight : 1 };
    const result = reserve(change, charge, id, today, Date.now(), settings.config.enforcement);
    this.commit(change);
    return result;
  }

  async settleHold(settings: BillingSettings, id: string, used: SettleRequest): Promise<void> {
    const { change, today } = await this.begin(settings);
    const { terms } = change.state.plan;
    const cost = used.kind === "live" ? 0 : aiCostMicroPaise(terms, used.tokens);
    const questions = used.kind === "question" ? questionsForAnswer(terms, used.tokens, used.hasReadDocument) : used.kind === "drop" ? terms.dropWeight : 0;
    settle(change, id, { questions, liveSeconds: used.kind === "live" ? used.seconds : 0, aiCostMicroPaise: cost }, today);
    this.commit(change);
  }

  async refundHold(settings: BillingSettings, id: string): Promise<void> {
    const { change } = await this.begin(settings);
    refund(change, id);
    this.commit(change);
  }

  async admitRequest(settings: BillingSettings, free: FreeKind | null): Promise<PlanRefusal | null> {
    const { change, today } = await this.begin(settings);
    const refusal = admit(change, free, today, settings.config.enforcement);
    this.commit(change);
    return refusal;
  }

  async readUsage(settings: BillingSettings): Promise<UsageView> {
    const { change, today } = await this.begin(settings);
    this.commit(change);
    return describeUsage(change.state, today, settings.config.enforcement);
  }

  /** A paid yearly plan or renewal (T14 calls this from the verified webhook) */
  async creditYearly(settings: BillingSettings): Promise<void> {
    const { change, today } = await this.begin(settings);
    startYearly(change, settings.config, settings.version, today);
    this.commit(change);
  }

  /** A paid recharge pack (T14); the pack comes from the config by id, never from the request's numbers */
  async creditPackById(settings: BillingSettings, packId: string): Promise<void> {
    const pack = settings.config.packs.find((entry) => entry.id === packId);
    if (!pack) throw new Error(`no billing pack ${packId} in config version ${settings.version}`);
    const { change } = await this.begin(settings);
    creditPack(change, pack);
    this.commit(change);
  }

  /** Billing off for this person, set only from the Operator Console (T13) */
  async grantTeamPlan(settings: BillingSettings, endsOn: CalendarDate | null): Promise<void> {
    const { change, today } = await this.begin(settings);
    grantTeam(change, settings.config, settings.version, today, endsOn);
    this.commit(change);
  }

  /** Brings the ledger to today; the first call for an account starts its trial */
  private async begin(settings: BillingSettings): Promise<{ change: LedgerChange; today: CalendarDate }> {
    await this.loaded;
    const now = Date.now();
    const zone = this.state?.plan.terms.timeZone ?? settings.config.timeZone;
    const today = todayInTimeZone(zone, new Date(now));
    const change: LedgerChange = this.state ? { state: this.state, events: [] } : createLedger(settings.config, settings.version, today);
    refreshLedger(change, settings.config, settings.version, today, now);
    return { change, today };
  }

  /**
   * Synchronous up to the write, so no other request sees a half-applied change. Not awaited on purpose: the Durable
   * Object's output gate holds the reply until the write is durable, and a failed write restarts the object
   */
  private commit(change: LedgerChange): void {
    this.state = change.state;
    const at = new Date().toISOString();
    const entries: Record<string, LedgerState | number | (LedgerEvent & { at: string })> = { ledger: change.state };
    for (const event of change.events) {
      this.eventCount += 1;
      entries[`event:${String(this.eventCount).padStart(10, "0")}`] = { ...event, at };
    }
    entries.eventCount = this.eventCount;
    void this.ctx.storage.put(entries);
  }
}
