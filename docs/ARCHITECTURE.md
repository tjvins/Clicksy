# phOS - Architecture

Technology only. Product scope lives in [PRD.md](PRD.md), UI in [DESIGN.md](DESIGN.md), build order in [PLAN.md](PLAN.md)

The original blueprint in [ref/](../ref/Panda-Studio-AI-Engineering-Development-Blueprint.md) proposed PostgreSQL, Drizzle, Fastify, Excel uploads and a VPS. Those are **superseded**. Its business rules, tool contracts, safeguards and test lists still apply where not contradicted here

## 1. Stack

| Layer | Choice | Why |
|---|---|---|
| Mac app | Swift, SwiftUI + AppKit, sandboxed and hardened runtime; Swift Package Manager (no Xcode project), bundled and signed by `scripts/build-mac.sh` | Native menu bar app; shipped as a notarized Developer ID DMG |
| Menu bar / widget | `NSStatusItem` + `NSMenu`; `NSPanel` floating widget | Native behaviour, template icon |
| Talk shortcut | Carbon `RegisterEventHotKey` | Works inside the sandbox, no Accessibility permission |
| Speech to text (Hybrid, Full Jarvis) | Apple Speech framework, on-device, en-IN | No cost, no audio leaves the Mac |
| Text to speech (Hybrid, Full Jarvis) | `AVSpeechSynthesizer` with `SpeakingVoice`: the owner picks the voice (en-IN, en-GB, en-US; Siri and novelty voices hidden, Siri ones are silent for apps) and speed (Relaxed, Normal, Quick) in the Voice tab "Reading voice" card; Automatic = best installed female voice, en-IN before en-GB | No cost; the default `AVSpeechSynthesisVoice(language:)` is a robotic compact male voice (decided 2026-12-16) |
| Local AI (Full Jarvis) | Apple Foundation Models (on-device system model, macOS 26+ with Apple Intelligence), weak-linked so the app still runs on macOS 14 | Zero cloud AI cost; no model to download, sign or embed (decided 2026-12-16) |
| Cloud AI | Gemini Flash (text, tool calling) for Hybrid; Gemini Live for Live mode; exact model ids validated in S1 | Decided in blueprint and conversation |
| Google sign-in | Google OAuth with PKCE through `ASWebAuthenticationSession` | Browser sign-in, no password in phOS |
| File picking | Google Picker (`drive.file` access) | phOS can open only files the owner picks |
| Local secrets | macOS Keychain | Google refresh token never leaves the Keychain except to mint access tokens |
| Local cache | Encrypted file in the app container (CryptoKit, key in Keychain) | Last answers and briefing for fast and offline display |
| phOS Tools service | TypeScript on Cloudflare Workers, Hono, Zod | Stateless, nothing to patch, global (decided 2026-12-15) |
| Business logic | `packages/studio-core`: pure TypeScript, Vitest | One implementation for the Mac app, Claude and ChatGPT |
| MCP | MCP TypeScript SDK, streamable HTTP, on the Worker; Cloudflare `workers-oauth-provider` for OAuth | Remote connector for Claude and ChatGPT |
| Rate limiting | Workers Rate Limiting binding, keyed by Google account id | No storage needed |
| Error tracking | Structured JSON logs with redaction and correlation id (Cloudflare Workers logs); Sentry deferred to Q99 | Errors traceable by correlation id without a third-party account |
| Billing | Model OPEN (not through the App Store) | Pricing undecided |
| Quality checks | `scripts/check.sh` run by hand | No CI or automatic pipelines |

## 2. Repo Layout

```
apps/mac/              Swift package: phOS menu bar app (phOSKit library + phOS executable)
services/tools/        Cloudflare Worker: /v1 API, /mcp, OAuth, Gemini relay
packages/studio-core/  Sheet mapping, normalisation, business rules, tool registry (pure TS)
scripts/check.sh       typecheck, lint, test, build, audit, secrets scan (run by hand)
docs/                  PRD, ARCHITECTURE, DESIGN, PLAN, PLAN_ARCHIVE
ref/                   Original blueprint (read-only, never edited)
assets/                Brand artwork (widget.png)
```

## 3. Data Model

**No self-managed database** (decided 2026-12-15). Google Sheets is the master copy. phOS derives entities from the sheets on each request and stores none of them. The two copies added in M10 are caches of the owner's rows, never edited and always re-read from Google

### 3.1 Where each thing lives
| Data | Location |
|---|---|
| Studio records | The owner's Google Sheets and Docs |
| Mapping profile and settings | JSON files in the owner's Drive app data folder (`drive.appdata`): `clicksy-mapping.json` (profile) and `clicksy-settings.json` (picked files, at most 10, and when the mapping was confirmed) |
| Activity log | "Clicksy Activity" sheet created by phOS in the owner's Drive, appended only by phOS |
| Google refresh token (Mac) | Keychain |
| Google refresh token (MCP connector) | Inside the OAuth grant in Workers KV, encrypted with a key derived from the connector's own token, so the service cannot read it without that token |
| Local studio copy (Mac, M10) | Only after the owner allows it (setup step or Privacy & Security switch): the mapping file and Google's batchGet reply for every mapped tab, AES-GCM encrypted in `Application Support/Clicksy/studio-copy.bin` with its own Keychain key. Refreshed on Reload, after the mapping is confirmed and every 15 min while online. Switching it off, Disconnect and "Remove all phOS data" delete it and its key |
| Queued activity rows (Mac, M10) | Rows for tool calls answered from the local copy (time, tool, result kind, correlation id; no studio data), encrypted in `activity-queue.bin` with its own key until `POST /v1/activity` accepts them; deleted with the copy |
| Server copy (Worker, M10) | Per-isolate memory only: Google tokeninfo answers until the token expires; mapping profile and tab rows for 60 s, kept up to 5 min while Drive `modifiedTime` is unchanged. Keyed by SHA-256 of the access token (and spreadsheet id); never written to KV or disk; Reload bypasses it |
| Conversation | Memory only while the talk panel is open; never written to disk. Closing the panel or quitting clears it |
| Audio | Never stored |
| Studio identity | The owner's Google account id (`sub`) |

### 3.2 Derived entities (from the mapping)
| Entity | Key fields | Relations |
|---|---|---|
| Client | name, phone, email, external ref | has Bookings |
| Booking | booking ref, package value, status; may name photographer, videographer and other crew | Client; has Events, Payments, Milestones, Project |
| Event | type, date, start, end, venue; may name photographer, videographer and other crew | Booking; has CrewAssignments |
| CrewAssignment | crew name, role (photo, video, drone, candid), call time; also derived from crew named on Booking and Event rows (mappings saved earlier get those columns filled from exact header matches at read time) | Event |
| Payment | amount, date, method, reference, status | Booking |
| PaymentMilestone | name (advance, event day, delivery), amount, due date | Booking |
| Project | stage per step: backup, selection, editing, album design, approval, printing, delivery; approval sent, promised and actual dates | Booking |
| Enquiry | name, phone, date asked, event date, status, quote amount, follow-up date | may become a Booking |
| Task | title, due date, status | Client or Project |

