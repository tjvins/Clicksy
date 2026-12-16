# Clicksy - Development Plan

One phase at a time. A phase starts only when the previous one meets its exit criteria. Scope: [PRD.md](PRD.md); technical design: [ARCHITECTURE.md](ARCHITECTURE.md); UI: [DESIGN.md](DESIGN.md)

The whole MVP ships as one release (decided 2026-12-15): phases D1 to Q1 all complete before the pilot release. Code is built first; D1 and S1 run last, just before Q1, and their findings are reconciled into the built code (decided 2026-12-15). Completed phases move to [PLAN_ARCHIVE.md](PLAN_ARCHIVE.md)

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
| T8 | Change planning in studio-core: add, edit, cancel proposals in the sheet's own format | TODO |
| T9 | Changes API: propose and apply, AI wiring for every mode, change log | TODO |
| M13 | Confirmation screen: review, confirm, saved, refresh | TODO |
| D1 | Pilot sheets inspection and mapping specification | PARKED |
| S1 | Technical spikes: Picker, latency, models, speech, Live token | IN PROGRESS |
| Q1 | Pilot release: notarized DMG, legal pages, reconciliation | TODO |
| Q99 | Production hardening (last, before public launch) | PARKED |
| P1 | Voice data entry (write back to Sheets) | Moved into T8, T9, M13 (2026-12-16) |
| P2 | Billing | PARKED |
| P3 | Windows app | PARKED |

**Every phase exit also requires:** `scripts/check.sh` passes (from T1 on); tests green; the owning doc updated in the same change; `/code-review` and `/security-review` run and findings fixed or recorded; financial results reconciled against the source sheet where the phase touches money

---






## Changing studio data (T8, T9, M13)

Owner decisions (2026-12-16): Clicksy can add, edit and cancel records in the owner's own Google Sheets, before the pilot. Nothing is written until the owner taps **Confirm** on a before/after screen; a spoken "yes" never writes. "Delete" never removes a row: it marks the record cancelled in its own status column. Changes come only from Clicksy's Mac app; Claude and ChatGPT over MCP stay read-only

