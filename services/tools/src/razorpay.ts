/**
 * Razorpay calls and webhook checks, kept free of Worker bindings so the S3 spike script runs the same code under Node.
 * T14 builds checkout and the webhook route on it, with the keys read from the Config Durable Object
 */

export type RazorpayKeys = { keyId: string; keySecret: string };

const API = "https://api.razorpay.com/v1";

/** One Razorpay API call; a refusal throws with Razorpay's own error description, which names the field it refused */
export async function callRazorpay(keys: RazorpayKeys, method: "GET" | "POST", path: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Basic ${btoa(`${keys.keyId}:${keys.keySecret}`)}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const reply = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { code?: string; description?: string; field?: string } };
  if (!res.ok) throw new Error(`Razorpay ${method} ${path} refused with ${res.status}: ${reply.error?.code ?? ""} ${reply.error?.description ?? ""} ${reply.error?.field ? `(field ${reply.error.field})` : ""}`.trim());
  return reply;
}

/**
 * Razorpay signs the raw webhook body with HMAC-SHA256 under the webhook secret, as lowercase hex. The body must be the
 * bytes received: parsed and re-encoded JSON no longer matches
 */
export async function verifyWebhookSignature(rawBody: string, signature: string, secret: string): Promise<boolean> {
  if (secret === "" || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) bytes[i] = Number.parseInt(signature.slice(i * 2, i * 2 + 2), 16);
  // subtle.verify compares in constant time, so the signature cannot be guessed byte by byte
  return crypto.subtle.verify("HMAC", key, bytes, new TextEncoder().encode(rawBody));
}

/**
 * The GST inside a GST-inclusive price, in integer paise: 18% GST is 18/118 of the price, rounded to the paisa, and split
 * equally into CGST and SGST for an owner in phOS's state, or charged whole as IGST for one in another state
 */
export function splitInclusiveGst(pricePaise: number, ratePercent: number, isSameState: boolean): { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number } {
  if (!Number.isInteger(pricePaise) || pricePaise <= 0) throw new Error(`price must be a positive whole number of paise, got ${pricePaise}`);
  const taxPaise = Math.round((pricePaise * ratePercent) / (100 + ratePercent));
  const taxablePaise = pricePaise - taxPaise;
  if (!isSameState) return { taxablePaise, cgstPaise: 0, sgstPaise: 0, igstPaise: taxPaise };
  const cgstPaise = Math.floor(taxPaise / 2);
  return { taxablePaise, cgstPaise, sgstPaise: taxPaise - cgstPaise, igstPaise: 0 };
}