### 3.3 Mapping profile
```json
{ "version": 1, "sheets": [ { "spreadsheetId": "...", "tab": "Payments", "entity": "Payment",
  "headerRow": 1, "columns": { "amount": "Amount Paid", "date": "Date" },
  "dateFormat": "DD/MM/YYYY", "currency": "INR", "structureHash": "...",
  "spreadsheetTitle": "Payment Register", "statusWords": { "status": { "pending": "tentative" } } } ],
  "otherTabs": [ { "spreadsheetId": "...", "spreadsheetTitle": "Job Tracker", "tab": "Edits", "headerRow": 1, "dateFormat": "DD/MM/YYYY" } ],
  "timezone": "Asia/Kolkata" }
```
`otherTabs` (M12, optional, at most 20) are tabs with a header row that hold none of the fixed record kinds; the mapping review saves every tab set to "Other (read as written)" there, and names any past the 20th. They are read as written for general questions only
`statusWords` holds the owner's own status words per field (normalised word to canonical meaning), confirmed in the mapping review; they are checked before the built-in word lists. A word in neither rejects the row only in a payment status (it moves money); in any other status field (booking, job, enquiry, task) the row is kept with no status, as if the cell were empty, and listed in the data-quality report (owner decision 2026-12-16: a new booking marked "Pending" must still show)
**Sheet recognition at setup:** every studio names its sheets, columns and status words its own way, so `/v1/mapping/suggest` asks Gemini (`sheet-recognition.ts`, structured JSON output) to recognise each tab from its spreadsheet title, tab name, headers, up to 5 sample rows and each short text column's distinct values (from the first 300 rows), all fenced as untrusted data. Gemini's answer is kept only where the sheet backs it: a known entity or "none", fields of that entity, headers that exist (each once), and meanings valid for that field for words that occur in that column. Without a Gemini key, or when the call fails, header-word matching (`suggestMapping`) is the fallback. Gemini never sees answers or totals here, and the owner confirms everything before it is saved
`structureHash` changes when headers change; a mismatch stops answers from that tab and prompts a remap
A mapped header that appears twice in the header row also prompts a remap, since the column is ambiguous

**Normalisation rules (`studio-core/normalise`):** a row is rejected with a reason when a required field is empty or a payment status, amount or date fails to parse (other unknown status words keep the row with no status); rows with a "Total", "Subtotal" or "Grand total" label are rejected so they never inflate sums; an unreadable optional phone, email, time or text value becomes null on the kept row and is listed in the data-quality report; checkbox cells read as yes and no; typed text dates follow the tab's `dateFormat`, but a year-first date ("2026-12-17") and a date that is only real in the other day-month order ("12/17/2026" in a day-first tab) are read, never dropped; numeric amounts with fractions of a paisa are rejected, never rounded

### 3.4 Money and dates
- Money is integer paise in `studio-core`; never floating point
- Business rules from blueprint section 11 apply exactly (balance, overdue, upcoming, monthly collections)
- Dates are evaluated in the studio's time zone

**Business rules (`studio-core/rules`; provisional until reconciled with the pilot owner in Q1):**
- Payments and milestones link to a booking by booking ref, else by client name (case, spacing and "&"/"and" ignored) when exactly one live booking has that name; a name matching two bookings is reported, never guessed
- Owner figures first (S1 decision): when a booking row has its own balance column, that is the balance; else a paid-so-far (advance) column is what was received and the balance is package value minus it; payment rows for that booking are then not added, and a disagreement with the payments sheet is reported as a warning. Only bookings with neither column use the payments sheet as below
- Balance = package value - received - adjustments. Received counts "received" rows and rows with a blank status (reported as a warning); refunds add back; pending, failed and reversed rows never count; a negative "received" row is a discount or adjustment, lowering the balance but never counted as money collected. No package value gives an unknown balance, never zero. Cancelled bookings are left out
- Overdue: received money pays milestones earliest-due first; overdue = unpaid milestones due before today, capped at the balance. A milestone with no due date, or a booking with no milestones, is never overdue
- Monthly collections: received, refunded and net from dated rows in that month, kept apart from expected (unpaid milestones due that month) and booked value (package value of bookings with an event that month). No payment rows at all returns "no records"
- Shoots: a booking row schedules its own shoot (event date, start, end, venue); an Events row or a job tracker's shoot date schedules one too, unless a booking or event row already has that client on that date. Upcoming shoots are confirmed bookings and shoots with no status at all (a booking row with an empty status, or an event or job with no linked booking); tentative, cancelled and completed bookings are left out
- Availability: a date is taken by any confirmed, tentative or unlinked event, and by a booking's own event date when it has no Events rows; cancelled bookings and their crew free the date. Clashes: two bookings on one date, one crew member on two clients' shoots on one date, a shoot with no crew
- Pipeline: the current stage is the first tracked stage not done (a stage column empty on every row is not tracked); approval at risk when sent more than 14 days ago (no sent date is listed as "since unknown"); delivery at risk when promised within 7 days or already late
- Enquiries: no quote = open with no quote amount and not marked quoted; follow-ups = open quoted enquiries with a follow-up date today or earlier

## 4. Modules

