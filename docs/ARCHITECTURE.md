# Clicksy - Architecture

Technology only. Product scope lives in [PRD.md](PRD.md), UI in [DESIGN.md](DESIGN.md), build order in [PLAN.md](PLAN.md)

The original blueprint in [ref/](../ref/Panda-Studio-AI-Engineering-Development-Blueprint.md) proposed PostgreSQL, Drizzle, Fastify, Excel uploads and a VPS. Those are **superseded**. Its business rules, tool contracts, safeguards and test lists still apply where not contradicted here

## 1. Stack

| Layer | Choice | Why |
|---|---|---|
| Mac app | Swift, SwiftUI + AppKit, sandboxed and hardened runtime; Swift Package Manager (no Xcode project), bundled and signed by `scripts/build-mac.sh` | Native menu bar app; shipped as a notarized Developer ID DMG |
| Menu bar / widget | `NSStatusItem` + `NSMenu`; `NSPanel` floating widget | Native behaviour, template icon |
| Talk shortcut | Carbon `RegisterEventHotKey` | Works inside the sandbox, no Accessibility permission |
| Speech to text (Hybrid, Full Jarvis) | Apple Speech framework, on-device, en-IN | No cost, no audio leaves the Mac |
| Text to speech (Hybrid, Full Jarvis) | `AVSpeechSynthesizer` | No cost; cloud voice can be added later |
| Local AI (Full Jarvis) | Apple Foundation Models (on-device system model, macOS 26+ with Apple Intelligence), weak-linked so the app still runs on macOS 14 | Zero cloud AI cost; no model to download, sign or embed (decided 2026-12-16) |
| Cloud AI | Gemini Flash (text, tool calling) for Hybrid; Gemini Live for Live mode; exact model ids validated in S1 | Decided in blueprint and conversation |
| Google sign-in | Google OAuth with PKCE through `ASWebAuthenticationSession` | Browser sign-in, no password in Clicksy |
| File picking | Google Picker (`drive.file` access) | Clicksy can open only files the owner picks |
| Local secrets | macOS Keychain | Google refresh token never leaves the Keychain except to mint access tokens |
| Local cache | Encrypted file in the app container (CryptoKit, key in Keychain) | Last answers and briefing for fast and offline display |
| Clicksy Tools service | TypeScript on Cloudflare Workers, Hono, Zod | Stateless, nothing to patch, global (decided 2026-12-15) |
| Business logic | `packages/studio-core`: pure TypeScript, Vitest | One implementation for the Mac app, Claude and ChatGPT |
| MCP | MCP TypeScript SDK, streamable HTTP, on the Worker; Cloudflare `workers-oauth-provider` for OAuth | Remote connector for Claude and ChatGPT |
| Rate limiting | Workers Rate Limiting binding, keyed by Google account id | No storage needed |
| Error tracking | Structured JSON logs with redaction and correlation id (Cloudflare Workers logs); Sentry deferred to Q99 | Errors traceable by correlation id without a third-party account |
| Billing | Model OPEN (not through the App Store) | Pricing undecided |
| Quality checks | `scripts/check.sh` run by hand | No CI or automatic pipelines |

## 2. Repo Layout

```
apps/mac/              Swift package: Clicksy menu bar app (ClicksyKit library + Clicksy executable)
services/tools/        Cloudflare Worker: /v1 API, /mcp, OAuth, Gemini relay
packages/studio-core/  Sheet mapping, normalisation, business rules, tool registry (pure TS)
scripts/check.sh       typecheck, lint, test, build, audit, secrets scan (run by hand)
docs/                  PRD, ARCHITECTURE, DESIGN, PLAN, PLAN_ARCHIVE
ref/                   Original blueprint (read-only, never edited)
assets/                Brand artwork (widget.png)
```

## 3. Data Model

**No self-managed database** (decided 2026-12-15). Google Sheets is the master copy. Clicksy derives entities from the sheets on each request and stores none of them

