import { describe, expect, it } from "vitest";
import {
  addMonths,
  admit,
  billingConfigSchema,
  createLedger,
  creditPack,
  DEFAULT_BILLING_CONFIG,
  describeUsage,
  grantTeam,
  monthPeriod,
  planStatus,
  questionsForAnswer,
  refreshLedger,
  refund,
  reserve,
  LIVE_RESERVATION_EXPIRY_MS,
  RESERVATION_EXPIRY_MS,
  settle,
  startYearly,
  termsFrom,
  todayInTimeZone,
  type BillingConfig,
  type LedgerChange,
} from "../src";

const config = DEFAULT_BILLING_CONFIG;
const NOW = 1_000_000;
const pack = (id: string) => {
  const found = config.packs.find((entry) => entry.id === id);
  if (!found) throw new Error(`no pack ${id}`);
  return found;
};

function yearlyFrom(day: string, settings: BillingConfig = config, version = 1): LedgerChange {
  const change = createLedger(settings, version, day);
  startYearly(change, settings, version, day);
  change.events = [];
  return change;
}

let reservationId = 0;
function ask(change: LedgerChange, today: string, questions = 1, enforcement = true) {
  reservationId += 1;
  const held = reserve(change, { kind: "question", questions }, `r${reservationId}`, today, NOW, enforcement);
  if (held.ok) settle(change, held.id, { questions, liveSeconds: 0, aiCostMicroPaise: 0 }, today);
  return held;
}

describe("billing config", () => {
  it("accepts the PRD 3.15 seed", () => {
    expect(billingConfigSchema.safeParse(config).success).toBe(true);
  });

  it.each([
    ["a ₹0 plan", { ...config, plan: { ...config.plan, pricePaise: 0 } }],
    ["a fractional price", { ...config, plan: { ...config.plan, pricePaise: 4999.5 } }],
    ["a million questions", { ...config, plan: { ...config.plan, questionsPerMonth: 1_000_000 } }],
    ["an unknown time zone", { ...config, timeZone: "Mars/Olympus" }],
    ["two packs with one id", { ...config, packs: [pack("live-10"), pack("live-10")] }],
    ["an unknown field", { ...config, discount: 50 }],
  ])("refuses %s", (_name, value) => {
    expect(billingConfigSchema.safeParse(value).success).toBe(false);
  });
});

describe("month periods", () => {
  it.each([
    [15, "2026-03-20", "2026-03-15", "2026-04-15"],
    [15, "2026-03-10", "2026-02-15", "2026-03-15"],
    [31, "2026-02-28", "2026-02-28", "2026-03-31"],
    [31, "2026-02-27", "2026-01-31", "2026-02-28"],
    [31, "2026-04-30", "2026-04-30", "2026-05-31"],
    [30, "2028-02-29", "2028-02-29", "2028-03-30"],
    [31, "2026-12-31", "2026-12-31", "2027-01-31"],
  ])("reset day %i on %s counts from %s to %s", (resetDay, today, start, nextReset) => {
    expect(monthPeriod(resetDay, today)).toEqual({ start, nextReset });
  });

  it("ends a plan bought on 29 Feb of a leap year on 28 Feb", () => {
    expect(addMonths("2028-02-29", 12)).toBe("2029-02-28");
  });

  it("counts today in the studio's time zone, not the server's", () => {
    // 20:00 UTC on 31 Jan is already 1 Feb in India, so a plan with reset day 1 is in its new month
    const today = todayInTimeZone("Asia/Kolkata", new Date("2026-01-31T20:00:00Z"));
    expect(monthPeriod(1, today).start).toBe("2026-02-01");
  });
});

