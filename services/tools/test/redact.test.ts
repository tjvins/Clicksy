import { describe, expect, it } from "vitest";
import { redactText, redactValue } from "../src/redact";

const GEMINI_KEY = `AIza${"x".repeat(35)}`;
const JWT = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl";

describe("redactText", () => {
  it.each([
    ["bearer header", "Bearer abc.def-123", "Bearer"],
    ["Google ID token", `token was ${JWT}`, JWT],
    ["Google access token", `ya29.${"a".repeat(20)}`, "ya29."],
    ["Gemini API key", `key=${GEMINI_KEY}`, GEMINI_KEY],
  ])("removes a %s", (_label, input, secret) => {
    expect(redactText(input)).not.toContain(secret.replace("Bearer", "abc.def"));
    expect(redactText(input)).toContain("[redacted]");
  });
});

describe("redactValue", () => {
  it("redacts sensitive keys at any depth and keeps safe ones", () => {
    const result = redactValue({ path: "/health", nested: { clientName: "Priya", amountPaise: 2000000, phone: "98" } });
    expect(result).toEqual({ path: "/health", nested: { clientName: "[redacted]", amountPaise: "[redacted]", phone: "[redacted]" } });
  });
});