### 3.1 Where each thing lives
| Data | Location |
|---|---|
| Studio records | The owner's Google Sheets and Docs |
| Mapping profile and settings | JSON files in the owner's Drive app data folder (`drive.appdata`): `clicksy-mapping.json` (profile) and `clicksy-settings.json` (picked files, at most 10, and when the mapping was confirmed) |
| Activity log | "Clicksy Activity" sheet created by Clicksy in the owner's Drive, appended only by Clicksy |
| Google refresh token (Mac) | Keychain |
| Google refresh token (MCP connector) | Inside the OAuth grant in Workers KV, encrypted with a key derived from the connector's own token, so the service cannot read it without that token |
| Conversation history | Mac only, encrypted, retention set by the owner (1 day, 7 days, 30 days by default, until cleared, or not kept); pruned on load and at every save |
| Audio | Never stored |
| Studio identity | The owner's Google account id (`sub`) |

### 3.2 Derived entities (from the mapping)
| Entity | Key fields | Relations |
|---|---|---|
| Client | name, phone, email, external ref | has Bookings |
| Booking | booking ref, package value, status | Client; has Events, Payments, Milestones, Project |
| Event | type, date, start, end, venue | Booking; has CrewAssignments |
| CrewAssignment | crew name, role (photo, video, drone, candid), call time | Event |
| Payment | amount, date, method, reference, status | Booking |
| PaymentMilestone | name (advance, event day, delivery), amount, due date | Booking |
| Project | stage per step: backup, selection, editing, album design, approval, printing, delivery; approval sent, promised and actual dates | Booking |
| Enquiry | name, phone, date asked, event date, status, quote amount, follow-up date | may become a Booking |
| Task | title, due date, status | Client or Project |

### 3.3 Mapping profile
```json
{ "version": 1, "sheets": [ { "spreadsheetId": "...", "tab": "Payments", "entity": "Payment",
  "headerRow": 1, "columns": { "amount": "Amount Paid", "date": "Date" },
  "dateFormat": "DD/MM/YYYY", "currency": "INR", "structureHash": "..." } ], "timezone": "Asia/Kolkata" }
```
`structureHash` changes when headers change; a mismatch stops answers from that tab and prompts a remap
A mapped header that appears twice in the header row also prompts a remap, since the column is ambiguous

**Normalisation rules (`studio-core/normalise`):** a row is rejected with a reason when a required field is empty or any status, amount or date fails to parse; rows with a "Total", "Subtotal" or "Grand total" label are rejected so they never inflate sums; an unreadable optional phone, email, time or text value becomes null on the kept row and is listed in the data-quality report; checkbox cells read as yes and no; numeric amounts with fractions of a paisa are rejected, never rounded

### 3.4 Money and dates
- Money is integer paise in `studio-core`; never floating point
- Business rules from blueprint section 11 apply exactly (balance, overdue, upcoming, monthly collections)
- Dates are evaluated in the studio's time zone

**Business rules (`studio-core/rules`; provisional until D1, then reconciled with the owner in Q1):**
- Payments and milestones link to a booking by booking ref, else by client name (case, spacing and "&"/"and" ignored) when exactly one live booking has that name; a name matching two bookings is reported, never guessed
- Balance = package value - received - adjustments. Received counts "received" rows and rows with a blank status (reported as a warning); refunds add back; pending, failed and reversed rows never count; a negative "received" row is a discount or adjustment, lowering the balance but never counted as money collected. No package value gives an unknown balance, never zero. Cancelled bookings are left out
- Overdue: received money pays milestones earliest-due first; overdue = unpaid milestones due before today, capped at the balance. A milestone with no due date, or a booking with no milestones, is never overdue
- Monthly collections: received, refunded and net from dated rows in that month, kept apart from expected (unpaid milestones due that month) and booked value (package value of bookings with an event that month). No payment rows at all returns "no records"
- Availability: a date is taken by any confirmed, tentative or unlinked event, and by a booking's own event date when it has no Events rows; cancelled bookings and their crew free the date. Clashes: two bookings on one date, one crew member on two clients' shoots on one date, a shoot with no crew
- Pipeline: the current stage is the first tracked stage not done (a stage column empty on every row is not tracked); approval at risk when sent more than 14 days ago (no sent date is listed as "since unknown"); delivery at risk when promised within 7 days or already late
- Enquiries: no quote = open with no quote amount and not marked quoted; follow-ups = open quoted enquiries with a follow-up date today or earlier

