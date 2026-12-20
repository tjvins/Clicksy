/**
 * S3 Razorpay spike, run by hand on the owner's Mac with Node (no build): proves whether a UPI payment can produce a GST
 * invoice and a verified webhook before T14 is built. Keys come only from the shell's environment and are never written
 * anywhere. It calls the same `razorpay.ts` the Worker will use.
 *
 *   RAZORPAY_KEY_ID=... RAZORPAY_KEY_SECRET=... node spike/razorpay.ts invoice <item_id>
 *   RAZORPAY_KEY_ID=... RAZORPAY_KEY_SECRET=... node spike/razorpay.ts link
 *   RAZORPAY_KEY_ID=... RAZORPAY_KEY_SECRET=... node spike/razorpay.ts status <inv_... | plink_...>
 *   RAZORPAY_WEBHOOK_SECRET=... node spike/razorpay.ts listen
 */
import { createServer } from "node:http";
import { callRazorpay, splitInclusiveGst, verifyWebhookSignature } from "../src/razorpay.ts";

const env = process.env;
const LISTEN_PORT = 8788;
/** ₹1, the smallest real UPI payment */
const SPIKE_AMOUNT_PAISE = 100;

function readKeys() {
  const keyId = env.RAZORPAY_KEY_ID ?? "";
  const keySecret = env.RAZORPAY_KEY_SECRET ?? "";
  if (!keyId || !keySecret) throw new Error("Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in this shell (Razorpay Dashboard > Account & Settings > API keys)");
  return { keyId, keySecret };
}

/** The tax fields Razorpay put on each line: whether GST came through from the item is the question this spike answers */
function printInvoice(invoice: Record<string, unknown>): void {
  const lines = (invoice.line_items as Record<string, unknown>[] | undefined) ?? [];
  console.log(JSON.stringify({
    id: invoice.id, status: invoice.status, short_url: invoice.short_url, amount: invoice.amount, amount_paid: invoice.amount_paid,
    tax_amount: invoice.tax_amount, taxable_amount: invoice.taxable_amount, payment_id: invoice.payment_id, notes: invoice.notes,
    line_items: lines.map((line) => ({ name: line.name, amount: line.amount, tax_inclusive: line.tax_inclusive, tax_rate: line.tax_rate, sac_code: line.sac_code, hsn_code: line.hsn_code, taxes: line.taxes })),
  }, null, 2));
}

async function createInvoice(itemId: string | undefined): Promise<void> {
  if (!itemId?.startsWith("item_")) throw new Error("Pass the id of the ₹1 item made in the dashboard with 18% GST and the SAC code, e.g. item_Abc123");
  const invoice = await callRazorpay(readKeys(), "POST", "/invoices", {
    type: "invoice",
    description: "phOS billing spike (S3)",
    line_items: [{ item_id: itemId }],
    // T14 writes the hashed account id here; the webhook trusts only this and the signature
    notes: { account: "s3-spike" },
  });
  printInvoice(invoice);
  console.log("\nOpen short_url on the phone and pay by UPI.");
}

async function createLink(): Promise<void> {
  // The fallback: Razorpay takes the UPI payment, phOS makes the GST invoice from the split below
  const link = await callRazorpay(readKeys(), "POST", "/payment_links", {
    amount: SPIKE_AMOUNT_PAISE,
    currency: "INR",
    description: "phOS billing spike (S3)",
    notes: { account: "s3-spike" },
  });
  console.log(JSON.stringify({ id: link.id, status: link.status, short_url: link.short_url, gstPhOSWouldShow: splitInclusiveGst(SPIKE_AMOUNT_PAISE, 18, true) }, null, 2));
  console.log("\nOpen short_url on the phone and pay by UPI.");
}

async function showStatus(id: string | undefined): Promise<void> {
  if (id?.startsWith("inv_")) return printInvoice(await callRazorpay(readKeys(), "GET", `/invoices/${id}`));
  if (id?.startsWith("plink_")) {
    const link = await callRazorpay(readKeys(), "GET", `/payment_links/${id}`);
    return console.log(JSON.stringify({ id: link.id, status: link.status, amount_paid: link.amount_paid, payments: link.payments, notes: link.notes }, null, 2));
  }
  throw new Error("Pass an invoice id (inv_...) or a payment link id (plink_...)");
}

/** Receives Razorpay's webhooks through a tunnel and checks each signature over the raw bytes, as the Worker will */
function listen(): void {
  const secret = env.RAZORPAY_WEBHOOK_SECRET ?? "";
  if (!secret) throw new Error("Set RAZORPAY_WEBHOOK_SECRET to the secret typed when adding the webhook in the dashboard");
  createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", async () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const signature = String(req.headers["x-razorpay-signature"] ?? "");
      const isVerified = await verifyWebhookSignature(raw, signature, secret);
      if (!isVerified) {
        console.log(JSON.stringify({ at: new Date().toISOString(), signatureVerified: false, bytes: raw.length }));
        return res.writeHead(400).end();
      }
      const event = JSON.parse(raw) as { event?: string; payload?: Record<string, { entity?: Record<string, unknown> }> };
      const entities = Object.fromEntries(Object.entries(event.payload ?? {}).map(([kind, value]) => [kind, { id: value.entity?.id, status: value.entity?.status, amount: value.entity?.amount, method: value.entity?.method, notes: value.entity?.notes }]));
      console.log(JSON.stringify({ at: new Date().toISOString(), event: event.event, eventId: req.headers["x-razorpay-event-id"], signatureVerified: isVerified, entities }, null, 2));
      res.writeHead(200).end();
    });
  }).listen(LISTEN_PORT, () => console.log(`Listening on http://localhost:${LISTEN_PORT}; expose it with: cloudflared tunnel --url http://localhost:${LISTEN_PORT}`));
}

const [command, argument] = process.argv.slice(2);
const commands: Record<string, () => Promise<void> | void> = { invoice: () => createInvoice(argument), link: createLink, status: () => showStatus(argument), listen };
const run = commands[command ?? ""];
if (!run) {
  console.error("Use: invoice <item_id> | link | status <id> | listen");
  process.exit(2);
}
Promise.resolve(run()).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