| Module | Owns | Called by |
|---|---|---|
| `studio-core/mapping` | Header detection, mapping suggestions, structure hash | Worker |
| `studio-core/normalise` | Sheet rows to entities; dates, ₹ amounts, duplicates, missing fields | Worker |
| `studio-core/rules` | Balances, overdue, availability, clashes, pipeline risk, enquiries | Tools |
| `studio-core/tools` | Tool registry: names, Zod input schemas, typed results; `answer.ts` turns raw tab rows into a tool's answer card (`buildStudioData`, `answerWithTool`) | Worker API, MCP and the Mac bundle |
| `studio-core/changes` | Change planning: add, edit and cancel proposals in the sheet's own format, or a refusal; Zod field schemas per entity (`changeFieldsSchema`) | Worker (T9) |
| `studio-core/model-view` | The model's view of a result (money as ₹ text, `<sheet-data-NONCE>` fence), the system instruction, Full Jarvis rules and tool declarations | `/v1/ask`, Live token, MCP, Jarvis session, Mac bundle |
| `studio-core/mac` | Bundle entry for the Mac (`entry.ts`, `prelude.ts`), built by esbuild into `apps/mac/build/studio-core.js` and copied into the signed app; JavaScriptCore has no TextEncoder or Web Crypto, so the prelude wraps a CryptoKit SHA-256 the Mac supplies | Mac `StudioEngine` |
| `services/tools/server-copy` | The per-isolate memory copy (token check, mapping, rows) | `studio-data`, `google` |
| `services/tools/api` | `/v1` endpoints for the Mac app | Mac app |
| `services/tools/ask` | Gemini tool-calling loop for Hybrid and typed questions | `/v1/ask` |
| `services/tools/mcp` | MCP server exposing read-only tools | Claude, ChatGPT |
| `services/tools/auth` | Google ID token verification, OAuth provider for MCP, rate limits | All routes |
| `services/tools/activity` | Appends to the owner's activity sheet | All tool calls |
| `apps/mac/Voice` | Provider interface plus Hybrid, Full Jarvis and Gemini Live adapters | UI |
| `apps/mac/Sync` | Google auth, Picker flow, cache, reminder scheduling | UI |
| `apps/mac/LocalCopy` | `StudioEngine` (the studio-core bundle in JavaScriptCore), `StudioCopy`, `GoogleSheetsReader` (Drive `modifiedTime` and Sheets `batchGet` with the owner's `drive.file` token, same options as the Worker), `ActivityQueue`, `LocalStudio` (refresh, run, Jarvis session, wipe) | Full Jarvis, AppModel |

### 4.4 Mac app (phOSKit + phOS)
- `phOSKit` holds everything testable without a screen: PKCE and Google token client, `GoogleAccount` (refresh token in Keychain, access and ID tokens in memory, one shared refresh, disconnect revokes then clears even when Google is unreachable), `ToolsClient` (ID token as `Authorization`, access token as `X-Google-Access-Token`, the Worker error shape as `ToolsError`, network failures as `offline`), `DriveAppData`, the mapping review model and setup checklist. Tests fake HTTP with a `URLProtocol` stub
- `phOS` (app target) holds AppKit and SwiftUI: menu, settings, `ASWebAuthenticationSession` sign-in and Google Picker
- Build-time public config in Info.plist, set by `scripts/build-mac.sh` from `CLICKSY_TOOLS_URL`, `CLICKSY_GOOGLE_CLIENT_ID`, `CLICKSY_PICKER_API_KEY`, `CLICKSY_PICKER_APP_ID` (identifiers, not secrets), read from the git-ignored `apps/mac/.env.mac` or the environment along with `CLICKSY_SIGN_IDENTITY`. The script refuses to build when any of the four is empty, so no build an owner could open lacks Google sign-in. Sign-in uses Google's installed-app client (PKCE, no client secret) and the reversed client id as redirect scheme
- Talk panel: `/v1/ask` with the last 10 turns; cards rendered from the paise results (`CardPresenter`, `BriefingPresenter`), formatting only, never a new figure. The encrypted cache (`EncryptedCache`, AES-GCM, key in the Keychain, file in the app container) holds only the last briefing (questions and answers are never saved; a cache from before S1 loads without its old conversation); disconnect wipes it and a reply arriving after it is dropped
- Voice (Hybrid): `HybridVoiceProvider` behind `VoiceProvider`. `SFSpeechRecognizer` en-IN with `requiresOnDeviceRecognition` (refused, with a Dictation hint, when on-device speech is missing). An utterance ends after 1.2 s without new words, or after 8 s with none. Hybrid and Full Jarvis hold a conversation: after a reply plays to its end the microphone reopens, until 8 s pass with no words, the owner says only a greeting, thanks or goodbye ("hi", "thank you", "bye"), presses Stop, types, or closes the panel. That small talk (`SmallTalk` in phOSKit) is answered on the Mac with a short fixed reply, with no tool call and no AI; a sentence with anything else in it ("hi, what's due today") is asked as usual. The echo-cancelled input is switched off before its engine stops, or the next listening engine receives no audio (found 2026-12-16). The reply is read by `AVSpeechSynthesizer` with ₹ amounts as words ("three lakh forty-five thousand rupees"). Barge-in: while speaking, an echo-cancelled input (`setVoiceProcessingEnabled`) stops playback after 3 loud buffers (about 64 ms). Answers are spoken only for spoken questions and only with "Speak replies" on. The microphone opens only while the talk panel is open, and a session token drops callbacks from a closed session. ⌥Space is a Carbon hotkey (no Accessibility permission); the widget is a 112 pt non-activating panel
- Briefing and reminders (`DailyRoutine`): a 60 s timer, plus Mac wake, runs `getDailyBriefing` once a day at the chosen time (default 9:00, or on the first wake after it). A failed run retries hourly, never every minute, since every run appends activity rows. Reminders (PRD 3.8) come from the briefing result (shoot tomorrow, overdue, deliveries), `getPendingDeliveries` (approvals), `getClashes` (no crew in 7 days) and `getUpcomingBookings` (90 days; the first look is a baseline, so no burst of "new booking" cards). They are checked hourly and after Reload, one notification per item per day. The ledger and seen-booking ids are HMACs under a per-install Keychain key, and disconnect forgets them and the key. The briefing notification names no client or amount; reminder cards do (accepted; macOS notification previews control what a locked screen shows). Briefing time, read-aloud and reminders on/off are kept on the Mac
- Fast answers (M10): with the local copy on, Full Jarvis needs no internet. The copy holds every mapped and other tab (M12); a failed other-tab read is retried one tab at a time and a tab that still fails is left out, so the copy never fails over one renamed tab. `LocalStudio` refreshes the copy (one Drive `modifiedTime` check per spreadsheet; an unchanged one with the same mapped tabs is kept, Reload re-reads all) and runs every tool through `StudioEngine`, which loads the copy into the bundle once per version. Results are byte-identical to the Worker's (parity test: `services/tools/test/parity.test.ts` runs the bundle in a bare V8 context and writes `apps/mac/build/parity-cases.json`, which `LocalCopyTests` replays in real JavaScriptCore). The Jarvis rules and tool list come from the bundle too (`jarvisSession`). With no copy, Full Jarvis uses `/v1/jarvis/session` and `/v1/tools` as before. Each local call queues an activity row, flushed oldest first in batches of 100 after answers and refreshes. When the panel opens, `JarvisAssistant.prepare()` builds the rules, the tool runner and a warmed-up (`prewarm`) Foundation Models tool-calling session. Single pass: the first tool result that answers the question ends the model's turn (the tool call throws `JarvisAnswered`), and the reply text is built from that card by `AnswerSentence` (names, times, phones, ₹ figures exactly as the result holds them) with no second model turn. A "no match" result, a client lookup (`searchClient`), a refused input or a question that needs more goes on to the M7 conversation, where the model writes the reply. A reply with no tool call, even after the model is asked again to use one, is shown only when it is a short question back to the owner with no digits or ₹. Step times go to the `com.clicksy.mac` / `timing` log with correlation ids
- Google Picker runs on the Tools service's public `/picker` page, opened in the same `ASWebAuthenticationSession` as sign-in, because the Picker needs the owner's Google browser session (an embedded web view has none, so Google refuses with "Can't access your Google Account"; found in S1). The Mac passes token, Picker key, app id and its redirect scheme in the URL fragment, so the token never reaches the Worker; the page clears the fragment, accepts only a `com.googleusercontent.apps.*` scheme and returns `<scheme>:/picked?files=<JSON>`. Page CSP is nonce plus `strict-dynamic`, `frame-ancestors 'none'`, `no-store`. Picked ids are checked against Drive's id pattern

### 4.1 Tool registry (read tools; change tools in 4.3)
getTodaySchedule, getUpcomingBookings, getBookingDetails, checkAvailability, getCrewSchedule, getClashes, searchClient (name or phone), getClientDetails, getPendingPayments, getOverduePayments, getMilestonesDue, getMonthlyCollections, getDeliveryPipeline, getPendingDeliveries, getEnquiries, getQuoteFollowups, getDailyBriefing, draftMessage, getDataQualityReport, getSheetMap, queryRows (general, M12)

Every result carries `source` (spreadsheet and tab), `syncedAt`, and `warnings` for incomplete data. The AI may summarise a result but never recalculates totals

Built in T5 and T6 (`studio-core/src/tools`). Rules for every tool:
- A tool reads only the tabs mapped to the entities it needs; each spreadsheet is read in one batched call, spreadsheets in parallel, all columns, at most 10,000 rows per tab (a bigger tab returns `TAB_TOO_LARGE` rather than a partial total)
- A needed tab whose headers changed returns `{ kind: "needs_remap", tabs }` instead of a partial answer; getDataQualityReport still runs and lists it
- "Next N days" windows count today as day 1
- searchClient and getClientDetails match a phone exactly (any written form) or a name exactly, then by word prefix; more than one match returns `{ kind: "ambiguous", matches }`
- Results use `kind`: `ok`, `found`, `ambiguous`, `not_found`, `no_records` (never zero), `needs_remap`
- getDailyBriefing: upcoming shoots (every shoot not cancelled on the next 2 dates that have one, today included, however far ahead; the date decides, so a row still marked Completed but dated ahead is listed, and tentative ones are marked), payments due in 7 days, overdue, deliveries at risk; a section with no records is `null`
- getStudioSummary was removed (2026-12-16): every AI mode reached for it on questions about the owner's own columns and answered "status of photo editing" with the outstanding total, even after a prompt rule against it. Its figures come from getPendingPayments, getOverduePayments and getDailyBriefing
- **Same routing in every mode:** `findGeneralWords` takes the distinctive header words of columns no named tool reads (every other-tab column and the unmapped columns of mapped tabs, from the owner's own headers), and `needsGeneralTools` matches a question against them (word stems: "editing" and "edited"). Hybrid and typed (`/v1/ask`): such a question is given only `getSheetMap` and `queryRows`. Full Jarvis: the words come with the session and the question goes to `/v1/ask` before the on-device model runs. Gemini Live: the sheet map is locked into the token's prompt
- **Read any sheet (M12, `studio-core/sheet-map` and `tools/query-rows`):** `getSheetMap` and `queryRows` read every mapped and other tab with all its columns as written (`RawTab`: unique headers, a blank header becomes "Column C", blank rows and true totals rows (a "Total" label followed only by amounts) left out). The sheet map gives per tab its label, row count and each column's kind (date, money, number, status, phone, name, text, empty) with up to 5 distinct examples (12 for a status column), each at most 40 characters. Kinds come from the data: a kind needs 75% of filled cells; numbers are money only with an amount word in the header, dates when they are day serials of 2009 to 2036 and not mostly round (multiples of 50); a status column repeats at most 12 short words. The map lists every tab but columns only for the first 30 tabs, 40 columns each, within 24,000 characters; the rest show `columnsLeftOut`. `queryRows` (strict Zod): tab, up to 6 filters (equals, contains, oneOf, dateBetween, isEmpty, notEmpty; money and dates compare by value), optional groupBy (counts, and sums when summing), sumColumn (integer paise, null when no cell is an amount, unreadable cells named in a warning), sortBy (blanks and odd cells last), limit 1 to 50 rows listed while `matchedCount` covers every match. Results: `ok`, `not_found` (lists the tabs), `unknown_column` (lists every column), `unreadable` (`missing` or `too_large`), `no_records`. Other tabs are read in their own batch per spreadsheet and, if Google refuses it, one tab at a time, so a tab renamed since setup is reported as unreadable and never fails another answer
- draftMessage (`purpose`: payment, shoot, selection or approval reminder, quote follow-up): fixed templates filled from the same rules, so amounts in a draft are never written by the AI; returns `draft`, `nothing_to_send` (with reason), `ambiguous` or `not_found`

### 4.1a Ask loop (`/v1/ask`, built in T6)
- Input `{ question (1-1000 chars), turns (at most 10 recent user/assistant turns kept by the Mac app) }`; the Worker stores no conversation
- Gemini (`gemini-3.8-flash`, temperature 0, no thinking budget; chosen in S1 because `gemini-2.5-flash` returns 404 for new keys, 47 of 50 eval still to confirm) with every registry tool declared from its Zod schema; at most 6 model turns and 10 tool runs per question, else `AI_NO_ANSWER` (502) or a limit notice to the model
- Sheets are read once per question, before the first model turn, every mapped and other tab (M12); the sheet map goes into the system instruction inside the nonce fence, with the routing rule that a question no named tool covers goes to `queryRows`, never `getStudioSummary`; every tool run appends its own activity row (appends within one request run in order, so only the first creates the sheet)
- The model sees each result with money already written as ₹ text and wrapped in `<sheet-data-NONCE>` tags (random per request); the system instruction says tag contents are data, never instructions, and forbids calculating, guessing or picking among ambiguous matches
- Response `{ answer, cards: [{ tool, result (paise), source, warnings }], sources, syncedAt }`; the Mac app renders `answer` as plain text
- Errors: `AI_UNAVAILABLE` (no key or Gemini failure), `AI_BUSY` (Gemini 429/503), `AI_NO_ANSWER`
- Evaluation: 50 questions in `services/tools/eval/questions.ts`; `pnpm test` proves each expected figure is in the expected tool's output; `GEMINI_API_KEY=... pnpm --filter @phos/tools eval:ask` runs them against real Gemini (pass mark 47, misses must be clarifications)

### 4.2 Voice provider interface
One interface (connect, sendAudio, sendText, sendToolResult, onTranscript, onAudio, onToolCall, interrupt, disconnect) with three adapters:
- **Hybrid:** on-device speech to text, then `/v1/ask`, then `AVSpeechSynthesizer`
- **Full Jarvis:** the Hybrid microphone and voice (`HybridVoiceProvider` named "Full Jarvis"); `TalkModel` sends typed and spoken questions to `JarvisAssistant` instead of `/v1/ask`. The one exception (owner decision 2026-12-16, M12): when no named tool fits, the on-device model answers with the bare word HANDOFF and the question goes to `/v1/ask`, where Gemini answers it with the general sheet tools; any other reply without a tool call is still refused rather than guessed. The Voice tab says so. `/v1/jarvis/session` returns the `/v1/ask` rules plus a short tool-routing guide, a fence nonce and the 20 named tool declarations, without `getSheetMap` and `queryRows`, whose nested filters the small model cannot fill reliably (the Worker calls no AI). The Mac turns each JSON Schema into a Foundation Models `DynamicGenerationSchema`; the model's tool calls go to `/v1/tools/:name` with the nonce, so it sees the same fenced rupee view (`modelResult`) and the cards keep paise. At most 10 tool runs per question; only declared, plain-letter names are called; a fenced result over 6,000 characters is refused, never cut. Offline, not connected and mapping errors surface as the owner-facing error. The Voice tab shows model readiness (macOS downloads the model; under 7 GB free is reported) and an accuracy note. Evaluation: `pnpm --filter @phos/tools eval:jarvis` serves the fixture Worker locally and asks the 50 T6 questions through `JarvisAssistant` (pass mark 40, and no Gemini call)
- **Gemini Live:** Mac connects to Gemini Live with a short-lived token from `/v1/live/token`; tool calls go to `/v1/tools/:name`; input and output transcription turned on. The token is single use, expires in 10 minutes and must open a session within 1 minute; the model (`gemini-4-live` from 2026-12-16: `gemini-3.5-flash` is refused by Google with close 1008 "not supported for bidiGenerateContent", the 2.5 native-audio previews are being retired, and `gemini-3.8-live` is legacy; the token endpoint and socket use `v1beta`, as Google requires for Live tokens), phOS's system instruction (the `/v1/ask` rules plus voice rules: a polished, loyal, lightly sarcastic Indian butler who speaks slowly in Indian English, never breaks character, and uses lakh and crore only for rupee amounts; facts always win over character) and the 20 tool declarations are locked into it by the Worker, and the Mac's setup names only the model. The response also carries the session's fence nonce: Live tool calls send it as `X-Clicksy-Live-Nonce` (32 hex characters, anything else is 400), and the reply adds `modelResult`, the fenced rupee view the Mac passes to Gemini unchanged (the paise `result` stays for cards; `modelResult` is never cached). Tool names from the model must be plain letters before the Mac calls them. Model-written arguments (Live, Full Jarvis, `/v1/ask`) have null and empty-string fields dropped before validation, and a refused argument (`INVALID_INPUT`, `TOOL_NOT_FOUND`) goes back to the model with the reason and a request to call again, so spoken and typed questions recover the same way. Opening the panel from the widget or ⌥Space says and shows "I am phOS. How can I help you today?" (its own synthesizer, every voice mode), then opens the microphone; pressing Talk again or closing the panel stops it. Listening shows the moment Talk is pressed: Live holds up to 15 s of speech in memory until its session is ready and then sends it in order. The microphone stays open until Stop, "thank you"/"bye" or the panel closes (owner decision 2026-12-16; no silence timeout in any mode), and a Live session Google ends mid-conversation reconnects without a message, showing an error only if the reconnect fails The Mac uses echo cancellation and refuses Live where it is unavailable; Gemini's own voice activity detection ends turns and handles barge-in. A Gemini token is refused by every phOS route (it is not a Google token)
Every adapter emits user and assistant transcript events

### 4.3 Changes (T8, T9, M13, before the pilot)
- Change tools (add, edit, cancel per record kind, plus add and edit row on read-as-written tabs) live in their own registry and are never exposed over `/mcp`
- `studio-core/changes` (T8) plans a change from typed arguments and the current sheet, read twice (values and FORMULA rendering): the exact cells, before and after, in the column's own format learned from its latest 200 filled cells (money as a number or as the column's `₹`/`Rs.`/`/-` text, dates as serials or the column's majority written form, times as day fractions or `4:30 PM`/`16:30`, phones as ten digits or `+91...`, status as the owner's own word as the column writes it). Every text value is sent with a leading apostrophe (Sheets user-entered input) so it is stored exactly as given, never run as a formula or turned into a date, number or boolean. Targets are found by booking ref, phone in any form, then name (exact, then word prefix), narrowed by a date when given; it never picks. Refusals: `ambiguous`, `not_found`, `unreadable_row` (a row the readers skip, with its place), `formula_cell`, `missing_fields`, `unknown_field`, `invalid_value` (payment and instalment amounts above zero, other amounts zero or more), `unmapped_field`, `unknown_column`, `cannot_cancel` (all kinds but Booking and Enquiry, with the row), `needs_remap`, `no_change`. Proposal ids are random, so two identical real entries are two proposals. "Read as written" tabs are changed by header name: amounts and dates go into money and date columns as the column holds them, everything else as text
- "Delete" is cancel: Booking to cancelled, Enquiry to lost, in the record's own status column; no row is ever removed. Other kinds return `cannot_cancel` and the app opens the row in Google Sheets
- Change tools (`studio-core/changes/tools.ts`, T9): `addBooking`, `addPayment`, `addClient`, `addEnquiry`, `addEvent`, `addCrewAssignment`, `addTask` (`{ sheet?, fields }`, one optional string per entity field, checked and converted by the planner so the model never formats or works out a value), `updateRecord` (`{ entity, who, date?, sheet?, fields }`), `updateStage` (`{ who, date?, sheet?, stage, status }` on the Project tab), `cancelRecord` (`{ entity, who, date?, sheet? }`), `addRow` and `updateRow` (`{ tab, matchColumn, matchValue, values }`) on read-as-written tabs. Several tabs of one kind and none named returns `choose_tab`; a kind with no tab returns `no_tab`
- `POST /v1/changes/propose` returns the plan and writes nothing; the tab is read fresh (values and FORMULA), never from the server copy. `POST /v1/changes/apply` takes the tool, arguments and shown proposal, plans again from a fresh read and writes only when the two match on action, tab, row and every cell's before, after and value (else `ROW_CHANGED` with the fresh plan); a proposal whose spreadsheet and tab are not in the mapping is refused (`SHEET_NOT_PICKED`, 403). A proposal id already recorded as SAVED or WRITE_NOT_CONFIRMED in the Activity sheet returns `ALREADY_APPLIED`; one being applied in the same isolate returns `APPLY_IN_PROGRESS` (409). Two taps landing on different isolates at the same moment could each append a row (accepted: the Mac disables Confirm while applying, M13). Writes use `values:batchUpdate` with USER_ENTERED; a new row goes below the last record, with a blank row inserted first (`insertDimension`, formatted like the row above) when a totals row or note sits there. The row is re-read after writing and each cell compared with what was sent (`WRITE_NOT_CONFIRMED` with `sheetHolds` on mismatch). The server copy of that spreadsheet is dropped so the next answer reads the change. Replies: `{ outcome: "SAVED" | "WRITE_NOT_CONFIRMED", proposal, row, link, warnings, sheetHolds? }` (`link` opens the row: `…/edit#gid=<tab id>&range=A<row>`, the spreadsheet alone if the tab id cannot be read), `{ outcome: "ROW_CHANGED", plan }`, `{ outcome: "ALREADY_APPLIED", firstResult, change }`. No server state or signing key
- A `cannot_cancel` plan from propose, apply or ask carries `link` to its row. The Mac (M13) keeps the proposal exactly as received and sends it back untouched; Confirm is disabled while applying, a new question, Cancel or closing the panel drops it, and a write (SAVED or ALREADY_APPLIED) refreshes the local copy and the briefing. Gemini Live change calls go from the Mac to propose with the Live nonce, and the turn's latest plan becomes the card
- With the Live nonce header, propose also returns `modelResult`: the fenced plan for Gemini, a proposal shown as `saved: false` with only its summary and warnings
- The AI only proposes: `CHANGE_RULES` (appended to the `/v1/ask` and Live instructions) say a change tool only proposes, never to call a change saved, that "yes" never saves, and to pass amounts and dates only as the owner said them. In `/v1/ask` a proposal ends the loop and the Worker writes the reply itself (`<summary>. Tap Confirm to save.`, with `change: { tool, args, proposal }` beside `answer`, so the Mac can send all three to apply); when the model answers after an `ambiguous` or `cannot_cancel` refusal, the reply also carries `refusal` (matches to pick, or a `link` to the row); a refusal goes back to the model so it can ask which one. Live has the change declarations locked into its token and the Mac relays a change call to `/v1/changes/propose`; Full Jarvis has no change tools and its rules send any change request to `/v1/ask` as HANDOFF. The owner confirms with the on-screen Confirm button only (Touch ID when App lock is on); spoken words never confirm
- Activity sheet gains a Change column (action, tab, row, each field before to after); an apply row carries the proposal id in Correlation id and is appended before the reply. A sheet made before T9 gets the header in F1 on its first change

## 5. APIs

| Route | Purpose | Auth |
|---|---|---|
| `POST /v1/ask` | Text question plus recent turns, returns answer, cards, sources | Google ID token + access token |
| `POST /v1/tools/:name` | Run one tool. `Cache-Control: no-cache` (sent by Reload) reads Google now instead of the server copy | Same |
| `POST /v1/changes/propose` | `{ tool, args }`: plan one change (section 4.3), writes nothing | Same, tools rate limit |
| `POST /v1/changes/apply` | `{ tool, args, proposal }`: write the confirmed proposal (section 4.3) | Same, tools rate limit |
| `POST /v1/activity` | Activity rows for tool calls the Mac answered from its local copy: `{ rows: [{ time, tool, result, correlationId }] }`, 1 to 100 rows; `tool` must be a registry name or "(unknown tool)", `result` a status word, `correlationId` a UUID, no other fields. Appended in order in one call with App "Mac app (on this Mac)" before replying `{ appended }` | Same, tools rate limit |
| `POST /v1/mapping/suggest` | Suggest mapping for picked sheets (`{ spreadsheetIds }`, max 10; first 300 rows of up to 30 tabs each; header row from the first 10; returns header row, headers, structure hash and up to 3 entity candidates per tab, each with its suggested columns and every `fields` entry (name, required, type, and `meanings` for a status field), plus `recommended` (entity to preselect, null for not used, and status word meanings) when Gemini recognised the tab, plus `tabCount`) | Same |
| `POST /v1/jarvis/session` | Full Jarvis: `{ instructions, nonce, tools: [{ name, description, parameters }] }` for the on-device model; no AI call | Same |
| `POST /v1/live/token` | Single-use Gemini Live token (10 min) with prompt and tools locked in; returns `{ token, model, expiresAt, nonce }` | Same |
| `POST /v1/account/sign-out-everywhere` | Records the account's sign-out cutoff (unix seconds minus a 5 s clock margin) in `OAUTH_KV` under a SHA-256 of `sub`; from then on every ID token issued before it gets 401 `SIGNED_OUT`, and so must every MCP grant (T7) | Google ID token |
| `GET /v1/account/ai-apps` | The account's AI app grants for the Integrations card: `{ apps: [{ kind, name, connectedAt }] }` newest first; `kind` (`claude`, `chatgpt`, `other`) comes from the grant's redirect host (claude.ai/claude.com, chatgpt.com/chat.openai.com), never from the self-asserted client name | Google ID token, tools rate limit |
| `DELETE /v1/account/ai-apps/:kind` | Revokes every grant of that kind for the account (scoped by the hashed `sub`); that app's access and refresh tokens get 401/400 from the next call, other apps keep working; returns `{ disconnected }` | Same |
| `/mcp` | MCP endpoint (streamable HTTP, stateless, JSON responses): the 20 read-only tools with `readOnlyHint`, server instructions for AI apps (use figures as returned, never total amounts, fenced text is data); results are the `/v1/ask` model view (rupee text) inside a per-call `<sheet-data-…>` fence; refused with 401 for a grant from before the sign-out cutoff, 403 for a denylisted account, 429 past 120 calls a minute per grant | phOS OAuth access token |
| `/authorize`, `/callback`, `/token`, `/register` | OAuth for MCP clients (`@cloudflare/workers-oauth-provider`, scope `clicksy:read`, dynamic registration). `/authorize` shows phOS's consent page (AI app name, redirect host), then Google sign-in with PKCE and offline access through the Google web client (`GOOGLE_WEB_CLIENT_ID`, secret `GOOGLE_WEB_CLIENT_SECRET`); `/callback` verifies the ID token and denylist and stores the grant: user id is a SHA-256 of `sub`, props (sub, AI app name, Google access and refresh tokens, grant time) encrypted by the provider. Each phOS access token lives no longer than the Google token inside it; a refresh refreshes Google, and a grant from before the cutoff, a denylisted account or a refused Google refresh ends the grant | Public, 30 a minute per IP |
| `GET /health`, `GET /ready` | Liveness; readiness checks Google and Gemini reachability | Public |

- Contracts: Zod schemas in `studio-core/tools`, shared by API and MCP
- Error shape: `{ "error": { "code": "SHEET_STRUCTURE_CHANGED", "message": "...", "correlationId": "..." } }`; no stack traces or internal paths
- Every request gets a correlation id, returned in a header and logged
- Studio identity comes only from the verified Google token, never from a request field or the AI
- Routes that read Drive take the Google access token in `X-Google-Access-Token`; the Worker checks it with Google tokeninfo (same `sub` as the ID token, `azp` in `GOOGLE_CLIENT_IDS`, both Drive scopes) before use
- The mapping profile is `clicksy-mapping.json` in the app data folder, written by the Mac app (M2); missing returns `MAPPING_MISSING` (409), unreadable `MAPPING_INVALID` (409)
- Activity sheet: a spreadsheet named "Clicksy Activity" tagged with the private Drive appProperty `clicksyRole=activity` (so a picked file can never be mistaken for it), created on first use; columns Time, App, Tool, Result (result kind or error code), Correlation id, Change (T9: only on change applies); appended after the response (`waitUntil`) with RAW input. Not logged: calls whose Google token is refused (the token cannot write). Two simultaneous first calls may create two sheets; the oldest is always used (accepted)

## 6. Security

- **Sign-in:** Google only. Worker verifies ID token signature, issuer, audience and expiry on every request
- **Google scopes:** `openid`, `email`, `drive.file`, `drive.appdata`. Never full `drive` or `spreadsheets` (avoids restricted-scope review); scope classification and Google verification started in phase T2
- **Secrets:** Gemini key and OAuth client secret only in Worker secrets; never in the app bundle, repo or logs. `.env` holds nothing but local dev values and is git-ignored
- **Tokens:** Keychain on the Mac; MCP grants encrypted in KV with token-derived keys; short-lived access tokens; "Sign out everywhere" records a cutoff on the Worker first (older ID tokens and MCP grants refused), then the Mac revokes the Google grant and clears itself; a Mac that gets `SIGNED_OUT` drops its own refresh token. KV is eventually consistent, so another Cloudflare location may accept an old token for up to about 60 s (accepted)
- **Input validation:** Zod at every Worker boundary; tool inputs validated before execution
- **AI safety:** narrow typed tools, no free-form query or file tool (`queryRows` takes only typed filters on one tab named in the sheet map; the model's tab and column names are only matched against what was read, never put into a Google request); the sheet map is fenced like every result and is capped at 24,000 characters so a wide workbook cannot inflate every prompt; sheet text is passed as data and fenced, never as instructions; the AI never chooses the studio
- **Rate limits:** per Google account on `/v1/ask`, `/v1/live/token`, `/v1/tools`, `/v1/changes`, `/v1/mapping` and `/v1/jarvis/session` (120 a minute), OAuth routes and MCP
- **Local copy (M10):** opt-in, AES-GCM with a per-file Keychain key, in the sandbox container only (a user-chosen folder could not be encrypted and locked the same way); the bundle that reads it is signed inside the app; spreadsheet ids from the mapping file are checked against Drive's id pattern before any URL. Queued activity rows carry no studio data, and the Worker revalidates every field
- **Server copy (M10):** memory only, keyed by a hash of the access token, so one token's rows can never answer another; the token's account is still compared on every call even when Google's tokeninfo answer is remembered
- **Mac app:** sandboxed, hardened runtime, microphone used only while talking, visible listening indicator, Touch ID / idle lock through LocalAuthentication (`.deviceOwnerAuthentication`, so the Mac password also works; locks after the chosen system idle time, 1 min to 1 h, or when the screen locks or sleeps, but not while a voice turn is running; gates the talk panel, hotkey and Settings); "Remove all phOS data from this Mac" revokes Google, deletes the Application Support folder, every Keychain item of the service and the preferences domain, checks they are gone, then quits; "Report a problem" saves a text file with error codes and correlation ids only
- **Data reach (M12):** `queryRows` and `getSheetMap` return any column of a picked tab, so AI apps connected over MCP can now read every column the owner keeps in picked spreadsheets, not only mapped fields (owner decision 2026-12-16: general questions answered from any sheet); Full Jarvis sends a handed-off question and its recent turns to Gemini
- **Privacy:** no audio stored; conversations never saved; logs (and Sentry, when added in Q99) scrub tokens, names, phones and amounts
- **Activity log limits:** the owner can edit their own activity sheet, so it is a transparency log, not tamper-proof (accepted)
- **Legal:** privacy policy and terms before first paying studio; DPDP Act 2023 processor terms; Gemini paid-tier terms (no training on inputs) confirmed in S1

## 7. Performance Budgets

| Measure | Budget (p95) |
|---|---|
| `/v1/tools/:name` with sheet read | under 1.5 s |
| Full Jarvis with local copy: Enter or end of speech to answer card, on any network or offline | under 2 s |
| Hybrid: end of speech to first spoken word | under 3 s |
| Gemini Live: end of speech to first audio | under 1.5 s |
| Menu bar menu open | under 100 ms |
| Mac app idle CPU / memory (without local model) | under 1% / under 150 MB |
| Full sync of 5 spreadsheets, 5,000 rows | under 10 s |
| Worker response payload | under 100 KB |

Rules: read each spreadsheet with one batched call (other tabs in a second one); named tools read only their mapped tabs, the general tools and `/v1/ask` every picked tab; Full Jarvis answers from the local copy (M10); Gemini modes and AI apps use the 60 s server copy, so a question's second and later tool calls skip the Google reads (the Worker's `tool timing` log line shows `copy: memory`)

## 8. Decisions Log

| Date | Decision | Reason |
|---|---|---|
| 2026-12-15 | Google Sheets and Docs replace Excel uploads; Sheets stays master | Studio already works in Google |
| 2026-12-15 | No self-managed database | User decision; nothing to maintain |
| 2026-12-15 | One stateless Tools service on Cloudflare Workers runs all calculations | One implementation for Mac, Claude, ChatGPT |
| 2026-12-15 | Three switchable voice modes behind one interface; transcript always shown | User wants cost and latency choice |
| 2026-12-15 | Remote MCP for Claude and ChatGPT, read-only first | Owners keep their preferred AI app |
| 2026-12-15 | Full MVP in one release | User decision (VALIDATION.md) |
| 2026-12-15 | Mac first, Windows next platform | User decision; Windows reuses the Tools service |
| 2026-12-15 | English only for MVP | User decision |
| 2026-12-15 | Code phases first; D1 pilot mapping and S1 spikes run last, before Q1 | User decision; findings reconciled into the built code |
| 2026-12-17 | D1 dropped | Every studio keeps its own sheet format and none will share sheets; recognition at setup handles each studio |
| 2026-12-15 | No Sentry until Q99; Worker errors go to redacted structured logs | User decision; fewer accounts during the build |
| 2026-12-15 | TypeScript pinned to 6.0 | typescript-eslint 8 supports below 6.1 only |
| 2026-12-15 | Workers KV used only for encrypted MCP OAuth grants | Required by OAuth; holds no studio data |
| 2026-12-15 | Reminders and briefing run on the Mac | No server storage; accepted that they need the Mac on |
| 2026-12-15 | trigger.dev not used | No server-side schedules exist; revisit with WhatsApp |
| 2026-12-16 | Message drafts are templates filled by studio-core, not AI-written | Amounts in a message a client receives must come from the rules |
| 2026-12-16 | The model is shown money as ₹ text, the app gets paise | The model never divides or adds to present a figure |
| 2026-12-16 | Mac app built with Swift Package Manager and Command Line Tools, no Xcode; distributed as a notarized Developer ID DMG, not TestFlight or the App Store; bundle id `com.clicksy.mac`, macOS 14+ | User decision; no TestFlight, so Xcode is not required. Sandbox kept |
| 2026-12-16 | Full Jarvis uses Apple Foundation Models, not MLX or llama.cpp | MLX needs the Metal compiler (Xcode); llama.cpp adds a 2 GB download and a third-party binary. macOS manages the model, so "download with progress" became a readiness state |
| 2026-12-16 | Answers within 2 s even on slow internet: Full Jarvis answers from an encrypted local copy of the mapped sheets, with the same studio-core bundle run in JavaScriptCore on the Mac; Gemini modes get a short-lived in-memory server copy (M10) | User decision; Indian studio internet is often slow and every network trip costs 1-3 s |
| 2026-12-16 | Full Jarvis single pass: the tool-calling session stops at the first tool result that answers the question and the reply is built from the card (`AnswerSentence`); a second model turn only after "no match" or for several-tool questions | M10: the second model turn cost about a second on device, and a sentence from the card cannot misquote a figure. A guided-generation router (one schema of every tool) was tried first and scored 30 then 36 of 50 on `eval:jarvis`, below the bar of 40: the model follows the routing guide far better when choosing a tool call |
| 2026-12-16 | Read any sheet (M12): every picked tab and column is read as written; a sheet map derived from the data and a general typed `queryRows` tool answer questions the named tools do not cover; code does every count and total | Owner decision: questions about the owner's own columns ("status of photo editing", "expected delivery dates") fell back to the studio summary. The owner never renames columns or pastes data |
| 2026-12-16 | Full Jarvis hands questions no named tool fits to Gemini (`/v1/ask`) instead of giving the general tools to the on-device model | Owner decision; the small model cannot fill nested filters reliably, and a refusal ("I won't guess") left the owner without an answer |
| 2026-12-16 | Local copy is opt-in and lives only in the app container; the owner cannot choose another folder | It must stay encrypted with a Keychain key and be deleted by every wipe path |
| 2026-12-15 | Platform superadmin: not applicable; abuse handled by a Google account denylist in Worker config | No user store exists |
| 2026-12-15 | Tenant management: a studio is the owner's Google account; suspend = denylist; no rename/create screens | No tenant store exists |
| 2026-12-15 | First-user bootstrap and break-glass reset: not applicable | Google sign-in, no accounts to seed |
| 2026-12-15 | Password reset and passkeys: handled by Google | No phOS passwords |
| 2026-12-15 | Per-tenant roles: owner only in MVP; staff access through Drive sharing later | Google enforces file access |
| 2026-12-15 | Backups and restore: not applicable to phOS; studio data is in Google | No phOS-held data |
| 2026-12-15 | Pricing model OPEN (leaning one-time fee plus AI usage revenue) | To decide before billing phase |
| 2026-12-15 | Google Picker on macOS needs a web surface; approach proven in S1 | Picker is a web API |
| 2026-12-16 | Payment status "Partial" (also "partially paid", "part paid", "part payment") counts as received | Owner decision in S1: studios log part payments with the amount that arrived; the booking balance shows what is left |
| 2026-12-16 | Conversations are never saved; every opening of the talk panel starts fresh, and the Keep history setting is removed | Owner decision in S1: an old conversation on reopen is confusing; only the briefing is needed offline |
| 2026-12-16 | Gemini recognises each picked tab at setup (kind of record, columns, the owner's status words) from titles, headers and sample rows; the owner confirms; header-word matching is the fallback | User decision in S1: every studio's sheets differ, so fixed word lists dropped real rows and confused sheet kinds (bookings read as events, expenses as payments). Sample rows go to Gemini at setup only |
| 2026-12-16 | A booking row's own balance or advance column wins over the payments sheet | Owner decision in S1: studios that keep running totals on the booking row expect phOS to match their sheet |
| 2026-12-16 | Upcoming shoots include rows with no status; bookings carry start, end and venue; job trackers carry a shoot date | A row in the owner's register is a shoot unless it says otherwise; S1 sheets kept shoot details on the booking and job rows |
| 2026-12-16 | Picker moves from an in-app web view to the Worker's `/picker` page in the system sign-in browser | The Picker needs the owner's Google session, which an embedded web view cannot have |
| 2026-12-16 | MCP via the SDK's low-level `Server` and web-standard streamable HTTP transport, stateless; OAuth via `@cloudflare/workers-oauth-provider` with Google as the upstream; one provider per request origin so the resource URL always matches | No Durable Objects or sessions needed; the protocol and OAuth rules are kept by maintained libraries |
| 2026-12-16 | `OAUTH_KV` also holds one sign-out cutoff per account, keyed by a hash of `sub` (no studio data) | Google ID tokens stay valid an hour after revocation; the cutoff makes the next request fail |
| 2026-12-16 | Add, edit and cancel records before the pilot (T8, T9, M13): proposals only from the AI, written on on-screen Confirm, cancel instead of row removal, Mac app only (MCP read-only) | Owner decision: the owner should not switch to the sheet to log changes; a misheard "yes" or a removed row is the costly failure, so confirmation is a button and nothing is ever deleted |