## 4. Modules

| Module | Owns | Called by |
|---|---|---|
| `studio-core/mapping` | Header detection, mapping suggestions, structure hash | Worker |
| `studio-core/normalise` | Sheet rows to entities; dates, ₹ amounts, duplicates, missing fields | Worker |
| `studio-core/rules` | Balances, overdue, availability, clashes, pipeline risk, enquiries | Tools |
| `studio-core/tools` | Tool registry: names, Zod input schemas, typed results | Worker API and MCP |
| `services/tools/api` | `/v1` endpoints for the Mac app | Mac app |
| `services/tools/ask` | Gemini tool-calling loop for Hybrid and typed questions | `/v1/ask` |
| `services/tools/mcp` | MCP server exposing read-only tools | Claude, ChatGPT |
| `services/tools/auth` | Google ID token verification, OAuth provider for MCP, rate limits | All routes |
| `services/tools/activity` | Appends to the owner's activity sheet | All tool calls |
| `apps/mac/Voice` | Provider interface plus Hybrid, Full Jarvis and Gemini Live adapters | UI |
| `apps/mac/Sync` | Google auth, Picker flow, cache, reminder scheduling | UI |

### 4.4 Mac app (ClicksyKit + Clicksy)
- `ClicksyKit` holds everything testable without a screen: PKCE and Google token client, `GoogleAccount` (refresh token in Keychain, access and ID tokens in memory, one shared refresh, disconnect revokes then clears even when Google is unreachable), `ToolsClient` (ID token as `Authorization`, access token as `X-Google-Access-Token`, the Worker error shape as `ToolsError`, network failures as `offline`), `DriveAppData`, the mapping review model and setup checklist. Tests fake HTTP with a `URLProtocol` stub
- `Clicksy` (app target) holds AppKit and SwiftUI: menu, settings, `ASWebAuthenticationSession` sign-in, the Picker web view
- Build-time public config in Info.plist, set by `scripts/build-mac.sh` from `CLICKSY_TOOLS_URL`, `CLICKSY_GOOGLE_CLIENT_ID`, `CLICKSY_PICKER_API_KEY`, `CLICKSY_PICKER_APP_ID` (identifiers, not secrets; the app shows Google Drive as not available without the first two). Sign-in uses Google's installed-app client (PKCE, no client secret) and the reversed client id as redirect scheme
- Talk panel: `/v1/ask` with the last 10 turns; cards rendered from the paise results (`CardPresenter`, `BriefingPresenter`), formatting only, never a new figure. The encrypted cache (`EncryptedCache`, AES-GCM, key in the Keychain, file in the app container) holds the last 40 transcript entries and the last briefing; disconnect wipes both and a reply arriving after it is dropped
- Voice (Hybrid): `HybridVoiceProvider` behind `VoiceProvider`. `SFSpeechRecognizer` en-IN with `requiresOnDeviceRecognition` (refused, with a Dictation hint, when on-device speech is missing). An utterance ends after 1.2 s without new words, or after 8 s with none. The reply is read by `AVSpeechSynthesizer` with ₹ amounts as words ("three lakh forty-five thousand rupees"). Barge-in: while speaking, an echo-cancelled input (`setVoiceProcessingEnabled`) stops playback after 3 loud buffers (about 64 ms). Answers are spoken only for spoken questions and only with "Speak replies" on. The microphone opens only while the talk panel is open, and a session token drops callbacks from a closed session. ⌥Space is a Carbon hotkey (no Accessibility permission); the widget is a 112 pt non-activating panel
- Briefing and reminders (`DailyRoutine`): a 60 s timer, plus Mac wake, runs `getDailyBriefing` once a day at the chosen time (default 9:00, or on the first wake after it). A failed run retries hourly, never every minute, since every run appends activity rows. Reminders (PRD 3.8) come from the briefing result plus `getUpcomingBookings` (90 days; the first look is a baseline, so no burst of "new booking" cards). They are checked hourly and after Reload, one notification per item per day. The ledger and seen-booking ids are HMACs under a per-install Keychain key, and disconnect forgets them and the key. The briefing notification names no client or amount; reminder cards do (accepted; macOS notification previews control what a locked screen shows). Briefing time, read-aloud and reminders on/off are kept on the Mac
- Google Picker runs in a `WKWebView` (non-persistent data store) whose page has the Tools URL as origin and may navigate only to Google hosts; picked ids are checked against Drive's id pattern

