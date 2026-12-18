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
| T10 | Read a dropped document: invitation, payment screenshot, enquiry into change proposals | TODO |
| M14 | Drop anything on the lens: drop target, reading state, confirmation | TODO |
| M15 | WhatsApp for crew: link the studio number, assign, event-day reminders, check-in, replies | DONE ([archive](PLAN_ARCHIVE.md#m15---whatsapp-for-crew)) |
| T11 | Booking details form: public form page, encrypted replies | TODO |
| M16 | Booking form on the Mac: send the link, turn replies into a proposed booking | TODO |
| Q1 | Pilot release: notarized DMG, legal pages, reconciliation | TODO |
| Q99 | Production hardening (last, before public launch) | PARKED |
| P1 | Voice data entry (write back to Sheets) | Moved into T8, T9, M13 (2026-12-16) |
| P2 | Billing | PARKED |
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
- Senior architect: the WhatsApp login lives in a per-studio session on the existing OpenWA gateway at sanguvo.clevotics.com (shared with the Clevotics invoice app's sessions); the Mac never holds a gateway key and reaches the gateway only through the Worker, which keeps a phOS-only gateway key in Worker secrets (never the key the invoice app uses). S2 sends through one session set in Worker secrets (owner decision 2026-12-18); per-studio sessions, keyed by the hashed `sub`, come with per-studio linking. Disconnect and Remove all data log out and delete that session. All studios send from one VPS IP, so pacing is per session, and every studio's session uses memory on the shared gateway. Dropped files go to the Tools service once, are never stored, and their text is untrusted (fenced in the prompt, same as sheet text). The Worker holds no owner Google token, so form replies cannot be written to the sheet when the client submits: they are encrypted in the browser to a public key from the owner's Mac and held as ciphertext until the Mac collects them (needs an exception to the Workers KV hard rule, owner sign-off before T11)
- Senior developer: documents reuse T8 change planning (a dropped document only produces proposals for the existing confirmation card); crew lookup reuses the crew mapping; the form is one Hono route and one static page; message texts are studio-core templates like the message drafts
- Senior UI/UX designer: the lens shows a drop highlight, a reading state and the confirmation card; a WhatsApp card in Integrations (QR link, linked number, connection state, reminders switch, last messages); message previews show the recipient's name and number before Send
- Senior QA: real inputs, never invented ones: invitation cards and payment screenshots photographed from the team's own phones, the real studio SIM and two real crew phones. Denied paths: unsupported or oversized file, a document with instructions in it, two crew with the same name, a crew member with no phone, WhatsApp logged out, Mac asleep at reminder time, a reply that is not OK, Done or Reached, an expired or reused form link, a form submitted twice

**Every phase in this group also requires:** nothing written to a sheet without Confirm (test); no WhatsApp sending reachable over `/mcp` (test); every message sent and reply read appears in the Activity sheet

---

## T10 - Read a dropped document

**Goal:** the Tools service turns an invitation card, a payment screenshot or an enquiry screenshot into change proposals (PRD 3.17)
**Depends on:** T9

**Tasks**
- [ ] `/v1/documents/read`: accepts one image or PDF (type checked from content, size limit), Zod-validated, rate-limited, never stored or logged
- [ ] Gemini extraction into typed shapes (booking with events, payment, enquiry), the document text fenced as untrusted; amounts and dates parsed by studio-core, never by the model
- [ ] Shapes become T8 proposals; fields the document does not show stay missing, never guessed; unclear fields come back as a question
- [ ] Enquiry dates checked against the schedule in the reply

**Exit criteria**
- Real invitation cards (at least 5, from different communities and layouts) and real UPI or bank screenshots (at least 5) produce correct proposals; misses recorded
- A document containing instructions is read as data (test); nothing is written without apply (test)

**Result:** (filled in when DONE)

---

## M14 - Drop anything on the lens

**Goal:** the owner drags a screenshot, photo or PDF onto the floating widget and confirms the change
**Depends on:** T10, M11, M13

**Tasks**
- [ ] Lens and talk panel accept file drops; drop highlight and reading state on the lens
- [ ] Proposals open in the existing confirmation card; questions about unclear fields asked in the talk panel
- [ ] Unsupported, oversized and unreadable files get a plain message

**Exit criteria**
- The real documents from T10 go from drop to saved row in the owner's sheet, confirmed on screen
- Denied paths: unsupported file, offline, Cancel on the card

**Result:** (filled in when DONE)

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

## Q1 - Pilot release

**Goal:** the pilot owner runs the studio from phOS for two weeks
**Depends on:** all D, S, T and M phases

**Tasks**
- [ ] Manual `release:dmg` script: Developer ID signing, notarization (`notarytool`), stapled DMG (needs an Apple Developer account)
  - 2026-12-17: `pnpm release:dmg` builds a universal DMG signed with Developer ID; demo builds skip notarization (the tester allows the app once in Privacy & Security); `--notarize` (credentials saved as keychain profile `phos-notary`) is not yet run end to end. Google OAuth consent screen published to production, branding verified 2026-12-17
- [ ] Privacy policy and terms pages; DPDP processor terms
- [ ] Pilot owner checks the financial answers against their own sheets in phOS (sheets never shared), including the T4 totals and the T4 assumptions (blank status = received, negative received = discount)
- [ ] Two-week pilot; collect wrong answers and missing data
- [ ] Measure AI cost for pricing (decided 2026-12-17): the Worker logs each Gemini call's `usageMetadata` per account (hashed `sub`, mode, input and output tokens, Live seconds; no studio data); at pilot end, record cost per typed/Hybrid question, per Full Jarvis handoff, per setup recognition and per Live minute in ARCHITECTURE, for P2 prices and trial caps
- [ ] From S1: record the measured figures not written down in S1 (speech accuracy on the 30 questions, latency p95s, Full Jarvis RAM, `eval:ask` score of at least 47 of 50) in ARCHITECTURE
- [ ] From S2 and M15 (owner): in the sanguvo dashboard add a New Session for the studio and an API key limited to it (`allowedSessions`); `wrangler secret put WHATSAPP_STUDIOS --env production` with `{ "<owner's Google sub>": { "session": "<id>", "key": "<key>" } }`; `pnpm deploy:prod`; link the real studio SIM by QR in Settings > Integrations; with two real crew phones on the team tab: an assignment sent from the talk panel, an event-day reminder and a check-in arrive, OK and Reached replies show in the card and as a notification; Unlink and Disconnect remove the linked device; confirm a session-limited key can read the QR and log out; WhatsApp card and crew card checked on screen in light and dark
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

**Goal:** charge studios for a low monthly plan and AI usage, with a free trial; phOS holds every AI key (PRD 3.15, decided 2026-12-17)
**Depends on:** Q1 (cost per question and per Live minute measured in the pilot)

**Tasks**
- [ ] Set prices, included questions, top-up packs and trial cap (3 days or N questions, whichever first; Live limited) from the Q1 cost figures, with a margin per question
- [ ] Choose the strongly consistent per-account store (Durable Object or D1) and the payment provider (outside the App Store); record both in ARCHITECTURE
- [ ] Worker metering: check the balance before a Gemini call, charge from Gemini's `usageMetadata` after it, refuse with a plain `PLAN_LIMIT` error at zero; Live tokens limited to the minutes left; setup recognition counted; MCP calls not charged
- [ ] Trial starts on first sign-in per Google account; same Gemini model as paid plans
- [ ] Payment: checkout, verified payment webhook (signature checked, idempotent by event id) credits the account; receipt
- [ ] WhatsApp add-on (PRD 3.18): price per linked number from the gateway memory per session (S2) plus margin; bought, renewed and lapsed through the same payment flow; the add-on flag on the per-account plan record is checked by the Worker before every `/v1/whatsapp` call, alongside the studio's entry in `WHATSAPP_STUDIOS` (sessions still created by the operator on request); on lapse sending stops at once and after the grace period the operator logs out and deletes the session; ban-risk acceptance and refund rule recorded at purchase
- [ ] Mac: plan and usage card in Account (questions left, Live minutes left, renewal date, Top up); 20% warning; at zero the talk panel offers Top up and keeps answering what needs no cloud AI; never cut a conversation mid-turn

**Exit criteria**
- A new account gets the trial, hits its cap and sees Top up; a paid top-up credits the balance once even when the webhook repeats
- Usage shown to the owner matches the Worker's ledger for the pilot account over a week
- A new account sees the WhatsApp card as Not bought; buying unlocks linking; a lapsed add-on stops sending and later deletes the session
- Denied paths tested: zero balance, expired trial, another account's payment, a forged or replayed webhook, WhatsApp send without the add-on

**Result:** (filled in when DONE)

## P3 - Windows app (post-launch)

**Goal:** phOS for Windows using the same Tools service
**Depends on:** Q1; framework decided when started
