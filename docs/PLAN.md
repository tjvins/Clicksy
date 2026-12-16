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
| M10 | Fast answers: local studio copy, answers in 2 s on slow internet | TODO |
| D1 | Pilot sheets inspection and mapping specification | PARKED |
| S1 | Technical spikes: Picker, latency, models, speech, Live token | IN PROGRESS |
| Q1 | Pilot release: notarized DMG, legal pages, reconciliation | TODO |
| Q99 | Production hardening (last, before public launch) | PARKED |
| P1 | Voice data entry (write back to Sheets) | PARKED |
| P2 | Billing | PARKED |
| P3 | Windows app | PARKED |

**Every phase exit also requires:** `scripts/check.sh` passes (from T1 on); tests green; the owning doc updated in the same change; `/code-review` and `/security-review` run and findings fixed or recorded; financial results reconciled against the source sheet where the phase touches money

---





## M10 - Fast answers

**Goal:** an answer appears within 2 s of asking, even on slow or no internet (user decision, 2026-12-16: today answers take 6-10 s and Indian studio internet is often slow)
**Depends on:** M7 (Full Jarvis), M8 (Privacy & Security tab)

**Why this design:** on a slow connection every trip over the owner's internet costs 1-3 s, so 2 s is only reachable with no trip at all. Full Jarvis already runs the AI on the Mac; this phase moves its data and calculations there too. Gemini modes still need the internet and are sped up by a server copy, but are not held to 2 s on slow internet

**Tasks**
- [ ] Measure first, on the real connected account: log per step (token check, mapping read, sheet read, each model turn, card shown, first spoken word) with the correlation id, for Typed, Hybrid, Live and Full Jarvis; record the baseline in this section
- [ ] Bundle `packages/studio-core` plus the tool runner and the fenced `modelResult` builder (moved from `services/tools` into studio-core so both share it) into one JS file with esbuild; run it on the Mac in JavaScriptCore. No calculation is rewritten in Swift
- [ ] Parity test: every tool over the T5/T6 fixtures gives byte-identical `result` and `modelResult` from the Worker and from the Mac bundle; `pnpm check` runs it
- [ ] Local studio copy: on connect, Reload and every 15 min while online, the Mac reads the mapped tabs straight from Google (one `batchGet` per spreadsheet, same `drive.file` token) and stores the rows in an encrypted file in the app container (`EncryptedCache`, AES-GCM, key in the Keychain). Before re-reading, one Drive `modifiedTime` check per spreadsheet skips unchanged ones. Mapping profile cached the same way
- [ ] Full Jarvis tool calls run against the local copy through the bundle, never `/v1/tools`, when the copy exists; with no copy it falls back to `/v1/tools` as today
- [ ] Single-pass answers: prewarm the Foundation Models session when the talk panel opens; the model picks one tool and its arguments in one guided-generation call; the card and spoken sentence come from the existing presenters, so a second model turn is needed only for questions that need two or more tools
- [ ] Freshness: every answer from the local copy shows "From your sheets, updated 10:42"; a copy older than 24 h shows an amber "Data may be out of date - Reload" line; Reload shows progress and the last update time
- [ ] Activity log offline: local tool calls queue their activity rows (encrypted, with correlation ids) and flush in order when online through a new `POST /v1/activity` (Zod-validated, at most 100 rows a call, same auth as `/v1/tools`)
- [ ] Consent: setup checklist step and a Privacy & Security switch "Keep an encrypted copy of my studio data on this Mac for fast and offline answers" (on after the owner accepts in setup). Off deletes the copy and the queue. Disconnect and "Remove all Clicksy data" wipe both. Location is fixed to the app container (a user-chosen folder could not be encrypted and locked the same way)
- [ ] Server copy for Gemini modes and Claude/ChatGPT: per-isolate memory cache of the Google token check (until token expiry), mapping profile and sheet rows (60 s, keyed by SHA-256 of token and spreadsheet id, revalidated by Drive `modifiedTime`); no studio data written to KV or disk
- [ ] Update ARCHITECTURE (module map, data locations, budgets, decisions), DESIGN (freshness line, consent copy) and PRD if a feature description changes

**Exit criteria**
- Full Jarvis, on the real connected account, 20 of the T6 questions: answer card on screen p95 under 2 s from Enter or end of speech, measured three ways: normal Wi-Fi, macOS Network Link Conditioner "Very Bad Network", and Wi-Fi off
- Parity test green: Mac bundle and Worker give identical results for every tool
- A sheet edited at Google shows in the next answer within 15 min while online, or at once after Reload; a stale copy shows the warning
- Activity rows made offline appear in the Activity sheet, in order, after reconnecting
- Switching the copy off, disconnecting and "Remove all Clicksy data" each leave no copy file or queue on disk (checked by listing the container)
- Gemini modes: second and later tool calls in one question skip the Google sheet read (seen in the timing log); baseline versus after recorded

**Six hats:** product owner: the 2 s promise is made for Full Jarvis, and Gemini modes are honestly "faster", not 2 s; end user: the owner keeps working in their sheets and sees when an answer is from an older copy; architect: one studio-core in two runtimes, guarded by the parity test, no second implementation; developer: reuse `EncryptedCache`, presenters and the tool registry, add one endpoint; designer: one freshness line, one consent switch, no new screen; QA: measured on the real account under throttled and offline networks, never only on fixtures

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
