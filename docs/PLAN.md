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
| M11 | Living widget: lens animations, shutter click, corner snap | IN PROGRESS |
| M12 | Read any sheet: every tab and column, sheet map, general query tool | TODO |
| D1 | Pilot sheets inspection and mapping specification | PARKED |
| S1 | Technical spikes: Picker, latency, models, speech, Live token | IN PROGRESS |
| Q1 | Pilot release: notarized DMG, legal pages, reconciliation | TODO |
| Q99 | Production hardening (last, before public launch) | PARKED |
| P1 | Voice data entry (write back to Sheets) | PARKED |
| P2 | Billing | PARKED |
| P3 | Windows app | PARKED |

**Every phase exit also requires:** `scripts/check.sh` passes (from T1 on); tests green; the owning doc updated in the same change; `/code-review` and `/security-review` run and findings fixed or recorded; financial results reconciled against the source sheet where the phase touches money

---






## M11 - Living widget

**Goal:** the floating widget feels like a live camera lens instead of a still picture: it clicks like a shutter, shows each state through the lens itself and tells the owner when something is waiting (owner decision 2026-12-16)
**Depends on:** M10 (built after it is DONE; both touch `AppDelegate` and the talk flow)

**Tasks**
- [ ] Lens layers in `FloatingWidget.swift`: iris blades and ring glow drawn in SwiftUI over the artwork, sized to the artwork's iris and ring
- [ ] Every motion in [DESIGN section 3, Floating widget motion](DESIGN.md#floating-widget-motion): appear, idle glow, hover, shutter click, listening iris, thinking ring spot, speaking glow, answer ready, error shake
- [ ] Shutter sound: a short bundled click (licensed for redistribution, under 30 KB), quiet; Voice tab switch "Shutter sound", on by default
- [ ] Recording-light dot: blinks while a reminder or the briefing is unread, from the existing M5 reminders state; stops when the owner opens Talk or the briefing
- [ ] Drag: tilt while dragging, snap to the nearest corner on release, corner saved in UserDefaults; the talk panel opens beside the widget's corner, never off screen, on every display
- [ ] Reduce Motion and cost: honour Reduce Motion as DESIGN states; nothing animates while the widget is hidden or the screen is asleep; the idle glow is a single animation, not a timer running between glows
- [ ] Update DESIGN if anything changes while building

**Exit criteria**
- Each state in the DESIGN motion table seen on the real app (listening, thinking, speaking, answer ready, error, reminder waiting), with a screen recording of the click and the state changes
- Idle widget CPU in Activity Monitor averages under 0.5% over 2 minutes; while listening, under 5%
- With Reduce Motion on, no motion plays and every state can still be told apart by colour
- Dragged to each of the four corners, the widget snaps and the talk panel opens fully on screen; the corner is kept after quitting and opening again
- The Shutter sound switch off makes the click silent; the shutter never plays a sound during Live or Full Jarvis speech
- `pnpm check` passes; `/code-review` and `/security-review` run and findings fixed or recorded

**Six hats:** product owner: makes Clicksy feel alive and clickable, nothing more; no new feature hides behind it; end user: the owner keeps it on screen all day, so it must never distract while idle or click loudly in a client meeting (sound switch, rare idle glow); architect: animation is view-only state from `TalkModel`, `VoiceController` and reminders; no new model; developer: SwiftUI layers over the artwork, one file plus panel placement; reuse `inputLevel`; designer: one motion language (a camera lens), Reduce Motion respected, the panel follows the corner; QA: measured CPU, all four corners on multiple displays, Reduce Motion on and off, sound switch on and off

**Result:** (filled in when DONE)

---

## M12 - Read any sheet

**Goal:** Clicksy answers from any sheet exactly as the owner keeps it, so a question about any column (a "Status" of Completed / In progress / Review, an "Expected delivery" date, any custom field) gets a correct answer without the owner reshaping, renaming or pasting anything (owner decision 2026-12-16). Today only columns matched to fixed entity layouts are read and everything else is dropped, so such questions fall back to the studio summary (seen 2026-12-16: "status of photo editing" and "expected delivery date bookings" both answered with the outstanding total)
**Depends on:** M11 (built after it, owner decision 2026-12-16)

**Tasks**
- [ ] Local copy and Worker keep every row of every picked tab with all its columns as written (raw cells plus the existing typed view), not only matched columns
- [ ] Sheet map in studio-core: per tab its name, headers, the detected kind of each column (date, money, number, status-like word set, name, phone, free text) and a few distinct example values; computed from the data, never from fixed header word lists alone
- [ ] General tool `queryRows` in studio-core (read-only, Zod-typed): tab, filters (column equals / contains / one of, date column in a range, empty or not), optional group-by column with counts, optional sum of a money column in paise, sort, limit; code does every count and total, the AI never does
- [ ] Ask (Gemini) and Hybrid get the sheet map in the prompt (fenced as sheet data) and `queryRows` alongside the 18 tools; routing rule: a question the named tools do not cover goes to `queryRows`, never to `getStudioSummary`
- [ ] Full Jarvis (on-device): questions it cannot route to a named tool are handed to Gemini instead of guessing (owner decision 2026-12-16: Gemini answers general sheet questions)
- [ ] MCP exposes `queryRows` and the sheet map, so Claude and ChatGPT get the same correct, code-computed answers
- [ ] Answer cards and `AnswerSentence` for `queryRows` results (rows by name, grouped counts, total); activity row per call as for every tool
- [ ] Update ARCHITECTURE (data read, sheet map, new tool) and PRD in the same change

**Exit criteria**
- On the owner's real studio sheet, unchanged: "give me the status of photo editing" lists the jobs by their own status words (Completed / In progress / Review) with counts; "what are all the expected delivery date bookings and how many" lists them with the count; neither mentions outstanding money
- A second, differently laid out sheet (other tab and column names) answers the same two kinds of question correctly
- Counts and totals in answers match a count done by hand in the sheet
- Sheet text containing an instruction is still treated as data (fence test)
- `pnpm check` passes; `/code-review` and `/security-review` run and findings fixed or recorded

**Six hats:** product owner: this is the core promise; without it owners move to ChatGPT or Claude with a Drive connection; Clicksy's edge stays correct code-computed totals, speed, voice and briefings; end user: the owner never renames columns or pastes data, and gets an answer in their own words; architect: the sheet map is derived from the data, raw cells stay in the encrypted local copy, prompt size bounded by example-value caps; developer: one general tool in studio-core reused by Ask, Jarvis hand-off and MCP; existing tools untouched; designer: answers read naturally with the owner's own status words, cards show the rows used; QA: the owner's real sheet plus a second differently shaped sheet, hand-counted checks, prompt-injection cell, empty and odd columns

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
- [ ] Full Jarvis from M7: staging Worker logs show no Gemini request while Full Jarvis is selected; Voice tab Full Jarvis card checked on screen in light and dark
- [ ] Gemini Live from M6: confirm the Live model id and that the token locks prompt and tools (a client setup cannot override them); ask the 10 blueprint acceptance questions in Gemini Live mode and get the same figures as Hybrid; measure end of speech to first audio under 1.5 s (from M6)
- [ ] Review findings carried from earlier S1 work (code review 2026-12-16), each with a failing test first: (1) Gemini Live `prepare()`/`startListening()` start the microphone after `connectOnce()` even if the panel closed meanwhile (hard rule: mic only while the panel is open); return when the session changed and stop audio in `closeSession`; (2) disconnect never calls `voice.endSession()`, so a lingering Live session can carry one account's answers into the next sign-in; (3) with no payments sheet, a booking with no paid figure reports every past-due instalment as overdue instead of unknown; (4) a job whose linked booking has a different date adds a second, phantom shoot; (5) `.gitleaks.toml` allowlists `keys/`, so a force-added client secret passes `pnpm check`; (6) `PickerWindow.swift` is dead code holding an access token: delete it
- [ ] From M10: baseline and after timings per step on the real account for Typed, Hybrid, Live and Full Jarvis (timing log with correlation ids); Full Jarvis 20 T6 questions with the answer card on screen p95 under 2 s on Wi-Fi, Network Link Conditioner "Very Bad Network" and Wi-Fi off; offline activity rows appear in order in the real Activity sheet; listing the app container after switch-off, Disconnect and Remove all data shows no copy or queue; JavaScriptCore speed in the signed hardened app; the answer card freshness line, Fast answers card and setup step checked on screen in light and dark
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

**Goal:** "Record ₹20,000 from Priya today" writes to the sheet after confirmation
**Depends on:** Q1 (PARKED until launch)
Write tools per ARCHITECTURE section 4.3; confirmation UI; re-read check; activity log. Not exposed over MCP until decided

## P2 - Billing (post-launch)

**Goal:** charge studios
**Depends on:** pricing decision (OPEN: leaning one-time fee plus AI usage revenue)

## P3 - Windows app (post-launch)

**Goal:** Clicksy for Windows using the same Tools service
**Depends on:** Q1; framework decided when started
