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


## Q1 - Pilot release

**Goal:** the pilot owner runs the studio from phOS for two weeks
**Depends on:** all D, S, T and M phases

**Tasks**
- [ ] Manual `release:dmg` script: Developer ID signing, notarization (`notarytool`), stapled DMG (needs an Apple Developer account)
  - 2026-12-17: `pnpm release:dmg` builds a universal DMG signed with Developer ID; demo builds skip notarization (the tester allows the app once in Privacy & Security); `--notarize` (credentials saved as keychain profile `phos-notary`) is not yet run end to end. Google OAuth consent screen published to production, branding verified 2026-12-17
- [ ] Privacy policy and terms pages; DPDP processor terms
- [ ] Pilot owner checks the financial answers against their own sheets in phOS (sheets never shared), including the T4 totals and the T4 assumptions (blank status = received, negative received = discount)
- [ ] Two-week pilot; collect wrong answers and missing data
- [ ] From S1: record the measured figures not written down in S1 (speech accuracy on the 30 questions, latency p95s, Full Jarvis RAM, `eval:ask` score of at least 47 of 50) in ARCHITECTURE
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

**Goal:** charge studios
**Depends on:** pricing decision (OPEN: leaning one-time fee plus AI usage revenue)

## P3 - Windows app (post-launch)

**Goal:** phOS for Windows using the same Tools service
**Depends on:** Q1; framework decided when started
