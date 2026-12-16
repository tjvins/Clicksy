import { describe, expect, it } from "vitest";
import { parsePhone } from "../src/phones";
import { parseStatus } from "../src/statuses";

describe("parsePhone", () => {
  it.each([
    ["98765 43210", "+919876543210"],
    ["+91-98765-43210", "+919876543210"],
    ["09876543210", "+919876543210"],
    ["919876543210", "+919876543210"],
    [9876543210, "+919876543210"],
    ["+1 415 555 0100", "+14155550100"],
  ])("normalises %s to %s", (input, phone) => {
    expect(parsePhone(input)).toEqual({ ok: true, value: phone });
  });

  it.each(["12345", "5876543210", "call me"])("rejects %s", (input) => {
    expect(parsePhone(input).ok).toBe(false);
  });
});

describe("parseStatus", () => {
  it.each([
    ["Paid", "payment", "received"],
    ["Partial", "payment", "received"],
    ["Part paid", "payment", "received"],
    ["BOUNCED", "payment", "failed"],
    ["charge-back", "payment", "reversed"],
    ["Refunded", "payment", "refunded"],
    ["On Hold", "booking", "tentative"],
    ["Follow-up", "enquiry", "following_up"],
    ["Sent for approval", "stage", "waiting_approval"],
    ["WIP", "stage", "in_progress"],
    ["To Do", "task", "open"],
  ] as const)("maps %s in %s to %s", (word, set, value) => {
    expect(parseStatus(word, set)).toEqual({ ok: true, value });
  });

  it("rejects an unknown word instead of guessing", () => {
    const result = parseStatus("maybe later", "payment");
    expect(result).toEqual({ ok: false, reason: "'maybe later' is not a known payment status" });
  });
});

describe("checkbox status cells", () => {
  it("reads a ticked and unticked checkbox as done and not started", () => {
    expect(parseStatus(true, "stage")).toEqual({ ok: true, value: "done" });
    expect(parseStatus(false, "stage")).toEqual({ ok: true, value: "not_started" });
  });
});
