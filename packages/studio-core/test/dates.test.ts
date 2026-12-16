import { describe, expect, it } from "vitest";
import { parseStudioDate, parseTimeOfDay } from "../src/dates";

describe("parseStudioDate", () => {
  it.each([
    ["05/01/2026", "DD/MM/YYYY", "2026-01-05"],
    ["5-1-2026", "DD/MM/YYYY", "2026-01-05"],
    ["05.01.26", "DD/MM/YYYY", "2026-01-05"],
    ["01/05/2026", "MM/DD/YYYY", "2026-01-05"],
    ["2026-01-05", "YYYY-MM-DD", "2026-01-05"],
    ["5 Jan 2026", "DD/MM/YYYY", "2026-01-05"],
    ["05-Jan-26", "MM/DD/YYYY", "2026-01-05"],
    ["29 February 2028", "DD/MM/YYYY", "2028-02-29"],
    ["31/12/2026", "DD/MM/YYYY", "2026-12-31"],
  ] as const)("reads %s in %s as %s", (text, format, iso) => {
    expect(parseStudioDate(text, format)).toEqual({ ok: true, value: iso });
  });

  it.each(["DD/MM/YYYY", "MM/DD/YYYY"] as const)("reads a typed year-first date like 2026-12-17 in a %s tab", (format) => {
    expect(parseStudioDate("2026-12-17", format)).toEqual({ ok: true, value: "2026-12-17" });
    expect(parseStudioDate("2026/1/5", format)).toEqual({ ok: true, value: "2026-01-05" });
  });

  it("reads a date typed in the other day-month order when only that order is a real date", () => {
    expect(parseStudioDate("12/17/2026", "DD/MM/YYYY")).toEqual({ ok: true, value: "2026-12-17" });
    expect(parseStudioDate("17/12/2026", "MM/DD/YYYY")).toEqual({ ok: true, value: "2026-12-17" });
    expect(parseStudioDate("05/01/2026", "DD/MM/YYYY")).toEqual({ ok: true, value: "2026-01-05" });
  });

  it("reads Sheets serial numbers, including across a month boundary", () => {
    expect(parseStudioDate(46027, "DD/MM/YYYY")).toEqual({ ok: true, value: "2026-01-05" });
    expect(parseStudioDate(46053, "DD/MM/YYYY")).toEqual({ ok: true, value: "2026-01-31" });
    expect(parseStudioDate(46054, "DD/MM/YYYY")).toEqual({ ok: true, value: "2026-02-01" });
  });

  it.each([
    ["31/02/2026", "a non-existent day"],
    ["29/02/2026", "Feb 29 in a non-leap year"],
    ["13/13/2026", "month 13"],
    ["tomorrow", "free text"],
    ["5 Foo 2026", "an unknown month"],
  ])("rejects %s (%s)", (text) => {
    expect(parseStudioDate(text, "DD/MM/YYYY").ok).toBe(false);
  });
});

describe("parseTimeOfDay", () => {
  it.each([
    ["10:30 AM", "10:30"],
    ["6 pm", "18:00"],
    ["12 am", "00:00"],
    ["12:15 pm", "12:15"],
    ["18:00", "18:00"],
    ["9.30", "09:30"],
  ])("reads %s as %s", (text, time) => {
    expect(parseTimeOfDay(text)).toEqual({ ok: true, value: time });
  });

  it("reads a Sheets time fraction", () => {
    expect(parseTimeOfDay(0.75)).toEqual({ ok: true, value: "18:00" });
  });

  it.each(["25:00", "13 pm", "7", "noonish"])("rejects %s", (text) => {
    expect(parseTimeOfDay(text).ok).toBe(false);
  });
});

describe("date and time edge cells", () => {
  it("rejects a serial beyond 31 Dec 9999 instead of throwing", () => {
    expect(parseStudioDate(9876543210, "DD/MM/YYYY")).toEqual({ ok: false, reason: "9876543210 is not a date" });
    expect(parseStudioDate(2_958_465, "DD/MM/YYYY")).toEqual({ ok: true, value: "9999-12-31" });
  });

  it("reads a time in the last half minute of the day as 23:59, not 24:00", () => {
    expect(parseTimeOfDay(0.9997)).toEqual({ ok: true, value: "23:59" });
  });
});
