# phOS - Development Plan

One phase at a time. A phase starts only when the previous one meets its exit criteria. Scope: [PRD.md](PRD.md); technical design: [ARCHITECTURE.md](ARCHITECTURE.md); UI: [DESIGN.md](DESIGN.md)

The whole MVP ships as one release (decided 2026-12-15): phases T1 to Q1 all complete before the pilot release. Code is built first; S1 runs last, just before Q1, and its findings are reconciled into the built code (decided 2026-12-15). D1 (pilot sheet mapping) was dropped 2026-12-17: every studio keeps its own sheet format and none will share sheets, so phOS recognises each studio's sheets at setup. Completed phases move to [PLAN_ARCHIVE.md](PLAN_ARCHIVE.md)

**Status keys:** `TODO` · `IN PROGRESS` · `PARKED` · `DONE`

**Tracks:** D = data discovery · S = spikes · T = Tools service and studio-core · M = Mac app · Q = release · P = post-launch

## Overview

| Phase | Name | Status |
|---|---|---|
| T1 | Foundation: monorepo, check script, Worker skeleton, environments | DONE ([archive](PLAN_ARCHIVE.md#t1---foundation)) |
| T2 | Auth: Google token verification, rate limits, denylist, Google project | DONE ([archive](PLAN_ARCHIVE.md#t2---auth)) |
| T3 | studio-core: mapping and normalisation | DONE ([archive](PLAN_ARCHIVE.md#t3---studio-core-mapping-and-normalisation)) |
| T4 | studio-core: business rules | DONE ([archive](PLAN_ARCHIVE.md#t4---studio-core-business-rules)) |
| T5 | Tools API: registry, sheet reads, activity log, data-quality report | DONE ([archive](PLAN_ARCHIVE.md#t5---tools-api)) |
| T6 | Ask: Gemini tool loop, briefing, message drafts | DONE ([archive](PLAN_ARCHIVE.md#t6---ask)) |
| M1 | Mac foundation: menu bar, settings shell, Keychain | DONE ([archive](PLAN_ARCHIVE.md#m1---mac-foundation)) |
| M2 | Google connect: sign-in, Picker, mapping review, setup checklist | DONE ([archive](PLAN_ARCHIVE.md#m2---google-connect)) |
| M3 | Ask by text: talk panel, answer cards, cache | DONE ([archive](PLAN_ARCHIVE.md#m3---ask-by-text)) |
| M4 | Hybrid voice, shortcut and floating widget | DONE ([archive](PLAN_ARCHIVE.md#m4---hybrid-voice-shortcut-and-floating-widget)) |
| M5 | Briefing and reminders | DONE ([archive](PLAN_ARCHIVE.md#m5---briefing-and-reminders)) |
| M6 | Gemini Live mode | DONE ([archive](PLAN_ARCHIVE.md#m6---gemini-live-mode)) |
| M7 | Full Jarvis mode | DONE ([archive](PLAN_ARCHIVE.md#m7---full-jarvis-mode)) |
| M8 | Privacy & Security and Account tabs | DONE ([archive](PLAN_ARCHIVE.md#m8---privacy--security-and-account-tabs)) |
| T7 | MCP server for Claude and ChatGPT | DONE ([archive](PLAN_ARCHIVE.md#t7---mcp-server)) |
| M9 | AI apps card in Integrations | DONE ([archive](PLAN_ARCHIVE.md#m9---ai-apps-card-in-integrations)) |
| M10 | Fast answers: local studio copy, answers in 2 s on slow internet | DONE ([archive](PLAN_ARCHIVE.md#m10---fast-answers)) |
| M11 | Living widget: lens animations, shutter click, corner snap | DONE ([archive](PLAN_ARCHIVE.md#m11---living-widget)) |
| M12 | Read any sheet: every tab and column, sheet map, general query tool | DONE ([archive](PLAN_ARCHIVE.md#m12---read-any-sheet)) |
| T8 | Change planning in studio-core: add, edit, cancel proposals in the sheet's own format | DONE ([archive](PLAN_ARCHIVE.md#t8---change-planning-in-studio-core)) |
| T9 | Changes API: propose and apply, AI wiring for every mode, change log | DONE ([archive](PLAN_ARCHIVE.md#t9---changes-api)) |
| M13 | Confirmation screen: review, confirm, saved, refresh | DONE ([archive](PLAN_ARCHIVE.md#m13---confirmation-screen)) |
| S1 | Technical spikes: Picker, latency, models, speech, Live token | DONE ([archive](PLAN_ARCHIVE.md#s1---technical-spikes)) |
| S2 | WhatsApp gateway: send through the existing OpenWA at sanguvo.clevotics.com, one session, from the Worker | DONE ([archive](PLAN_ARCHIVE.md#s2---whatsapp-gateway)) |
| T10 | Read a dropped document: invitation, payment screenshot, enquiry into change proposals | DONE ([archive](PLAN_ARCHIVE.md#t10---read-a-dropped-document)) |
| M14 | Drop anything on the lens: drop target, reading state, confirmation | DONE ([archive](PLAN_ARCHIVE.md#m14---drop-anything-on-the-lens)) |
| M15 | WhatsApp for crew: link the studio number, assign, event-day reminders, check-in, replies | DONE ([archive](PLAN_ARCHIVE.md#m15---whatsapp-for-crew)) |
| M17 | Pick a folder: read every sheet in it, set up by itself with no mapping review | DONE ([archive](PLAN_ARCHIVE.md#m17---pick-a-folder)) |
| M18 | Documents in the folder: answer from Word, Google Docs, PDF and text files | DONE ([archive](PLAN_ARCHIVE.md#m18---documents-in-the-folder)) |
| L1 | Tanglish: understand and answer Tamil-English mix in English letters, every mode | DONE ([archive](PLAN_ARCHIVE.md#l1---tanglish)) |
| T11 | Booking details form: public form page, encrypted replies | TODO |
| M16 | Booking form on the Mac: send the link, turn replies into a proposed booking | TODO |
| M21 | WhatsApp set up by the owner in Integrations: phone number, session ID and access key from OpenWA, no Terminal | DONE ([archive](PLAN_ARCHIVE.md#m21---whatsapp-set-up-in-integrations)) |
| M22 | Crew list kept by phOS: a "phOS Team" sheet in the owner's Drive, add crew by voice or at send time, Team card | TODO |
| S3 | Billing spikes: metering Gemini Live minutes, Razorpay GST invoice by UPI | DONE ([archive](PLAN_ARCHIVE.md#s3---billing-spikes)) |
| T12 | Plan ledger and metering: Durable Object per account, config store, counting rules, limits, grace | IN PROGRESS |
| T13 | Operator Console: prices, rules and Razorpay keys, studios, team accounts, enforcement switch, audit, behind Cloudflare Access | TODO |
| T14 | Payments: Razorpay checkout, verified webhook, renewals, add-on, reconcile | TODO |
| M19 | Usage tab and talk panel limits | TODO |
| M20 | Subscription tab: plan, add-ons, recharge, payments | TODO |
| Q1 | Pilot release: notarized DMG, legal pages, reconciliation | TODO |
| Q99 | Production hardening (last, before public launch) | PARKED |
| P1 | Voice data entry (write back to Sheets) | Moved into T8, T9, M13 (2026-12-16) |
| P2 | Billing | Moved into S3, T12, T13, T14, M19, M20 (2026-12-20) |
| P3 | Windows app | PARKED |

**Every phase exit also requires:** `scripts/check.sh` passes (from T1 on); tests green; the owning doc updated in the same change; `/code-review` and `/security-review` run and findings fixed or recorded; financial results reconciled against the source sheet where the phase touches money

---






## Changing studio data (T8, T9, M13)

Owner decisions (2026-12-16): phOS can add, edit and cancel records in the owner's own Google Sheets, before the pilot. Nothing is written until the owner taps **Confirm** on a before/after screen; a spoken "yes" never writes. "Delete" never removes a row: it marks the record cancelled in its own status column. Changes come only from phOS's Mac app; Claude and ChatGPT over MCP stay read-only

**Six-hat review**
- Product owner: the owner stops switching to the sheet to log a payment or move a stage; in scope are add, edit and cancel on every mapped record kind and on "read as written" tabs; out of scope are removing rows, bulk changes, undo, and changes from MCP. Done = a change spoken or typed in phOS is in the sheet, exactly as confirmed, and in the Activity sheet
- End user: the sheet must look as if the owner typed the row: their own status words ("Pending", not "tentative"), their date and money format, their column order. They see the record by client name, never a row number. A record that cannot be cancelled (a payment, a client) says so in plain words and opens the row in Google Sheets
- Senior architect: no new storage (hard rule). Apply re-runs the proposal against a fresh read and writes only if it matches what the owner saw, so no signing secret or server state is needed; a proposal id in the Activity sheet stops a double tap adding a row twice. Text starting with `=`, `+`, `-` or `@` is written as text, never a formula. Writes stay inside `drive.file` (picked files only); no scope change
- Senior developer: change planning is pure studio-core code next to the readers that already parse the same columns (reuse `ENTITY_FIELDS`, `statusWords`, money and date parsers); one generic create, update and cancel path per entity, exposed as narrow typed tools generated from the entity schemas
- Senior UI/UX designer: one confirmation card in the talk panel (what, where, field: before to after, warnings), Confirm as the only primary action, Cancel beside it; saved, changed-meanwhile, offline and refused states designed; voice reads the summary aloud and ends with "Tap Confirm to save"
- Senior QA: fixtures copied from real layouts (merged headers, `₹` text amounts, serial dates, owner's own status words, formula columns); denied paths: ambiguous client, row changed in the sheet meanwhile, column removed since setup, formula cell, double tap, MCP calling a change tool, a proposal from another account; real-sheet runs move to S1 per the build order

**Every change phase exit also requires:** no change tool reachable over `/mcp` (test); every write path covered by a test that proves nothing is written without the apply call

---


## Lens, WhatsApp and booking form (S2, T10, M14, M15, T11, M16)

Owner decisions (2026-12-17): PRD 3.17, 3.18 and 3.19 are built before the pilot. Crew WhatsApp uses an unofficial WhatsApp Web connection on a separate studio number, run by our existing OpenWA gateway at sanguvo.clevotics.com (changed 2026-12-18; ban risk accepted); task messages are sent only after the owner taps Send, event-day reminders and check-ins go out automatically once switched on, and crew can reply OK, Done or Reached. Order: the riskiest assumption (one gateway serving every studio's session safely through the Worker) is tested first

**Six-hat review**
- Product owner: the owner stops typing bookings from invitation cards and payment screenshots, stops phoning crew about call times, and stops copying client details from chats. In scope: reading documents into proposals, crew messages, the client form. Out of scope: messages to clients other than the form link, judging photo content, group chats, crew asking free questions. Done = each flow works end to end on real documents and real phones
- End user: the owner already lives in WhatsApp and screenshots; nothing new to learn, only drag and tap. Crew see a plain message from "the studio", never a bot menu. When WhatsApp is disconnected or the Mac was off, the owner sees which messages did not go out, never a silent gap
- Senior architect: the WhatsApp login lives in a per-studio session on the existing OpenWA gateway at sanguvo.clevotics.com (shared with the Clevotics invoice app's sessions); the Mac never holds a gateway key and reaches the gateway only through the Worker, which keeps a phOS-only gateway key in Worker secrets (never the key the invoice app uses). S2 sends through one session set in Worker secrets (owner decision 2026-12-18); per-studio sessions, keyed by the hashed `sub`, come with per-studio linking. (Superseded 2026-12-21: phOS never logs out or deletes a gateway session; owner decision.) All studios send from one VPS IP, so pacing is per session, and every studio's session uses memory on the shared gateway. Dropped files go to the Tools service once, are never stored, and their text is untrusted (fenced in the prompt, same as sheet text). The Worker holds no owner Google token, so form replies cannot be written to the sheet when the client submits: they are encrypted in the browser to a public key from the owner's Mac and held as ciphertext until the Mac collects them (needs an exception to the Workers KV hard rule, owner sign-off before T11)
- Senior developer: documents reuse T8 change planning (a dropped document only produces proposals for the existing confirmation card); crew lookup reuses the crew mapping; the form is one Hono route and one static page; message texts are studio-core templates like the message drafts
- Senior UI/UX designer: the lens shows a drop highlight, a reading state and the confirmation card; a WhatsApp card in Integrations (QR link, linked number, connection state, reminders switch, last messages); message previews show the recipient's name and number before Send
- Senior QA: real inputs, never invented ones: invitation cards and payment screenshots photographed from the team's own phones, the real studio SIM and two real crew phones. Denied paths: unsupported or oversized file, a document with instructions in it, two crew with the same name, a crew member with no phone, WhatsApp logged out, Mac asleep at reminder time, a reply that is not OK, Done or Reached, an expired or reused form link, a form submitted twice

**Every phase in this group also requires:** nothing written to a sheet without Confirm (test); no WhatsApp sending reachable over `/mcp` (test); every message sent and reply read appears in the Activity sheet

---

## T11 - Booking details form

**Goal:** a client fills in their booking details on a phOS page without the server ever holding readable studio data (PRD 3.19)
**Depends on:** T9; owner sign-off on the Workers KV exception (ciphertext only, deleted when collected or after 30 days)

**Tasks**
- [ ] Form link carries a random single-use id and the owner Mac's public key; expiry 14 days
- [ ] Static form page (events, dates, timings, venues, contact person, addresses); answers encrypted in the browser before upload
- [ ] Hono routes: serve the form, accept one ciphertext per link (Zod-validated, size-limited, rate-limited), let the owner's signed-in Mac collect and delete its replies
- [ ] Record the KV exception in ARCHITECTURE and CLAUDE.md

**Exit criteria**
- The Worker's stored value is ciphertext only (test); a second submit, an expired link and another account collecting are refused (tests)

**Result:** (filled in when DONE)

---

## M16 - Booking form on the Mac

**Goal:** the owner sends the form and turns a client's answers into a booking with one Confirm
**Depends on:** T11, M15

**Tasks**
- [ ] "Send the booking form to Priya": key pair kept in the Keychain; link sent from the studio WhatsApp after Send, or copied
- [ ] Mac collects replies, decrypts, and shows them as a proposed booking in the confirmation card (T9 flow)
- [ ] Form state per client: sent, filled, expired

**Exit criteria**
- A real phone fills the form and the owner confirms the booking into the real sheet
- Denied paths: expired link, reply for a client already booked, decryption key removed by Remove all data

**Result:** (filled in when DONE)

---

## M22 - Crew list kept by phOS

**Goal:** crew WhatsApp works for a studio with no crew spreadsheet: phOS keeps the crew list itself, in the owner's Google Drive (owner finding 2026-12-21: studios do not keep crew numbers in a sheet, so a team tab must never be required)
**Depends on:** M21

Six hats:
- Product owner: without it WhatsApp only works for studios that already have a team tab, which is most of them not
- End user: never opens a spreadsheet; gives a number once, when phOS first needs it
- Senior architect: a "phOS Team" sheet created with `drive.file` (same as the Activity sheet), studio data stays in the owner's Google account; adds go through the Confirm flow like every write; an existing team tab is still read and both lists are merged
- Senior developer: reuse the `TeamMember` entity and crew lookup; one new change tool (`addTeamMember`), `macOnly`, never over MCP
- Senior UI/UX designer: "Sundar has no number. Add it?" inline on the crew message card, then Send; a Team card in Settings (add, edit, mark inactive)
- Senior QA: same name twice, number typed without 91, a person on both lists, removal never deletes a row

**Tasks**
- [ ] "phOS Team" sheet created on first add; read alongside any team tab the setup found
- [ ] `addTeamMember` change (name, phone) through propose and Confirm; by voice or text ("Add Sundar to my team, 98765 43210")
- [ ] Crew message card: add the missing number inline, then send
- [ ] Settings Team card: list, add, edit, mark inactive (never delete)

**Exit criteria**
- A studio with no team tab assigns a shoot, adds the crew number when asked, and the message arrives
- Same-name, missing-number and inactive cases each show their own message

**Result:** (filled in when DONE)

---

## Billing (S3, T12, T13, T14, M19, M20)

Owner decisions (2026-12-20): one yearly plan at ₹4,999 (GST included) with 75 questions and 10 Live minutes a month, drops at 2 questions, recharge packs from ₹99, a free trial, a 3-day grace with 5 questions and 5 Live minutes, separate Usage and Subscription tabs, every price and rule set by the operator in an Operator Console behind Cloudflare Access, team accounts with billing off per person, and a global billing enforcement switch (PRD 3.15, 3.20, DESIGN.md). Built before the pilot, so the pilot's real usage proves the meter and gives the real cost per question. Order: the two riskiest assumptions are tested first in S3 (the Worker never sees Live audio, which goes from the Mac straight to Google; and Razorpay issuing a GST invoice for a UPI payment to a Worker webhook)

**Six-hat review**
- Product owner: the studio pays once a year, which South Indian owners accept; recharge packs earn in wedding season when cash is there. In scope: trial, yearly plan, monthly allowance, packs, WhatsApp add-on purchase, GST invoices, renewal, refunds by operator. Out of scope: auto-debit, coupons, multi-studio plans, reseller or album-lab billing. Done = a real owner pays by UPI on a real phone, the plan is active on the Mac, every question is counted once, and the invoice downloads
- End user: the owner understands "questions" and "minutes" like a data pack, never tokens; never loses an answer mid-way; sees the reset date and what is free; pays with the UPI app already on their phone; gets a GST invoice for their accountant. When payment is slow, the tab says "Waiting for payment…", never a blank or a double charge
- Senior architect: one Durable Object per account is the only new state (hashed `sub`, no studio data), single-threaded so two Macs cannot both spend the last question; reserve before a Gemini call and settle after, so a failed call is refunded and a crash never charges twice; the charge never comes from a number the Mac sends; Live must be bounded server-side (S3 decides how); the webhook trusts only the Razorpay signature and the account written into the invoice by the Worker; GST records kept 6 years; prices and rules live in a versioned Config Durable Object, never constants, and each plan keeps a snapshot of the terms it was bought with; the console sits behind Cloudflare Access plus a Worker-secret allowlist, so getting into the console needs the operator's Google account and cannot be granted from inside it
- Senior developer: counting rules are pure functions in `studio-core/billing` (month reset day, allowance before packs, trial end, grace, renewal extension) with Vitest; the Worker wraps the existing `/v1/ask`, `/v1/documents/read` and Live token routes with one `meter` helper instead of editing each loop; Razorpay calls follow the order and webhook pattern already used in the Clevotics website (`api/razorpay`); Mac tabs reuse the Settings card grid and `ToolsClient` error shape
- Senior UI/UX designer: Usage tab answers "how much is left", Subscription tab answers "what did I pay and buy more"; bars change colour at 80% and 100%; one primary action per card; trial, used up, ended, offline and loading states designed; talk panel shows the 20% warning once, never nags every question; the Live-to-normal-voice switch is said aloud and shown
- Senior QA (console): a non-operator Google account, an owner ID token, an MCP token and a forged Access header are all refused; a ₹0 or out-of-range price is refused; a restore brings back the exact earlier version; a price change mid-checkout still credits the price on the invoice
- Senior QA: real inputs: the pilot account's own Gemini calls, real ₹99 UPI payments on Razorpay live mode from a real phone, real refunds. Denied and broken paths: zero balance, ended plan, ended trial, two Macs spending the last question together, a failed Gemini call, a forged, replayed or wrong-amount webhook, a payment for another account, a month reset on the 31st, renewal before and after the end date, a pack bought on the last day of the month, offline during checkout. Date rules tested at month ends and in the studio's time zone

**Every phase in this group also requires:** the owner never sees the word token (test on the Mac strings); no price or amount accepted from the Mac (test); money as integer paise (test)

---

## T12 - Plan ledger and metering

**Goal:** every AI answer is counted once against the right account, and answers stop cleanly at the limit
**Depends on:** S3

**Tasks**
- [ ] `studio-core/billing`: the config schema (Zod, with limits) and pure rules that take the config and the plan's terms snapshot as input, never constants: monthly reset day from purchase (31st falls to the month's last day), allowance spent before packs, trial end, grace (3 days, 5 questions, 5 Live minutes; drops count 2), renewal before or during grace extends from the end date, long-PDF charge (questions = ceil(cost / standard cost) when over 3); Vitest including month ends, leap February and the studio time zone
- [ ] Config Durable Object: versioned config seeded with the PRD 3.15 values plus `enforcement: on` and the team cost alert amount (₹1,000); read by every metered route; Razorpay keys envelope-encrypted under `CONFIG_MASTER_KEY`
- [ ] Account Durable Object (hashed `sub`): plan state (trial, yearly, team with optional end date, ended) with terms snapshot, counters, grace counters, pack balances, add-ons, 30 daily totals, free counts, append-only events; `reserve`, `settle`, `refund`, `credit`, `grant` methods; trial created on first sign-in, once per account
- [ ] `meter` helper on `/v1/ask`, `/v1/documents/read` and the Live path from S3: reserve before Gemini, settle from `usageMetadata` after, refund on any failure; free paths not charged (tool reads, briefing, MCP, setup, Full Jarvis local) but counted for the Free card
- [ ] Limits: `PLAN_LIMIT` (402, "This month's 75 questions are used. Recharge or wait for <date>"), `PLAN_GRACE_USED` (402) and `PLAN_ENDED` (402); briefing, reminders and MCP allowed through the 3-day grace, then every studio route refused; a team plan and enforcement off are metered but never refused; a team plan past its end date becomes a fresh trial
- [ ] `GET /v1/billing/usage`

**Exit criteria**
- Over a day of the pilot owner's real questions, the ledger's counts match the Activity sheet's AI calls exactly, and a failed answer is not charged
- Two parallel requests on the last question: one answered, one `PLAN_LIMIT` (test)
- A config change applies to a new plan, while a plan already sold keeps its snapshot (test)
- A team account and an account with enforcement off both answer past 75 questions and both are counted (tests); a team end date turns the account into a fresh trial with nothing charged (test)
- Denied paths tested: ended trial, 6th grace question, 6th grace Live minute, ended plan after 3 days, MCP during grace allowed, another account's ledger never reachable from a request field

**Result:** (filled in when DONE)

---

## T13 - Operator Console

**Goal:** the operator changes prices, rules and Razorpay keys and looks after studios without a release, and nobody else can
**Depends on:** T12

**Tasks**
- [ ] Operator host on the Worker serving the console only; Cloudflare Access application in front of it, limited to the operator's Google account (owner sets up Access, last)
- [ ] Worker check on every console request: `Cf-Access-Jwt-Assertion` verified (team certs, `aud`, issuer, expiry) and the identity in `OPERATOR_IDS`; owner, MCP and Live tokens refused; strict CSP with nonce, `frame-ancestors 'none'`, Origin check on writes, rate limit
- [ ] Config pages (DESIGN.md): Plan and rules, Packs, Trial and grace; review dialog with Field, Current, New and typed CONFIRM; save as a new version; restore any version
- [ ] Razorpay page: key id, key secret, webhook secret write-only (last 4 shown), encrypted on save
- [ ] Directory Durable Object (email hash to account) written at sign-in; Studios search and detail page with Grant or extend, Add pack, Record refund, Suspend and Reactivate, each confirmed and an event
- [ ] Team page: Add team member by email (Directory entry waits for first sign-in), Billing switch and end date on the studio page, team table with usage and AI cost this month, cost alert amount; monthly cost alert by WhatsApp
- [ ] Billing enforcement switch on Plan and rules, with the console-wide banner while off and a WhatsApp reminder every 7 days
- [ ] Audit log page; WhatsApp alert to the operator's number on every config change and studio action
- [ ] Grant the pilot account a yearly plan from the console
- [ ] Secrets set by hand (owner, last): `CONFIG_MASTER_KEY`, `OPERATOR_IDS` with `wrangler secret put --env production`; Cloudflare Access application for the operator host

**Exit criteria**
- From the operator's real Google account through Access: change a pack price, see the audit row and the WhatsApp alert, restore the earlier version
- A real teammate's Google account added before first sign-in signs in on a real Mac as a team account, asks past the allowance with no prompt, and shows in the team table with its cost
- Denied paths tested: another Google account at Access, a request without or with a forged Access JWT, a valid Access JWT whose identity is not in `OPERATOR_IDS`, an owner ID token, an MCP token, a ₹0 price, a save without CONFIRM, a cross-origin write, a team flag sent in any owner request (ignored); Razorpay secrets never in any response or log (test)

**Result:** (filled in when DONE)

---

## T14 - Payments

**Goal:** an owner pays by UPI and the plan, pack or add-on is active within seconds, with a GST invoice
**Depends on:** T12

**Tasks**
- [ ] First, owner run moved from S3: in the Razorpay dashboard (Clevotics account) a ₹1 item with 18% GST and phOS's SAC; `spike/razorpay.ts invoice <item_id>`, paid by UPI from a real phone; `invoice.paid` verified at `spike/razorpay.ts listen` through a tunnel; the invoice PDF shows phOS's GSTIN, the tax split and Paid. If the item path gives no GST invoice, use Payment Links plus a phOS-made invoice, and record which in ARCHITECTURE before checkout is built
- [ ] `POST /v1/billing/checkout` `{ product }` from the products switched on in config; Worker creates the Razorpay invoice (or the S3 fallback) with the hashed `sub` and the price copied from config in notes, using the Razorpay keys from config, and returns the payment URL
- [ ] `POST /v1/billing/webhook`: signature verified before parsing, idempotent by payment id, amount equals the price copied onto that invoice, credits the ledger with the product's contents at checkout; `refund.processed` reverses it
- [ ] Renewal: before the end date extends from it; after it starts a new year; packs carried on renewal, dropped after the 3-day grace
- [ ] WhatsApp add-on (PRD 3.18): yearly, bought here; the add-on flag checked by the Worker before every `/v1/whatsapp` call alongside the owner's connection headers (M21); on lapse sending stops at once, after grace the operator logs out and deletes the session; ban-risk acceptance and refund rule recorded as events at purchase
- [ ] `GET /v1/billing/subscription` with payments and invoice links
- [ ] Console Reconcile page: compares Razorpay payments for a date range with ledger events and lists any missing or extra (team accounts left out)
- [ ] Owner, last: Razorpay key id, key secret and webhook secret entered in the console's Razorpay page; webhook URL added in the Razorpay dashboard; phOS GSTIN on the Razorpay account (owner has a Razorpay account and GSTIN, confirmed 2026-12-20)

**Exit criteria**
- A real ₹99 UPI payment from a real phone credits 30 questions once, even when Razorpay repeats the webhook
- Denied paths tested: forged signature, replayed event, wrong amount, unknown or switched-off product, notes for another account, refund reversing a credit, a price changed in the console between checkout and payment (credits the invoice's price)
- Reconcile shows no difference for the test payments

**Result:** (filled in when DONE)

---

## M19 - Usage tab and talk panel limits

**Goal:** the owner always knows what is left and is never surprised by a limit
**Depends on:** T12

**Tasks**
- [ ] Usage tab (DESIGN.md): This month, Extra from packs, Last 30 days, Free, not counted; team, trial, grace, used up, ended, offline and loading states
- [ ] Talk panel: one 20% warning a day; at `PLAN_LIMIT` the reply area shows the reason and Recharge; grace notices with questions and minutes left and Renew; at `PLAN_GRACE_USED` and `PLAN_ENDED` Renew only; never cuts an answer already streaming
- [ ] Live at zero minutes: finish the reply, say and show "Your Live minutes are used. Switching to normal voice", continue in Hybrid, offer the ₹99 voice pack
- [ ] Reminders count kept on the Mac for the Free card

**Exit criteria**
- On the pilot account, the bars match `/v1/billing/usage` after typed questions, a drop (2) and a Live session; checked on screen in light and dark
- A test account at 0 questions sees the used-up state and the switch from Live to normal voice; a test account in grace sees the grace notices and is stopped after 5 questions

**Result:** (filled in when DONE)

---

## M20 - Subscription tab

**Goal:** the owner buys, renews and downloads invoices without leaving phOS
**Depends on:** T14, M19

**Tasks**
- [ ] Subscription tab (DESIGN.md): Your plan, Add-ons, Recharge, Payments; team, trial, ended, offline and loading states
- [ ] Buying opens the Razorpay page in the default browser; the tab shows "Waiting for payment…" and refreshes until the ledger shows it (stops after 10 minutes with "Payment not received yet. Check again")
- [ ] Renewal reminders as notifications 30, 7 and 1 days before the end date
- [ ] WhatsApp card Add WhatsApp and Renew open the Subscription purchase

**Exit criteria**
- From a fresh trial account on the real Mac: buy the yearly plan by UPI on a real phone, see Active, download the GST invoice, buy a ₹99 pack and see it in Usage
- Offline during checkout and a cancelled payment both leave nothing charged and a clear state

**Result:** (filled in when DONE)

---

## Q1 - Pilot release

**Goal:** the pilot owner runs the studio from phOS for two weeks
**Depends on:** all D, S, T and M phases, including billing (the pilot account runs on a yearly plan granted in the Operator Console)

**Tasks**
- [ ] Owner runs moved from S3, measured from the pilot's own use with `wrangler tail --env production --format json` saved and read by `spike/usage-report.ts`: (1) Live through the relay replies within 1.5 s of the owner stopping; 20 sessions' metered minutes within 5% of Google's Live billing for the same day; a session left listening stops at the limit with the message (if the relay breaks 1.5 s, fall back to per-minute tokens); (2) cost per question (typed, Hybrid, drop, folder PDF) and per Live minute from 30 real questions at Google's current prices, recorded in ARCHITECTURE, and the allowance set from it in the Operator Console (75 if ₹1.50 or less)
- [ ] Manual `release:dmg` script: Developer ID signing, notarization (`notarytool`), stapled DMG (needs an Apple Developer account)
  - 2026-12-17: `pnpm release:dmg` builds a universal DMG signed with Developer ID; demo builds skip notarization (the tester allows the app once in Privacy & Security); `--notarize` (credentials saved as keychain profile `phos-notary`) is not yet run end to end. Google OAuth consent screen published to production, branding verified 2026-12-17
- [ ] Privacy policy and terms pages; DPDP processor terms
- [ ] Pilot owner checks the financial answers against their own sheets in phOS (sheets never shared), including the T4 totals and the T4 assumptions (blank status = received, negative received = discount)
- [ ] Two-week pilot; collect wrong answers and missing data
- [ ] Confirm prices from real use (decided 2026-12-17, prices 2026-12-20): at pilot end, from the T12 ledger, record the real cost per question, per drop, per folder PDF and per Live minute in ARCHITECTURE; if a question costs over ₹1.50, lower `QUESTION_ALLOWANCE` before launch
- [ ] From S1: record the measured figures not written down in S1 (speech accuracy on the 30 questions, latency p95s, Full Jarvis RAM, `eval:ask` score of at least 47 of 50) in ARCHITECTURE
- [ ] From S2 and M15 (owner): in the sanguvo dashboard add a New Session for the studio and an API key limited to it (`allowedSessions`); send the owner the studio number, session ID and key; `pnpm deploy:prod`; `wrangler secret delete WHATSAPP_STUDIOS --env production` if it was set; the owner enters the three in Settings > Integrations (M21) and links the real studio SIM by QR; with two real crew phones on the team tab: an assignment sent from the talk panel, an event-day reminder and a check-in arrive, OK and Reached replies show in the card and as a notification; Disconnect forgets the details on the Mac and leaves the phone linked in OpenWA (phOS never logs out, owner decision 2026-12-21); confirm a session-limited key can read the QR; from M21: Connected · 918838896568 after entering the three values, Send test arrives, wrong ID, wrong key, wrong number, phone logged out and gateway down each show their own message, and check whether the gateway offers pairing-code linking; WhatsApp card and crew card checked on screen in light and dark
- [ ] From T10 and M14 (owner): `pnpm deploy:prod`; drop 5 real invitation cards (different communities and layouts) and 5 real UPI or bank screenshots from the team's phones on the lens; each goes from drop to a saved row in the real sheet, confirmed on screen; record misses in ARCHITECTURE
- [ ] From M17 (owner): in Google Cloud > Google Auth Platform > Data access add `drive.readonly` and `spreadsheets`; while restricted-scope verification is pending, add the pilot accounts as test users (unverified apps are capped at 100 users) and start verification plus the CASA security assessment before a public launch; `pnpm deploy:prod`; reconnect Google on the Mac (old grants are refused), choose a real studio folder holding sheets, a subfolder, an Excel file and a Word quotation: every sheet and the Word file are listed, the Excel file is named as skipped, a sheet question and a question about the quotation are answered; add a new sheet to the folder and press Sync now: it is read with no review
- [ ] From S1 (optional for the pilot): Claude and ChatGPT sign in over MCP on the production URL; once that passes, disable the old `qLKF` web client secret in Google Cloud

**Exit criteria**
- Owner installs from the DMG (no Gatekeeper warning) and completes setup without help
- Financial answers match the sheets 100% in the reconciliation session (signed off by the owner)
- Pilot log shows 10 or more meaningful questions a day on at least 5 days

**Result:** (filled in when DONE)

---

## Q99 - Production hardening

**Goal:** safe for public launch
**Depends on:** Q1 (PARKED until all MVP phases are DONE)

**Tasks**
- [ ] Full OWASP Agentic Top 10 audit (ASI01-ASI10), with user approval
- [ ] Google OAuth verification completed
- [ ] Load test the Worker at 10x pilot traffic; budgets in ARCHITECTURE section 7 hold
- [ ] Sentry for the Worker and Mac app with scrubbing; status page; Sentry alerts; staging to production release checklist

**Exit criteria**
- Every ASI risk has PASS or justified N/A; no open High findings
- Google verification approved

**Result:** (filled in when DONE)

---

## P1 - Voice data entry (post-launch)

Moved before the pilot as T8, T9 and M13 (owner decision 2026-12-16: add, edit and cancel any record, every change confirmed on screen)

## P2 - Billing (post-launch)

Moved before the pilot as S3, T12, T13, T14, M19 and M20 (owner decision 2026-12-20: yearly plan, Usage and Subscription tabs, Operator Console)

## P3 - Windows app (post-launch)

**Goal:** phOS for Windows using the same Tools service
**Depends on:** Q1; framework decided when started