describe("trial", () => {
  it("starts once with the config's days, questions and minutes", () => {
    const { state, events } = createLedger(config, 1, "2026-03-01");
    expect(state.plan).toMatchObject({ kind: "trial", endsOn: "2026-03-04", questions: 20, liveMinutes: 5 });
    expect(events).toEqual([{ type: "trial_started", endsOn: "2026-03-04" }]);
  });

  it("refuses the 21st trial question with the trial message", () => {
    const change = createLedger(config, 1, "2026-03-01");
    for (let i = 0; i < 20; i += 1) expect(ask(change, "2026-03-01").ok).toBe(true);
    const refused = ask(change, "2026-03-01");
    expect(refused).toEqual({ ok: false, refusal: { status: 402, code: "PLAN_LIMIT", message: "Your 20 trial questions are used. Buy the yearly plan to keep going" } });
  });

  it("ends after its days with no grace", () => {
    const change = createLedger(config, 1, "2026-03-01");
    expect(planStatus(change.state, "2026-03-03")).toBe("trial");
    expect(planStatus(change.state, "2026-03-04")).toBe("ended");
    expect(admit(change, "tools", "2026-03-04", true)?.code).toBe("PLAN_ENDED");
    expect(ask(change, "2026-03-04")).toMatchObject({ ok: false, refusal: { code: "PLAN_ENDED", message: "Your free trial has ended. Buy the yearly plan to keep using phOS" } });
  });
});

describe("yearly plan", () => {
  it("spends the month's allowance before packs", () => {
    const change = yearlyFrom("2026-03-15");
    creditPack(change, pack("questions-30"));
    for (let i = 0; i < 76; i += 1) ask(change, "2026-03-20");
    expect(change.state.period.questions).toMatchObject({ allowance: 75, pack: 1 });
    expect(change.state.packs.questions).toBe(29);
  });

  it("refuses the 76th question with the reset date, and resets on the purchase day", () => {
    const change = yearlyFrom("2026-01-31");
    for (let i = 0; i < 75; i += 1) ask(change, "2026-02-10");
    expect(ask(change, "2026-02-10")).toEqual({ ok: false, refusal: { status: 402, code: "PLAN_LIMIT", message: "This month's 75 questions are used. Recharge or wait for 28 Feb" } });
    refreshLedger(change, config, 1, "2026-02-28", NOW);
    expect(change.events).toContainEqual({ type: "reset", periodStart: "2026-02-28" });
    expect(ask(change, "2026-02-28").ok).toBe(true);
  });

  it("counts a drop as 2 and refuses it when only 1 question is left", () => {
    const change = yearlyFrom("2026-03-15");
    for (let i = 0; i < 74; i += 1) ask(change, "2026-03-20");
    expect(reserve(change, { kind: "drop", questions: 2 }, "drop", "2026-03-20", NOW, true)).toMatchObject({ ok: false, refusal: { code: "PLAN_LIMIT", message: expect.stringContaining("This needs 2 questions and 1 is left") } });
  });

  it("gives back a failed answer's question", () => {
    const change = yearlyFrom("2026-03-15");
    const held = reserve(change, { kind: "question", questions: 1 }, "q", "2026-03-20", NOW, true);
    expect(change.state.period.questions.allowance).toBe(1);
    expect(held.ok && refund(change, "q")).toBe(true);
    expect(change.state.period.questions.allowance).toBe(0);
    expect(change.events.filter((event) => event.type === "charge")).toEqual([]);
    expect(refund(change, "q")).toBe(false);
  });

  it("settles a long-document question at its real cost even past the balance", () => {
    const change = yearlyFrom("2026-03-15");
    for (let i = 0; i < 73; i += 1) ask(change, "2026-03-20");
    reserve(change, { kind: "question", questions: 1 }, "pdf", "2026-03-20", NOW, true);
    settle(change, "pdf", { questions: 5, liveSeconds: 0, aiCostMicroPaise: 7 }, "2026-03-20");
    expect(change.state.period.questions).toMatchObject({ allowance: 75, extra: 3 });
  });

  it("charges a reservation left by a stopped Worker once, after the expiry", () => {
    const change = yearlyFrom("2026-03-15");
    reserve(change, { kind: "question", questions: 1 }, "lost", "2026-03-20", NOW, true);
    refreshLedger(change, config, 1, "2026-03-20", NOW + RESERVATION_EXPIRY_MS - 1);
    expect(change.state.reservations.lost).toBeDefined();
    refreshLedger(change, config, 1, "2026-03-20", NOW + RESERVATION_EXPIRY_MS);
    refreshLedger(change, config, 1, "2026-03-20", NOW + 2 * RESERVATION_EXPIRY_MS);
    expect(change.events.filter((event) => event.type === "charge")).toHaveLength(1);
    expect(change.state.period.questions.allowance).toBe(1);
  });

  it("grants Live up to the minutes left and returns what was not spoken", () => {
    const change = yearlyFrom("2026-03-15");
    const held = reserve(change, { kind: "live", maxSeconds: 3600 }, "live", "2026-03-20", NOW, true);
    expect(held).toMatchObject({ ok: true, liveSeconds: 600 });
    settle(change, "live", { questions: 0, liveSeconds: 125, aiCostMicroPaise: 0 }, "2026-03-20");
    expect(change.state.period.liveSeconds.allowance).toBe(125);
  });

  it("refuses Live at zero minutes and offers normal voice", () => {
    const change = yearlyFrom("2026-03-15");
    reserve(change, { kind: "live", maxSeconds: 600 }, "live", "2026-03-20", NOW, true);
    settle(change, "live", { questions: 0, liveSeconds: 600, aiCostMicroPaise: 0 }, "2026-03-20");
    expect(reserve(change, { kind: "live", maxSeconds: 600 }, "again", "2026-03-20", NOW, true)).toMatchObject({ ok: false, refusal: { code: "PLAN_LIMIT", message: "This month's 10 Live minutes are used. Recharge or wait for 15 Apr, or switch to normal voice" } });
  });
});

