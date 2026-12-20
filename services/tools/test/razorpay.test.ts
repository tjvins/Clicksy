import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { splitInclusiveGst, verifyWebhookSignature } from "../src/razorpay";

const SECRET = "whsec-test";
const BODY = '{"event":"invoice.paid","payload":{"invoice":{"entity":{"id":"inv_1","amount_paid":100}}}}';
const sign = (body: string, secret = SECRET) => createHmac("sha256", secret).update(body).digest("hex");

describe("Razorpay webhook signature", () => {
  it("accepts the signature Razorpay makes over the raw body", async () => {
    expect(await verifyWebhookSignature(BODY, sign(BODY), SECRET)).toBe(true);
  });

  it("refuses a body changed after signing, even only by re-encoding", async () => {
    const reEncoded = JSON.stringify(JSON.parse(BODY), null, 1);
    expect(await verifyWebhookSignature(reEncoded, sign(BODY), SECRET)).toBe(false);
    expect(await verifyWebhookSignature(BODY.replace("100", "499900"), sign(BODY), SECRET)).toBe(false);
  });

  it("refuses a signature made with another secret", async () => {
    expect(await verifyWebhookSignature(BODY, sign(BODY, "other"), SECRET)).toBe(false);
  });

  it("refuses a missing, short or non-hex signature and an empty secret", async () => {
    for (const signature of ["", "abc", sign(BODY).toUpperCase(), `${sign(BODY)}00`]) expect(await verifyWebhookSignature(BODY, signature, SECRET)).toBe(false);
    expect(await verifyWebhookSignature(BODY, sign(BODY, ""), "")).toBe(false);
  });
});

describe("GST inside an inclusive price", () => {
  it("splits ₹4,999 at 18% into ₹4,236.44 taxable and ₹762.56 tax, CGST and SGST equal", () => {
    expect(splitInclusiveGst(4_999_00, 18, true)).toEqual({ taxablePaise: 4_236_44, cgstPaise: 381_28, sgstPaise: 381_28, igstPaise: 0 });
  });

  it("charges the whole tax as IGST for an owner in another state", () => {
    expect(splitInclusiveGst(4_999_00, 18, false)).toEqual({ taxablePaise: 4_236_44, cgstPaise: 0, sgstPaise: 0, igstPaise: 762_56 });
  });

  it("keeps every paisa when the tax does not halve evenly", () => {
    const split = splitInclusiveGst(99_00, 18, true);
    expect(split.taxablePaise + split.cgstPaise + split.sgstPaise).toBe(99_00);
    expect(split.sgstPaise - split.cgstPaise).toBeLessThanOrEqual(1);
  });

  it("refuses a price that is not whole positive paise", () => {
    expect(() => splitInclusiveGst(49.99, 18, true)).toThrow("positive whole number of paise");
    expect(() => splitInclusiveGst(0, 18, true)).toThrow();
  });
});
