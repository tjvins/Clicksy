import { describe, expect, it } from "vitest";
import { formatRupees, parseAmountToPaise } from "../src/money";

describe("parseAmountToPaise", () => {
  it.each([
    ["₹3,45,000", 34_500_000],
    ["Rs. 20,000/-", 2_000_000],
    ["INR 1500", 150_000],
    ["20000", 2_000_000],
    ["1,250.50", 125_050],
    ["₹ 99.99", 9_999],
    ["3.5 lakh", 35_000_000],
    ["3.45L", 34_500_000],
    ["2 lakhs", 20_000_000],
    ["50k", 5_000_000],
    ["1.2 cr", 1_200_000_000],
    ["(5,000)", -500_000],
    ["-₹2,000", -200_000],
    ["0", 0],
  ])("reads %s as %i paise", (text, paise) => {
    expect(parseAmountToPaise(text)).toEqual({ ok: true, value: paise });
  });

  it("reads a Sheets number as rupees without float drift", () => {
    expect(parseAmountToPaise(0.1 + 0.2)).toEqual({ ok: true, value: 30 });
    expect(parseAmountToPaise(345000)).toEqual({ ok: true, value: 34_500_000 });
  });

  it.each(["abc", "12,34,5x", "₹", "1.234", "5 lakh rupees maybe"])("rejects %s with a reason", (text) => {
    const result = parseAmountToPaise(text);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain(text.slice(0, 5));
  });

  it("rejects a boolean cell", () => {
    expect(parseAmountToPaise(true).ok).toBe(false);
  });
});

describe("numeric amount cells", () => {
  it("accepts a number with float noise at the paisa", () => {
    expect(parseAmountToPaise(1234.56)).toEqual({ ok: true, value: 123_456 });
  });

  it("rejects a number with a fraction of a paisa, as the text path does", () => {
    expect(parseAmountToPaise(1234.565)).toEqual({ ok: false, reason: "1234.565 has more precision than one paisa" });
  });
});

describe("formatRupees", () => {
  it.each([
    [3_45_000_00, "₹3,45,000"],
    [1_23_45_678_00, "₹1,23,45,678"],
    [999_00, "₹999"],
    [1_000_50, "₹1,000.50"],
    [-5_000_00, "-₹5,000"],
    [0, "₹0"],
  ])("formats %i paise as %s", (paise, text) => {
    expect(formatRupees(paise)).toBe(text);
  });
});