describe("grace", () => {
  const ended = () => {
    const change = yearlyFrom("2026-03-15");
    creditPack(change, pack("questions-30"));
    return change;
  };

  it("gives 5 questions over 3 days after the end date and refuses the 6th", () => {
    const change = ended();
    expect(planStatus(change.state, "2027-03-15")).toBe("grace");
    for (let i = 0; i < 5; i += 1) expect(ask(change, "2027-03-16").ok).toBe(true);
    expect(ask(change, "2027-03-16")).toMatchObject({ ok: false, refusal: { code: "PLAN_GRACE_USED", message: "Your 5 grace questions are used. Renew to keep using phOS" } });
    expect(change.state.packs.questions).toBe(30);
  });

  it("refuses the 6th grace Live minute", () => {
    const change = ended();
    expect(reserve(change, { kind: "live", maxSeconds: 3600 }, "a", "2027-03-15", NOW, true)).toMatchObject({ ok: true, liveSeconds: 300 });
    settle(change, "a", { questions: 0, liveSeconds: 300, aiCostMicroPaise: 0 }, "2027-03-15");
    expect(reserve(change, { kind: "live", maxSeconds: 3600 }, "b", "2027-03-15", NOW, true)).toMatchObject({ ok: false, refusal: { code: "PLAN_GRACE_USED" } });
  });

  it("keeps briefing, sheet reads and MCP open in grace and closes everything after it", () => {
    const change = ended();
    expect(admit(change, "mcp", "2027-03-17", true)).toBeNull();
    expect(admit(change, "briefing", "2027-03-17", true)).toBeNull();
    refreshLedger(change, config, 1, "2027-03-18", NOW);
    expect(admit(change, "mcp", "2027-03-18", true)).toEqual({ status: 402, code: "PLAN_ENDED", message: "Your plan has ended. Renew to keep using phOS" });
    expect(change.events).toContainEqual({ type: "packs_lapsed", questions: 30, liveSeconds: 0 });
  });

  it("does not refill the allowance during grace", () => {
    const change = ended();
    refreshLedger(change, config, 1, "2027-03-16", NOW);
    expect(change.state.period.start).toBe("2027-02-15");
  });
});