**Six-hat review**
- Product owner: the owner stops switching to the sheet to log a payment or move a stage; in scope are add, edit and cancel on every mapped record kind and on "read as written" tabs; out of scope are removing rows, bulk changes, undo, and changes from MCP. Done = a change spoken or typed in Clicksy is in the sheet, exactly as confirmed, and in the Activity sheet
- End user: the sheet must look as if the owner typed the row: their own status words ("Pending", not "tentative"), their date and money format, their column order. They see the record by client name, never a row number. A record that cannot be cancelled (a payment, a client) says so in plain words and opens the row in Google Sheets
- Senior architect: no new storage (hard rule). Apply re-runs the proposal against a fresh read and writes only if it matches what the owner saw, so no signing secret or server state is needed; a proposal id in the Activity sheet stops a double tap adding a row twice. Text starting with `=`, `+`, `-` or `@` is written as text, never a formula. Writes stay inside `drive.file` (picked files only); no scope change
- Senior developer: change planning is pure studio-core code next to the readers that already parse the same columns (reuse `ENTITY_FIELDS`, `statusWords`, money and date parsers); one generic create, update and cancel path per entity, exposed as narrow typed tools generated from the entity schemas
- Senior UI/UX designer: one confirmation card in the talk panel (what, where, field: before to after, warnings), Confirm as the only primary action, Cancel beside it; saved, changed-meanwhile, offline and refused states designed; voice reads the summary aloud and ends with "Tap Confirm to save"
- Senior QA: fixtures copied from real layouts (merged headers, `₹` text amounts, serial dates, owner's own status words, formula columns); denied paths: ambiguous client, row changed in the sheet meanwhile, column removed since setup, formula cell, double tap, MCP calling a change tool, a proposal from another account; real-sheet runs move to S1 per the build order

**Every change phase exit also requires:** no change tool reachable over `/mcp` (test); every write path covered by a test that proves nothing is written without the apply call

---

## T8 - Change planning in studio-core

**Goal:** given the owner's words as typed arguments and the current sheet, studio-core produces an exact, reviewable proposal of the cells to write, in the sheet's own format, or a refusal saying why
**Depends on:** M12

**Tasks**
- [ ] `studio-core/changes`: `planCreate(entity, fields)`, `planUpdate(entity, target, fields)`, `planCancel(entity, target)` and the same for "read as written" tabs (`planCreateRow`, `planUpdateRow`, by header name, text as written). Result `{ kind: "proposal", id, action, spreadsheet, tab, row (null for a new row), cells: [{ header, column, before, after }], summary (plain words), warnings }` or a refusal kind
- [ ] Target records found with the existing client and booking matching (name exactly, then word prefix, phone in any written form); more than one match returns `ambiguous` with the matches, none returns `not_found`; never picks
- [ ] Inputs validated with Zod per entity from `ENTITY_FIELDS`: required fields on create, money parsed to integer paise (> 0, no fractions of a paisa), dates to a real calendar date, phone normalised; an unknown field name is refused with the entity's field list
- [ ] Cells written in the column's own format, learned from its existing cells: money as a number or as `₹` text in Indian grouping as the column already holds; dates in the column's majority written form (e.g. `16/12/2026` or `16-Dec-2026`); status as the owner's own word for that meaning from `statusWords`, else the first built-in word
- [ ] Cancel writes the cancelled meaning in the record's own status column: Booking to cancelled, Enquiry to lost. Every other kind (Client, Event, Crew, Payment, Milestone, Project, Task, read-as-written tabs) returns `cannot_cancel` with the row's location, so the app can open it in Google Sheets
- [ ] Formula cells (read with formulas) are never overwritten: an update touching one is refused (`formula_cell`, naming the column); a new row leaves formula columns blank and warns
- [ ] Text that would start with `=`, `+`, `-` or `@` is marked to be written as text (leading apostrophe), including `+91` phones
- [ ] A tab whose headers changed since setup returns `needs_remap`, the same as reads
- [ ] Vitest: per entity create, update and cancel against fixtures copied from real layouts; refusal tests for ambiguous, not found, formula cell, missing required field, unknown field, `cannot_cancel`, formula-looking text; money and date round trips (what is planned reads back to the same paise and date through the existing parsers)

**Exit criteria**
- For every entity, a planned change read back through the existing T3 readers gives the values the owner asked for (round-trip test)
- No proposal ever contains a formula cell or an unescaped formula-looking value (property test over generated text)
- `pnpm check` passes

**Result:** (filled in when DONE)

---

## T9 - Changes API

**Goal:** every AI mode turns "Record ₹20,000 from Priya today" into a proposal the Mac app can show, and the Worker writes it only when the app applies the exact proposal the owner saw
**Depends on:** T8

**Tasks**
- [ ] Change tools in their own registry (never added to the read registry or `/mcp`): `addBooking`, `addPayment`, `addClient`, `addEnquiry`, `addEvent`, `addCrewAssignment`, `addTask`, `updateRecord` (entity, who or which, fields), `updateStage` (project stage field), `cancelRecord`, `addRow` and `updateRow` (read-as-written tabs); typed Zod schemas generated from T8
- [ ] `POST /v1/changes/propose` `{ tool, args }`: reads the sheets, runs T8, returns the proposal; writes nothing
- [ ] `POST /v1/changes/apply` `{ tool, args, proposal }`: re-reads the target tab, plans again and writes only when the new plan equals the shown proposal (same row, before and after cells), else `ROW_CHANGED` with the fresh proposal; a proposal id already in the Activity sheet returns the first result (`ALREADY_APPLIED`), so a double tap never adds two rows; new rows appended after the last data row (never inside a totals row)
- [ ] After writing, re-read the row and compare with the proposal; a mismatch returns `WRITE_NOT_CONFIRMED` with what the sheet now holds
- [ ] Activity sheet: new column Change (action, tab, row, each field before to after), header added to an existing sheet if missing; proposal id in the correlation id column
- [ ] `/v1/ask`: change tools declared to Gemini; a change tool call ends the loop and returns `{ answer, proposal }`; the system instruction says the owner must confirm on screen, never to say a change is saved, and amounts and dates come only from the owner's words (the model never works out an amount)
- [ ] Gemini Live: change tool declarations and the same rule locked into the token; a Live change call returns the proposal to the Mac, never applies
- [ ] Full Jarvis: any change request is handed to `/v1/ask` (same HANDOFF path as M12); the on-device model gets no change tools
- [ ] Same auth, Google token check, rate limits and denylist as `/v1/tools`; studio identity only from the verified token; apply refuses a proposal whose spreadsheet is not in the account's picked files
- [ ] Tests: propose writes nothing (Sheets mock asserts no write call); apply with a changed row returns `ROW_CHANGED` and writes nothing; double apply writes once; `/mcp` tool list has no change tool and a change tool name on `/mcp` is refused; Gemini loop stops at a change call; formula-looking input reaches Sheets as text

**Exit criteria**
- Every change tool proposes and applies against the fixture Worker; the re-read matches the proposal
- No route writes without `/v1/changes/apply`; MCP stays read-only (tests)
- `pnpm check` passes; Worker deploy and a real-sheet run move to S1

**Result:** (filled in when DONE)

---

## M13 - Confirmation screen

**Goal:** the owner sees exactly what will change, taps Confirm, and the sheet and Clicksy's answers show it at once
**Depends on:** T9

**Tasks**
- [ ] Confirmation card in the talk panel for any reply carrying a proposal: action title in plain words ("Record a payment", "Cancel booking"), spreadsheet and tab, a left-aligned table of field, before, after (new rows show only after), warnings with an icon; footer with Confirm (primary) and Cancel; Confirm disabled while applying
- [ ] Voice modes (Hybrid, Gemini Live, Full Jarvis) speak the summary and "Tap Confirm to save"; spoken words never confirm; closing the panel discards the proposal
- [ ] Results: Saved (with Open in Google Sheets at that row); "This row changed in Google Sheets since I read it" with the fresh proposal to confirm again; "Changes need internet. Nothing was saved" offline; `cannot_cancel` explains why and opens the row; ambiguous shows the matches to pick, then a new proposal
- [ ] After Saved: refresh the local copy (M10) for that spreadsheet and drop cached answers, so the next question sees the change
- [ ] With App lock on (M8), Confirm asks for Touch ID
- [ ] DESIGN.md: confirmation card, states and copy
- [ ] Swift tests: no apply call without Confirm; Confirm twice sends one apply; panel close discards; Saved triggers the copy refresh

**Exit criteria**
- Typed and each voice mode go from request to confirmation card to Saved against the fixture Worker
- Light and dark screenshots of every card state checked against DESIGN.md
- `pnpm check` passes; the real-sheet run moves to S1

**Result:** (filled in when DONE)

---

## D1 - Pilot sheets inspection and mapping specification

**Goal:** know exactly what the pilot studio's sheets hold before writing code
**Depends on:** -

**Tasks**
- [ ] Obtain anonymised copies of the pilot studio's Google Sheets and Docs (needs the owner)
- [ ] Record per spreadsheet: tabs, headers, data types, formulas, date and currency formats
- [ ] Map each column to the entities in ARCHITECTURE section 3.2; list unmapped needs (crew per event, milestones, delivery stages, enquiries)
- [ ] Record duplicate names, client identifiers, booking-payment links, status words used
- [ ] Draft the Clicksy sheet template for missing data
- [ ] Owner confirms the mapping and the business definitions (balance, overdue, received)

**Exit criteria**
- `docs/MAPPING_SPEC.md` lists every pilot tab and column with its mapped field or "unmapped"
- Every MVP feature in PRD section 3 is marked "data available", "needs template column" or "not possible"
- Owner's confirmation recorded with date

**Result:** (filled in when DONE)

---

## S1 - Technical spikes

**Goal:** remove the unknowns that could change the architecture
**Depends on:** D1

**Tasks**
- [ ] Google Picker from the Mac app (web surface opened from the app) returns picked file ids with `drive.file` access
- [ ] Confirm `drive.file` and `drive.appdata` scope classification and Google verification requirements
- [ ] Measure Sheets batch read latency from a Worker for the pilot sheets
- [ ] Choose and validate Gemini text model (tool calling) and Gemini Live model; confirm paid-tier data terms; Live ephemeral token flow works
- [ ] Apple on-device speech recognition accuracy on 30 recorded Indian English studio questions with client names and ₹ amounts
- [ ] Full Jarvis model is Apple Foundation Models (decided in M7); measure RAM on Apple Silicon and rerun `eval:jarvis` on the pilot Mac
- [ ] Confirm `workers-oauth-provider` grant encryption meets ARCHITECTURE section 6
- [ ] Manual checks from M1: template icon visible in light and dark menu bars; menu opens in under 100 ms; Launch at Login survives a logout and login
- [ ] Account setup deferred from code phases: `wrangler login`, first `deploy:staging`, verify staging `/health` 200 and `/ready` 503 (from T1)
- [ ] Google Cloud project, OAuth consent screen (testing mode), Mac and web client ids into `GOOGLE_CLIENT_IDS`; start verification paperwork (from T2)
- [ ] Run every T5 tool against a staging Google account with fixture sheets; confirm correct results and `/v1/tools` p95 under 1.5 s (from T5)
- [ ] Mac from M2: create an Apple Development certificate and build with `CLICKSY_SIGN_IDENTITY`; build with `CLICKSY_TOOLS_URL`, `CLICKSY_GOOGLE_CLIENT_ID`, `CLICKSY_PICKER_API_KEY`, `CLICKSY_PICKER_APP_ID`; Picker web view returns ids; fresh install to confirmed mapping of 3 pilot sheets under 10 minutes (timed); a known unpicked file id returns forbidden; Disconnect revokes at Google and the card returns to "Not connected"
- [ ] Mac from M3: the 10 blueprint acceptance questions (section 18.4) answered correctly in the talk panel against the pilot sheets; check the talk panel, answer cards and briefing card on screen in light and dark
- [ ] Mac from M4: end of speech to first spoken word p95 under 3 s on the 30 questions; barge-in stops playback within 300 ms with real speech (tune the -32 dB threshold); no microphone indicator while the talk panel is closed; widget and Voice tab checked on screen in light and dark
- [ ] Mac from M5: a real 9:00 briefing and reminder notifications against the pilot sheets; General tab checked on screen in light and dark
- [ ] Mac from M8: Touch ID prompt and idle lock on a real Mac; Privacy & Security and Account tabs on screen in light and dark; activity sheet opens from a staging account; create the `OAUTH_KV` namespaces and replace the placeholder ids in `wrangler.jsonc`
- [ ] MCP from T7: create the Google web client (same Cloud project as the Mac client), set `GOOGLE_WEB_CLIENT_ID` and `wrangler secret put GOOGLE_WEB_CLIENT_SECRET`; Claude and ChatGPT each connect to the staging URL, sign in with Google and answer "who has overdue payments?" with the Mac app's figures; confirm sheets picked through the Mac client are readable with the web client's `drive.file` token; disconnecting one grant leaves the other working
- [ ] Full Jarvis from M7: staging Worker logs show no Gemini request while Full Jarvis is selected, except a HANDOFF question (M12); Voice tab Full Jarvis card checked on screen in light and dark
- [ ] Gemini Live from M6: confirm the Live model id and that the token locks prompt and tools (a client setup cannot override them); ask the 10 blueprint acceptance questions in Gemini Live mode and get the same figures as Hybrid; measure end of speech to first audio under 1.5 s (from M6)
- [ ] Review findings carried from earlier S1 work (code review 2026-12-16), each with a failing test first: (1) Gemini Live `prepare()`/`startListening()` start the microphone after `connectOnce()` even if the panel closed meanwhile (hard rule: mic only while the panel is open); return when the session changed and stop audio in `closeSession`; (2) disconnect never calls `voice.endSession()`, so a lingering Live session can carry one account's answers into the next sign-in; (3) with no payments sheet, a booking with no paid figure reports every past-due instalment as overdue instead of unknown; (4) a job whose linked booking has a different date adds a second, phantom shoot; (5) `.gitleaks.toml` allowlists `keys/`, so a force-added client secret passes `pnpm check`; (6) `PickerWindow.swift` is dead code holding an access token: delete it
- [ ] From M10: baseline and after timings per step on the real account for Typed, Hybrid, Live and Full Jarvis (timing log with correlation ids); Full Jarvis 20 T6 questions with the answer card on screen p95 under 2 s on Wi-Fi, Network Link Conditioner "Very Bad Network" and Wi-Fi off; offline activity rows appear in order in the real Activity sheet; listing the app container after switch-off, Disconnect and Remove all data shows no copy or queue; JavaScriptCore speed in the signed hardened app; the answer card freshness line, Fast answers card and setup step checked on screen in light and dark
- [ ] From M12, on the owner's real studio sheet, unchanged, after re-confirming the sheet review once (saved mappings from before M12 have no other tabs): in Hybrid, typed and Full Jarvis (hand-off), "give me the status of photo editing" lists the jobs by their own status words with counts, and "what are all the expected delivery date bookings and how many" lists them with the count, neither mentioning outstanding money; the same two kinds of question on a second, differently laid out sheet; counts match a hand count in the sheet; the same answers from Claude or ChatGPT over MCP; the mapping review's "Other (read as written)" choice, pill and query cards checked on screen in light and dark
- [ ] From T8, T9 and M13, on a copy of the owner's real studio sheet in their Drive: record a payment, add a booking, move a project stage, edit a client's phone and cancel a booking, by typing and by voice; each lands in the sheet in the owner's own format and words, appears in the Activity sheet with before and after, and the next answer reflects it; editing the row in Google Sheets while the card is open gives "This row changed"; Claude or ChatGPT asked to record a payment cannot; confirmation card states checked on screen in light and dark
- [ ] Run the T6 evaluation with the Gemini key: `GEMINI_API_KEY=... pnpm --filter @clicksy/tools eval:ask` scores at least 47 of 50 and every miss is a clarification; record the score in the T6 archive entry (from T6)

**Exit criteria**
- Picker returns file ids for 3 picked sheets and the Worker reads them with the resulting token
- Sheets read p95 recorded; under 1.5 s or a cache decision written in ARCHITECTURE
- Speech word accuracy on the 30 questions recorded; names and amounts correct in at least 27
- Model choices and data terms written into the ARCHITECTURE decisions log

**Result:** (filled in when DONE)

---

## Q1 - Pilot release

**Goal:** the pilot owner runs the studio from Clicksy for two weeks
**Depends on:** all D, S, T and M phases

**Tasks**
- [ ] Manual `release:dmg` script: Developer ID signing, notarization (`notarytool`), stapled DMG (needs an Apple Developer account)
- [ ] Privacy policy and terms pages; DPDP processor terms
- [ ] Reconcile all financial answers against the pilot sheets with the owner, including the T4 totals against D1 owner-confirmed figures and the T4 assumptions (blank status = received, negative received = discount)
- [ ] Two-week pilot; collect wrong answers and missing data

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

**Goal:** charge studios
**Depends on:** pricing decision (OPEN: leaning one-time fee plus AI usage revenue)

## P3 - Windows app (post-launch)

**Goal:** Clicksy for Windows using the same Tools service
**Depends on:** Q1; framework decided when started
