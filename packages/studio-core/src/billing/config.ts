import { z } from "zod";

/** Whole numbers inside operator-set bounds: a typo in the console (₹0, a million questions) is refused, never stored */
const count = (max: number) => z.number().int().min(0).max(max);
const paise = (min: number, max: number) => z.number().int().min(min).max(max);

const packSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,32}$/),
  label: z.string().trim().min(1).max(40),
  pricePaise: paise(100, 1_00_000_00),
  questions: count(10_000),
  liveMinutes: count(6_000),
  isActive: z.boolean(),
});

const isTimeZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/**
 * Every price and rule of PRD 3.15, set by the operator in the console (T13) and stored versioned in the Config
 * Durable Object. Amounts are integer paise, GST included
 */
export const billingConfigSchema = z
  .strictObject({
    /** Month resets, plan ends and "today" are counted in this zone */
    timeZone: z.string().min(1).max(64).refine(isTimeZone, "not a time zone"),
    plan: z.strictObject({
      pricePaise: paise(100_00, 1_00_000_00),
      months: z.number().int().min(1).max(36),
      questionsPerMonth: count(10_000).min(1),
      liveMinutesPerMonth: count(6_000),
    }),
    /** A dropped photo, screenshot or PDF counts as this many questions */
    dropWeight: z.number().int().min(1).max(10),
    /** A question reading a folder document is charged by its real cost once that is over this many normal questions */
    pdfThresholdQuestions: z.number().int().min(1).max(50),
    /** The AI cost of one normal question, the unit the long-document charge divides by */
    standardQuestionCostPaise: paise(1, 10_000),
    /** Gemini's prices per million tokens, in paise, for the long-document charge and the cost per account */
    geminiPaisePerMillion: z.strictObject({ input: paise(0, 10_00_000), cached: paise(0, 10_00_000), output: paise(0, 10_00_000) }),
    packs: z.array(packSchema).max(20).refine((packs) => new Set(packs.map((pack) => pack.id)).size === packs.length, "pack ids must be unique"),
    trial: z.strictObject({ days: z.number().int().min(1).max(30), questions: count(1_000), liveMinutes: count(600) }),
    grace: z.strictObject({ days: z.number().int().min(0).max(30), questions: count(1_000), liveMinutes: count(600) }),
    refund: z.strictObject({ windowDays: z.number().int().min(0).max(60), maxQuestionsUsed: count(10_000) }),
    whatsappAddOnPaise: paise(100, 1_00_000_00),
    /** Off: every account is metered the same way and none is refused */
    enforcement: z.boolean(),
    /** A team account's monthly AI cost past this alerts the operator */
    teamCostAlertPaise: paise(0, 1_00_000_00),
  });

export type BillingConfig = z.infer<typeof billingConfigSchema>;
export type BillingPack = z.infer<typeof packSchema>;

/** The PRD 3.15 values (2026-12-20); seeds the Config Durable Object once, after which the console owns them */
export const DEFAULT_BILLING_CONFIG: BillingConfig = {
  timeZone: "Asia/Kolkata",
  plan: { pricePaise: 4_999_00, months: 12, questionsPerMonth: 75, liveMinutesPerMonth: 10 },
  dropWeight: 2,
  pdfThresholdQuestions: 3,
  standardQuestionCostPaise: 150,
  // Gemini 3.5 Flash at ₹90 to the dollar: $1.50 in, $0.15 cached, $9 out
  geminiPaisePerMillion: { input: 13_500, cached: 1_350, output: 81_000 },
  packs: [
    { id: "questions-30", label: "30 questions", pricePaise: 99_00, questions: 30, liveMinutes: 0, isActive: true },
    { id: "questions-70", label: "70 questions", pricePaise: 199_00, questions: 70, liveMinutes: 0, isActive: true },
    { id: "live-10", label: "10 Live minutes", pricePaise: 99_00, questions: 0, liveMinutes: 10, isActive: true },
    { id: "live-20", label: "20 Live minutes", pricePaise: 199_00, questions: 0, liveMinutes: 20, isActive: true },
    { id: "live-60", label: "60 Live minutes", pricePaise: 499_00, questions: 0, liveMinutes: 60, isActive: true },
    { id: "season", label: "Season pack", pricePaise: 499_00, questions: 150, liveMinutes: 20, isActive: true },
  ],
  trial: { days: 3, questions: 20, liveMinutes: 5 },
  grace: { days: 3, questions: 5, liveMinutes: 5 },
  refund: { windowDays: 7, maxQuestionsUsed: 10 },
  whatsappAddOnPaise: 1_999_00,
  enforcement: true,
  teamCostAlertPaise: 1_000_00,
};