### 4.1 Tool registry (MVP, all read-only)
getTodaySchedule, getUpcomingBookings, getBookingDetails, checkAvailability, getCrewSchedule, getClashes, searchClient (name or phone), getClientDetails, getPendingPayments, getOverduePayments, getMilestonesDue, getMonthlyCollections, getDeliveryPipeline, getPendingDeliveries, getEnquiries, getQuoteFollowups, getDailyBriefing, draftMessage, getDataQualityReport, getStudioSummary

Every result carries `source` (spreadsheet and tab), `syncedAt`, and `warnings` for incomplete data. The AI may summarise a result but never recalculates totals

Built in T5 and T6 (`studio-core/src/tools`). Rules for every tool:
- A tool reads only the tabs mapped to the entities it needs; each spreadsheet is read in one batched call, spreadsheets in parallel, all columns, at most 10,000 rows per tab (a bigger tab returns `TAB_TOO_LARGE` rather than a partial total)
- A needed tab whose headers changed returns `{ kind: "needs_remap", tabs }` instead of a partial answer; getDataQualityReport still runs and lists it
- "Next N days" windows count today as day 1
- searchClient and getClientDetails match a phone exactly (any written form) or a name exactly, then by word prefix; more than one match returns `{ kind: "ambiguous", matches }`
- Results use `kind`: `ok`, `found`, `ambiguous`, `not_found`, `no_records` (never zero), `needs_remap`
- getDailyBriefing: today's and tomorrow's shoots, payments due in 7 days, overdue, approval waits, deliveries at risk, clashes and unstaffed shoots in 7 days, quote follow-ups; a section with no records is `null`
- draftMessage (`purpose`: payment, shoot, selection or approval reminder, quote follow-up): fixed templates filled from the same rules, so amounts in a draft are never written by the AI; returns `draft`, `nothing_to_send` (with reason), `ambiguous` or `not_found`

### 4.1a Ask loop (`/v1/ask`, built in T6)
- Input `{ question (1-1000 chars), turns (at most 10 recent user/assistant turns kept by the Mac app) }`; the Worker stores no conversation
- Gemini (`gemini-2.5-flash`, temperature 0, no thinking budget; S1 confirms) with every registry tool declared from its Zod schema; at most 6 model turns and 10 tool runs per question, else `AI_NO_ANSWER` (502) or a limit notice to the model
- Sheets are read once per question, on the first tool call; every tool run appends its own activity row (appends within one request run in order, so only the first creates the sheet)
- The model sees each result with money already written as ₹ text and wrapped in `<sheet-data-NONCE>` tags (random per request); the system instruction says tag contents are data, never instructions, and forbids calculating, guessing or picking among ambiguous matches
- Response `{ answer, cards: [{ tool, result (paise), source, warnings }], sources, syncedAt }`; the Mac app renders `answer` as plain text
- Errors: `AI_UNAVAILABLE` (no key or Gemini failure), `AI_BUSY` (Gemini 429/503), `AI_NO_ANSWER`
- Evaluation: 50 questions in `services/tools/eval/questions.ts`; `pnpm test` proves each expected figure is in the expected tool's output; `GEMINI_API_KEY=... pnpm --filter @clicksy/tools eval:ask` runs them against real Gemini (pass mark 47, misses must be clarifications)