describe("renewal", () => {
  it("before the end date extends from the end date", () => {
    const change = yearlyFrom("2026-03-15");
    startYearly(change, config, 1, "2027-03-01");
    expect(change.state.plan).toMatchObject({ endsOn: "2028-03-15", resetDay: 15 });
  });

  it("during grace extends from the end date and clears grace use", () => {
    const change = yearlyFrom("2026-03-15");
    ask(change, "2027-03-16");
    startYearly(change, config, 1, "2027-03-17");
    expect(change.state.plan).toMatchObject({ endsOn: "2028-03-15" });
    expect(change.state.grace.questions).toBe(0);
  });

  it("after the grace starts from today", () => {
    const change = yearlyFrom("2026-03-15");
    startYearly(change, config, 1, "2027-04-02");
    expect(change.state.plan).toMatchObject({ startsOn: "2027-04-02", endsOn: "2028-04-02", resetDay: 2 });
  });
});

describe("config versions", () => {
  it("a config change applies to a new plan while a sold plan keeps its snapshot", () => {
    const sold = yearlyFrom("2026-03-15");
    const cheaper = { ...config, plan: { ...config.plan, questionsPerMonth: 50 } };
    refreshLedger(sold, cheaper, 2, "2026-03-20", NOW);
    for (let i = 0; i < 75; i += 1) expect(ask(sold, "2026-03-20").ok).toBe(true);
    const fresh = yearlyFrom("2026-03-15", cheaper, 2);
    for (let i = 0; i < 50; i += 1) ask(fresh, "2026-03-20");
    expect(ask(fresh, "2026-03-20").ok).toBe(false);
    expect(fresh.state.plan.terms.configVersion).toBe(2);
    expect(sold.state.plan.terms).toEqual(termsFrom(config, 1));
  });
});

describe("unlimited accounts", () => {
  it("a team account answers past 75 questions and each is counted", () => {
    const change = yearlyFrom("2026-03-15");
    grantTeam(change, config, 1, "2026-03-15", null);
    for (let i = 0; i < 80; i += 1) expect(ask(change, "2026-03-20").ok).toBe(true);
    expect(describeUsage(change.state, "2026-03-20", true).questions.used).toBe(80);
  });

  it("enforcement off answers past 75 questions and past the end, and counts each", () => {
    const change = yearlyFrom("2026-03-15");
    for (let i = 0; i < 80; i += 1) expect(ask(change, "2026-03-20", 1, false).ok).toBe(true);
    expect(change.state.period.questions).toMatchObject({ allowance: 75, extra: 5 });
    expect(admit(change, "tools", "2028-01-01", false)).toBeNull();
  });

  it("a team end date turns the account into a fresh trial with nothing charged", () => {
    const change = createLedger(config, 1, "2026-03-01");
    for (let i = 0; i < 20; i += 1) ask(change, "2026-03-01");
    grantTeam(change, config, 1, "2026-03-02", "2026-06-01");
    change.events = [];
    refreshLedger(change, config, 1, "2026-06-01", NOW);
    expect(change.state.plan).toMatchObject({ kind: "trial", startsOn: "2026-06-01", endsOn: "2026-06-04" });
    expect(change.events).toEqual([{ type: "team_ended", endsOn: "2026-06-04" }]);
    expect(ask(change, "2026-06-01").ok).toBe(true);
  });
});

describe("long folder documents", () => {
  const terms = termsFrom(config, 1);
  it("count 1 when no document was read, however large", () => {
    expect(questionsForAnswer(terms, { prompt: 2_000_000, cached: 0, output: 0 }, false)).toBe(1);
  });

  it("count 1 up to 3 normal questions of cost", () => {
    // 30,000 input tokens at ₹135 a million = ₹4.05, under 3 × ₹1.50
    expect(questionsForAnswer(terms, { prompt: 30_000, cached: 0, output: 0 }, true)).toBe(1);
  });

  it("count the real cost in questions, rounded up, when over 3", () => {
    // 60,000 in (₹8.10) + 1,000 out (₹0.81) = ₹8.91, 5.94 questions
    expect(questionsForAnswer(terms, { prompt: 60_000, cached: 0, output: 1_000 }, true)).toBe(6);
  });
});

describe("usage view", () => {
  it("shows questions, minutes, packs, free counts and the reset date, never tokens", () => {
    const change = yearlyFrom("2026-03-15");
    ask(change, "2026-03-20");
    admit(change, "briefing", "2026-03-20", true);
    const view = describeUsage(change.state, "2026-03-20", true);
    expect(view).toMatchObject({ resetsOn: "2026-04-15", questions: { used: 1, allowance: 75 }, live: { allowanceMinutes: 10 }, free: { briefing: 1 } });
    expect(view.daily).toEqual([{ date: "2026-03-20", questions: 1, liveSeconds: 0, free: 1 }]);
    expect(JSON.stringify(view).toLowerCase()).not.toContain("token");
  });
});

describe("open holds (review findings)", () => {
  it("keeps a Live hold open past the question expiry and settles it at the time spoken", () => {
    const change = yearlyFrom("2026-03-15");
    reserve(change, { kind: "live", maxSeconds: 600 }, "live", "2026-03-20", NOW, true);
    refreshLedger(change, config, 1, "2026-03-20", NOW + RESERVATION_EXPIRY_MS + 1);
    expect(settle(change, "live", { questions: 0, liveSeconds: 90, aiCostMicroPaise: 0 }, "2026-03-20")).toBe(true);
    expect(change.state.period.liveSeconds.allowance).toBe(90);
    reserve(change, { kind: "live", maxSeconds: 600 }, "lost", "2026-03-20", NOW, true);
    refreshLedger(change, config, 1, "2026-03-20", NOW + LIVE_RESERVATION_EXPIRY_MS);
    expect(change.state.reservations.lost).toBeUndefined();
  });

  it("keeps a trial open while Live holds its last minutes", () => {
    const change = createLedger(config, 1, "2026-03-01");
    for (let i = 0; i < 20; i += 1) ask(change, "2026-03-01");
    reserve(change, { kind: "live", maxSeconds: 3600 }, "live", "2026-03-01", NOW, true);
    expect(planStatus(change.state, "2026-03-01")).toBe("trial");
    expect(admit(change, "tools", "2026-03-01", true)).toBeNull();
  });

  it("returns a hold from last month without lowering the new month's counts", () => {
    const change = yearlyFrom("2026-03-05");
    reserve(change, { kind: "live", maxSeconds: 600 }, "live", "2026-04-04", NOW, true);
    refreshLedger(change, config, 1, "2026-04-05", NOW);
    reserve(change, { kind: "live", maxSeconds: 30 }, "new", "2026-04-05", NOW, true);
    settle(change, "new", { questions: 0, liveSeconds: 30, aiCostMicroPaise: 0 }, "2026-04-05");
    ask(change, "2026-04-05");
    settle(change, "live", { questions: 0, liveSeconds: 20, aiCostMicroPaise: 0 }, "2026-04-05");
    expect(change.state.period.liveSeconds.allowance).toBe(30);
    expect(change.state.period.questions.allowance).toBe(1);
  });

  it("tells a second Live conversation the first still holds the minutes, and shows only spoken time as used", () => {
    const change = yearlyFrom("2026-03-15");
    reserve(change, { kind: "live", maxSeconds: 3600 }, "first", "2026-03-20", NOW, true);
    expect(reserve(change, { kind: "live", maxSeconds: 3600 }, "second", "2026-03-20", NOW, true)).toMatchObject({ ok: false, refusal: { status: 409, code: "LIVE_IN_USE" } });
    expect(describeUsage(change.state, "2026-03-20", true).live.usedSeconds).toBe(0);
  });
});