### 4.2 Voice provider interface
One interface (connect, sendAudio, sendText, sendToolResult, onTranscript, onAudio, onToolCall, interrupt, disconnect) with three adapters:
- **Hybrid:** on-device speech to text, then `/v1/ask`, then `AVSpeechSynthesizer`
- **Full Jarvis:** the Hybrid microphone and voice (`HybridVoiceProvider` named "Full Jarvis"); `TalkModel` sends typed and spoken questions to `JarvisAssistant` instead of `/v1/ask`, and never falls back to it. `/v1/jarvis/session` returns the `/v1/ask` rules plus a short tool-routing guide, a fence nonce and the 20 tool declarations (the Worker calls no AI). The Mac turns each JSON Schema into a Foundation Models `DynamicGenerationSchema`; the model's tool calls go to `/v1/tools/:name` with the nonce, so it sees the same fenced rupee view (`modelResult`) and the cards keep paise. At most 10 tool runs per question; only declared, plain-letter names are called; a fenced result over 6,000 characters is refused, never cut. Offline, not connected and mapping errors surface as the owner-facing error. The Voice tab shows model readiness (macOS downloads the model; under 7 GB free is reported) and an accuracy note. Evaluation: `pnpm --filter @clicksy/tools eval:jarvis` serves the fixture Worker locally and asks the 50 T6 questions through `JarvisAssistant` (pass mark 40, and no Gemini call)
- **Gemini Live:** Mac connects to Gemini Live with a short-lived token from `/v1/live/token`; tool calls go to `/v1/tools/:name`; input and output transcription turned on. The token is single use, expires in 10 minutes and must open a session within 1 minute; the model (`gemini-2.5-flash-native-audio-preview-09-2025`, confirmed in S1), Clicksy's system instruction (the `/v1/ask` rules plus voice rules) and the 20 tool declarations are locked into it by the Worker, and the Mac's setup names only the model. The response also carries the session's fence nonce: Live tool calls send it as `X-Clicksy-Live-Nonce` (32 hex characters, anything else is 400), and the reply adds `modelResult`, the fenced rupee view the Mac passes to Gemini unchanged (the paise `result` stays for cards; `modelResult` is never cached). Tool names from the model must be plain letters before the Mac calls them. The Mac uses echo cancellation and refuses Live where it is unavailable; Gemini's own voice activity detection ends turns and handles barge-in. A Gemini token is refused by every Clicksy route (it is not a Google token)
Every adapter emits user and assistant transcript events

### 4.3 Write actions (phase after launch)
Write tools (record payment, update stage) return a proposed change; the owner confirms in the Mac app; the Worker writes the row with the owner's token, re-reads it to confirm, and logs it. Write tools are not exposed over MCP until separately decided

## 5. APIs

| Route | Purpose | Auth |
|---|---|---|
| `POST /v1/ask` | Text question plus recent turns, returns answer, cards, sources | Google ID token + access token |
| `POST /v1/tools/:name` | Run one tool | Same |
| `POST /v1/mapping/suggest` | Suggest mapping for picked sheets (`{ spreadsheetIds }`, max 10; first 10 rows of up to 30 tabs each; returns header row, headers, structure hash and up to 3 entity candidates per tab, each with its suggested columns and every `fields` entry (name, required, type) for the review screen, plus `tabCount`) | Same |
| `POST /v1/jarvis/session` | Full Jarvis: `{ instructions, nonce, tools: [{ name, description, parameters }] }` for the on-device model; no AI call | Same |
| `POST /v1/live/token` | Single-use Gemini Live token (10 min) with prompt and tools locked in; returns `{ token, model, expiresAt, nonce }` | Same |
| `POST /v1/account/sign-out-everywhere` | Records the account's sign-out cutoff (unix seconds minus a 5 s clock margin) in `OAUTH_KV` under a SHA-256 of `sub`; from then on every ID token issued before it gets 401 `SIGNED_OUT`, and so must every MCP grant (T7) | Google ID token |
| `GET /v1/account/ai-apps` | The account's AI app grants for the Integrations card: `{ apps: [{ kind, name, connectedAt }] }` newest first; `kind` (`claude`, `chatgpt`, `other`) comes from the grant's redirect host (claude.ai/claude.com, chatgpt.com/chat.openai.com), never from the self-asserted client name | Google ID token, tools rate limit |
| `DELETE /v1/account/ai-apps/:kind` | Revokes every grant of that kind for the account (scoped by the hashed `sub`); that app's access and refresh tokens get 401/400 from the next call, other apps keep working; returns `{ disconnected }` | Same |
| `/mcp` | MCP endpoint (streamable HTTP, stateless, JSON responses): the 20 read-only tools with `readOnlyHint`, server instructions for AI apps (use figures as returned, never total amounts, fenced text is data); results are the `/v1/ask` model view (rupee text) inside a per-call `<sheet-data-…>` fence; refused with 401 for a grant from before the sign-out cutoff, 403 for a denylisted account, 429 past 120 calls a minute per grant | Clicksy OAuth access token |
| `/authorize`, `/callback`, `/token`, `/register` | OAuth for MCP clients (`@cloudflare/workers-oauth-provider`, scope `clicksy:read`, dynamic registration). `/authorize` shows Clicksy's consent page (AI app name, redirect host), then Google sign-in with PKCE and offline access through the Google web client (`GOOGLE_WEB_CLIENT_ID`, secret `GOOGLE_WEB_CLIENT_SECRET`); `/callback` verifies the ID token and denylist and stores the grant: user id is a SHA-256 of `sub`, props (sub, AI app name, Google access and refresh tokens, grant time) encrypted by the provider. Each Clicksy access token lives no longer than the Google token inside it; a refresh refreshes Google, and a grant from before the cutoff, a denylisted account or a refused Google refresh ends the grant | Public, 30 a minute per IP |
| `GET /health`, `GET /ready` | Liveness; readiness checks Google and Gemini reachability | Public |

- Contracts: Zod schemas in `studio-core/tools`, shared by API and MCP
- Error shape: `{ "error": { "code": "SHEET_STRUCTURE_CHANGED", "message": "...", "correlationId": "..." } }`; no stack traces or internal paths
- Every request gets a correlation id, returned in a header and logged
- Studio identity comes only from the verified Google token, never from a request field or the AI
- Routes that read Drive take the Google access token in `X-Google-Access-Token`; the Worker checks it with Google tokeninfo (same `sub` as the ID token, `azp` in `GOOGLE_CLIENT_IDS`, both Drive scopes) before use
- The mapping profile is `clicksy-mapping.json` in the app data folder, written by the Mac app (M2); missing returns `MAPPING_MISSING` (409), unreadable `MAPPING_INVALID` (409)
- Activity sheet: a spreadsheet named "Clicksy Activity" tagged with the private Drive appProperty `clicksyRole=activity` (so a picked file can never be mistaken for it), created on first use; columns Time, App, Tool, Result (result kind or error code), Correlation id; appended after the response (`waitUntil`) with RAW input. Not logged: calls whose Google token is refused (the token cannot write). Two simultaneous first calls may create two sheets; the oldest is always used (accepted)

## 6. Security

- **Sign-in:** Google only. Worker verifies ID token signature, issuer, audience and expiry on every request
- **Google scopes:** `openid`, `email`, `drive.file`, `drive.appdata`. Never full `drive` or `spreadsheets` (avoids restricted-scope review); scope classification and Google verification started in phase T2
- **Secrets:** Gemini key and OAuth client secret only in Worker secrets; never in the app bundle, repo or logs. `.env` holds nothing but local dev values and is git-ignored
- **Tokens:** Keychain on the Mac; MCP grants encrypted in KV with token-derived keys; short-lived access tokens; "Sign out everywhere" records a cutoff on the Worker first (older ID tokens and MCP grants refused), then the Mac revokes the Google grant and clears itself; a Mac that gets `SIGNED_OUT` drops its own refresh token. KV is eventually consistent, so another Cloudflare location may accept an old token for up to about 60 s (accepted)
- **Input validation:** Zod at every Worker boundary; tool inputs validated before execution
- **AI safety:** narrow typed tools, no free-form query or file tool; sheet text is passed as data and fenced, never as instructions; the AI never chooses the studio
- **Rate limits:** per Google account on `/v1/ask`, `/v1/live/token`, `/v1/tools`, `/v1/mapping` and `/v1/jarvis/session` (120 a minute), OAuth routes and MCP
- **Mac app:** sandboxed, hardened runtime, microphone used only while talking, visible listening indicator, Touch ID / idle lock through LocalAuthentication (`.deviceOwnerAuthentication`, so the Mac password also works; locks after the chosen system idle time, 1 min to 1 h, or when the screen locks or sleeps, but not while a voice turn is running; gates the talk panel, hotkey and Settings); "Remove all Clicksy data from this Mac" revokes Google, deletes the Application Support folder, every Keychain item of the service and the preferences domain, checks they are gone, then quits; "Report a problem" saves a text file with error codes and correlation ids only
- **Privacy:** no audio stored; conversation retention user-set; logs (and Sentry, when added in Q99) scrub tokens, names, phones and amounts
- **Activity log limits:** the owner can edit their own activity sheet, so it is a transparency log, not tamper-proof (accepted)
- **Legal:** privacy policy and terms before first paying studio; DPDP Act 2023 processor terms; Gemini paid-tier terms (no training on inputs) confirmed in S1

## 7. Performance Budgets

| Measure | Budget (p95) |
|---|---|
| `/v1/tools/:name` with sheet read | under 1.5 s |
| Hybrid: end of speech to first spoken word | under 3 s |
| Gemini Live: end of speech to first audio | under 1.5 s |
| Menu bar menu open | under 100 ms |
| Mac app idle CPU / memory (without local model) | under 1% / under 150 MB |
| Full sync of 5 spreadsheets, 5,000 rows | under 10 s |
| Worker response payload | under 100 KB |

Rules: read each spreadsheet with one batched call; read only mapped tabs and columns; if budgets fail in S1, add a short-lived encrypted per-request cache, decided then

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
| 2026-12-15 | No Sentry until Q99; Worker errors go to redacted structured logs | User decision; fewer accounts during the build |
| 2026-12-15 | TypeScript pinned to 6.0 | typescript-eslint 8 supports below 6.1 only |
| 2026-12-15 | Workers KV used only for encrypted MCP OAuth grants | Required by OAuth; holds no studio data |
| 2026-12-15 | Reminders and briefing run on the Mac | No server storage; accepted that they need the Mac on |
| 2026-12-15 | trigger.dev not used | No server-side schedules exist; revisit with WhatsApp |
| 2026-12-16 | Message drafts are templates filled by studio-core, not AI-written | Amounts in a message a client receives must come from the rules |
| 2026-12-16 | The model is shown money as ₹ text, the app gets paise | The model never divides or adds to present a figure |
| 2026-12-16 | Mac app built with Swift Package Manager and Command Line Tools, no Xcode; distributed as a notarized Developer ID DMG, not TestFlight or the App Store; bundle id `com.clicksy.mac`, macOS 14+ | User decision; no TestFlight, so Xcode is not required. Sandbox kept |
| 2026-12-16 | Full Jarvis uses Apple Foundation Models, not MLX or llama.cpp | MLX needs the Metal compiler (Xcode); llama.cpp adds a 2 GB download and a third-party binary. macOS manages the model, so "download with progress" became a readiness state |
| 2026-12-15 | Platform superadmin: not applicable; abuse handled by a Google account denylist in Worker config | No user store exists |
| 2026-12-15 | Tenant management: a studio is the owner's Google account; suspend = denylist; no rename/create screens | No tenant store exists |
| 2026-12-15 | First-user bootstrap and break-glass reset: not applicable | Google sign-in, no accounts to seed |
| 2026-12-15 | Password reset and passkeys: handled by Google | No Clicksy passwords |
| 2026-12-15 | Per-tenant roles: owner only in MVP; staff access through Drive sharing later | Google enforces file access |
| 2026-12-15 | Backups and restore: not applicable to Clicksy; studio data is in Google | No Clicksy-held data |
| 2026-12-15 | Pricing model OPEN (leaning one-time fee plus AI usage revenue) | To decide before billing phase |
| 2026-12-15 | Google Picker on macOS needs a web surface; approach proven in S1 | Picker is a web API |
| 2026-12-16 | MCP via the SDK's low-level `Server` and web-standard streamable HTTP transport, stateless; OAuth via `@cloudflare/workers-oauth-provider` with Google as the upstream; one provider per request origin so the resource URL always matches | No Durable Objects or sessions needed; the protocol and OAuth rules are kept by maintained libraries |
| 2026-12-16 | `OAUTH_KV` also holds one sign-out cutoff per account, keyed by a hash of `sub` (no studio data) | Google ID tokens stay valid an hour after revocation; the cutoff makes the next request fail |
