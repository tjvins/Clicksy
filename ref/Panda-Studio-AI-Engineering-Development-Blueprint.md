# Panda Studio AI
## Engineering Development Blueprint

**Version:** 1.0  
**Date:** 15 December 2026  
**Product:** Panda Studio AI  
**Initial platform:** macOS  
**Primary users:** Photography studio owner and administrator  
**Deployment:** Native Mac application + cloud-hosted backend  
**Initial integration:** Multiple Excel workbooks  
**Voice activation:** Local wake word — “Hey Panda”  
**Conversational AI:** Gemini Live, behind a replaceable provider adapter

---

# 1. Executive Summary

Panda Studio AI is a voice-first desktop assistant for photography studios. It runs as a persistent floating Panda widget in the bottom-right corner of macOS.

The studio owner or administrator can say “Hey Panda” and ask questions about:

- Upcoming photography assignments and daily schedules.
- Clients, bookings and package details.
- Pending and overdue payments.
- Project progress, album approvals and deliveries.
- Daily activities, reminders and follow-ups.
- Recorded collections and business performance.

Panda retrieves verified information from the studio’s existing Excel workbooks. A data-ingestion service imports and normalizes the workbooks into PostgreSQL. Business calculations run in deterministic backend services. The AI interprets questions, selects authorized business tools and communicates the returned results through voice and text.

The first release serves one photography studio. The architecture must support multiple studios in the future without a major redesign.

## Product principles

1. Voice-first, not dashboard-first.
2. Always accessible from the Mac desktop.
3. Wake-word detection runs locally.
4. Business calculations are deterministic and auditable.
5. Existing Excel workflows remain supported initially.
6. The AI must not invent missing business information.
7. Privacy, authorization and studio-level data isolation are fundamental.
8. Voice and LLM providers must be replaceable.
9. MVP is read-only; write actions require a later release and explicit confirmation.

---

# 2. Product Scope and Decisions

| Area | Decision |
|---|---|
| Product name | Panda Studio AI |
| Desktop | Native macOS |
| UI framework | SwiftUI + AppKit |
| Widget | Persistent floating Panda |
| Wake phrase | Hey Panda |
| Wake detection | Picovoice Porcupine, subject to licensing and device validation |
| Conversational AI | Gemini Live |
| Provider architecture | Replaceable voice-provider adapter |
| Backend | Node.js + TypeScript |
| API framework | Fastify |
| Database | PostgreSQL |
| ORM | Drizzle |
| Excel processing | ExcelJS |
| Infrastructure | VPS with Docker |
| Initial data sources | Multiple Excel workbooks |
| Interaction | Voice + text |
| Initial permissions | Read-only |
| Initial deployment | One studio |
| Future product | Multi-studio SaaS |

## MVP exclusions

- Windows, Android and iOS applications.
- WhatsApp and Gmail integrations.
- Automatic payment collection.
- Invoice generation.
- Automatic modification of Excel workbooks.
- Photo editing or image recognition.
- Autonomous agents with unrestricted computer or shell access.
- Unconfirmed financial or external communication actions.

---

# 3. Users and Primary Workflows

## 3.1 Studio owner

Needs to understand the business without repeatedly opening spreadsheets:

- What shoots are scheduled today or tomorrow?
- Which clients have outstanding balances?
- Which projects are delayed?
- Which albums are awaiting approval?
- How much money was actually collected this month?
- What needs attention today?

## 3.2 Studio administrator

Needs to manage day-to-day operations:

- Find client and booking details.
- Check payment status.
- Track editing and album progress.
- Identify client follow-ups.
- Find missing booking information.
- Review daily tasks.

## 3.3 Photographer or editor — future

Needs access to assigned shoots, project deadlines and editing tasks. Access must be restricted by role and studio permissions.

---

# 4. System Architecture

The system contains five principal layers:

1. macOS desktop application.
2. Local wake-word and audio processing.
3. Conversational AI and orchestration.
4. Business intelligence backend.
5. Excel ingestion and structured data storage.

```mermaid
flowchart TB
    U[Studio Owner / Administrator]

    subgraph MAC[macOS Desktop Application]
        W[Panda Floating Widget]
        WK[Local Wake Word Engine]
        AU[Audio Capture]
        VC[Voice Conversation Controller]
        UI[Text and Response Cards]
        NOT[Desktop Notifications]

        W --> WK
        WK --> AU
        AU --> VC
        VC --> UI
        VC --> W
    end

    subgraph AI[AI Voice Layer]
        GL[Gemini Live Adapter]
        OR[Conversation Orchestrator]
        CTX[Conversation Context]
    end

    subgraph BACKEND[Business Backend]
        API[Fastify API]
        AUTH[Authentication and Permissions]
        TOOL[Business Tool Registry]
        BI[Business Intelligence Services]
        REM[Reminder Scheduler]
    end

    subgraph DATA[Data Layer]
        PG[(PostgreSQL)]
        IMP[Excel Import Service]
        VAL[Validation and Mapping]
        XLS[Selected Excel Workbooks]
    end

    U --> W
    VC <--> GL
    GL <--> OR
    OR <--> CTX
    OR <--> API
    API --> AUTH
    API --> TOOL
    TOOL --> BI
    BI --> PG
    REM --> PG
    XLS --> IMP
    IMP --> VAL
    VAL --> PG
    NOT <-- REM
```

## Responsibility boundaries

- **Desktop:** UI, microphone, wake-word detection, audio playback and notifications.
- **Voice provider:** Streaming conversation, transcription, audio generation and tool-call requests.
- **Orchestrator:** Conversation context, tool selection and response coordination.
- **Backend:** Authentication, authorization, business rules and data retrieval.
- **PostgreSQL:** Normalized operational records and import metadata.
- **Excel importer:** Workbook parsing, validation, mapping and synchronization.

The LLM must never have unrestricted database access.

---

# 5. macOS Desktop Application

## 5.1 Behaviour

The application should behave as a native macOS desktop companion.

- Launch at login only with user permission.
- Display a small floating Panda near the bottom-right corner.
- Remain available while the Mac is awake and the application is running.
- Support local wake-word activation.
- Open a compact conversation panel when activated.
- Show user transcription and assistant responses.
- Display relevant business information cards.
- Allow the user to interrupt speech.
- Provide manual microphone activation.
- Allow wake-word listening to be disabled.
- Minimize without terminating the application.

Do not implement the desktop application as a browser window disguised as a native widget.

## 5.2 Recommended technologies

| Component | Technology |
|---|---|
| UI | SwiftUI |
| Window management | AppKit |
| Audio input | AVAudioEngine |
| Audio output | AVAudioEngine / AVAudioPlayer |
| Wake-word integration | Porcupine SDK |
| Networking | URLSession and WebSocket |
| Credentials | macOS Keychain |
| Preferences | UserDefaults |
| File access | Security-scoped bookmarks |
| File monitoring | FSEvents |
| Notifications | UserNotifications |
| Login startup | ServiceManagement |

## 5.3 Widget states

1. **Idle:** Small Panda visible; local wake-word detection active if enabled.
2. **Wake detected:** Visual activation; conversational connection begins.
3. **Listening:** Microphone activity and live transcription are visible.
4. **Thinking:** Subtle processing indicator while tools execute.
5. **Responding:** Spoken answer, text and relevant information cards.
6. **Error:** Clear connection, permission or data error with retry options.

## 5.4 UI structure

```text
Panda Desktop Application
├── Floating Panda
├── Conversation Panel
│   ├── Current Conversation
│   ├── Live Transcription
│   ├── Assistant Response
│   ├── Business Information Cards
│   └── Conversation Controls
├── Daily Briefing
├── Notifications
├── Data Sources
│   ├── Excel Workbooks
│   ├── Import Status
│   └── Data Validation
└── Settings
    ├── Wake Word
    ├── Microphone
    ├── Voice
    ├── AI Provider
    ├── Privacy
    └── Studio Configuration
```

---

# 6. Wake-Word Engine

## 6.1 Initial approach

Use Picovoice Porcupine for local wake-word detection, with “Hey Panda” as the initial phrase.

The wake-word engine continuously analyses audio locally. Only after detecting the phrase should the application activate the conversational voice session.

This avoids keeping a cloud voice session open throughout the working day.

## 6.2 Audio lifecycle

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> WakeDetection: App active
    WakeDetection --> Connecting: Hey Panda detected
    Connecting --> Listening: Session connected
    Listening --> Processing: User finishes speaking
    Processing --> Responding: Answer received
    Responding --> Listening: Follow-up question
    Responding --> WakeDetection: Conversation ends
    Listening --> WakeDetection: User ends conversation
    Connecting --> Error: Connection failure
    Error --> WakeDetection: Retry
```

## 6.3 Privacy requirements

- Wake-word detection must run locally.
- Background audio must not be streamed to the cloud.
- Do not store background audio recordings.
- Show a visible listening indicator.
- Provide a global wake-word enable/disable control.
- Provide manual activation as an alternative.
- Explain local wake detection and cloud conversation processing during onboarding.
- Request macOS microphone permission explicitly.

“Always listening” means local wake detection while the Mac is awake and the application is running. It does not mean listening while the Mac is asleep, powered off or the application is terminated.

Do not bypass macOS microphone permissions or power-management behaviour.

## 6.4 Licensing and validation

Before committing to Porcupine:

- Confirm commercial licensing terms.
- Confirm current macOS and Apple Silicon SDK support.
- Validate custom “Hey Panda” model availability.
- Test false activations and missed detections in a real photography studio.
- Confirm whether the selected SDK requires any network connection or telemetry.

---

# 7. Voice Conversation Engine

## 7.1 Gemini Live

Use Gemini Live as the initial conversational voice provider, subject to validating the current production model, API availability, regional access, pricing and quotas before implementation.

Required capabilities:

- Bidirectional audio.
- Speech recognition and text transcription.
- Spoken responses.
- Voice activity detection.
- Natural conversational context.
- User interruption handling.
- Function/tool calling.

## 7.2 Provider abstraction

Business services must not depend on Gemini-specific request or response formats.

Suggested interface:

```typescript
interface VoiceProvider {
  connect(config: VoiceSessionConfig): Promise<void>;
  sendAudio(audio: AudioChunk): Promise<void>;
  sendText(text: string): Promise<void>;
  sendToolResult(result: ToolResult): Promise<void>;

  onTranscript(callback: TranscriptHandler): void;
  onAudioResponse(callback: AudioHandler): void;
  onToolCall(callback: ToolCallHandler): void;

  interrupt(): Promise<void>;
  disconnect(): Promise<void>;
}
```

Future adapters may include OpenAI Realtime or a local voice pipeline.

## 7.3 Session lifecycle

1. Detect wake word locally.
2. Authenticate the user and resolve the authorized studio.
3. Request a short-lived, appropriately scoped voice session credential or establish a server-mediated session.
4. Establish the conversational connection.
5. Supply only the tools permitted for the current user.
6. Process audio and tool calls.
7. Return verified tool results.
8. Play the response and display text.
9. Close idle sessions and clear sensitive transient context.

Never ship a permanent Gemini API key inside the Mac application.

For the initial release, avoid unnecessary session resumption or retention of audio and conversation content. Document the selected provider's retention and data-processing terms.

## 7.4 Conversation example

**Owner:** Hey Panda, what are tomorrow's bookings?

**Panda:** You have two photography assignments tomorrow.

**Owner:** Who is the first client?

**Panda:** The first booking is Rahul's wedding photography assignment.

**Owner:** What is his pending payment?

**Panda:** Rahul has ₹15,000 pending.

The second question must resolve against the previous result without requiring the user to repeat the full context.

---

# 8. Excel Integration and Data Ingestion

This is the most important initial business integration.

The photographer maintains multiple Excel workbooks. Panda must understand them without forcing an immediate migration to a new CRM.

## 8.1 Expected workbook categories

These are suggested logical categories, not assumptions about the actual files.

| Workbook | Information |
|---|---|
| Bookings.xlsx | Assignments, dates, venues and packages |
| Clients.xlsx | Client contact information |
| Payments.xlsx | Advances, instalments and balances |
| Projects.xlsx | Shoot, editing and delivery progress |
| Tasks.xlsx | Follow-ups and daily activities |

The importer must support multiple workbooks, multiple sheets and configurable column mapping.

## 8.2 Import workflow

```mermaid
flowchart TD
    A[Select Excel Files] --> B[Read Workbook]
    B --> C[Detect Sheets and Headers]
    C --> D[Map Columns]
    D --> E[Validate Records]
    E --> F{Validation Errors?}
    F -->|Yes| G[Show Import Errors]
    G --> H[Correct Mapping or Source]
    H --> E
    F -->|No| I[Preview Import]
    I --> J[Confirm Import]
    J --> K[Normalize Data]
    K --> L[Update PostgreSQL]
    L --> M[Generate Import Report]
```

## 8.3 Import functionality

- Multiple file selection.
- Workbook and sheet detection.
- Header detection.
- Configurable field mapping.
- Date-format recognition.
- Currency normalization.
- Duplicate identification.
- Missing-field detection.
- Import preview and confirmation.
- Import history.
- Error reporting.
- Re-import of modified workbooks.

## 8.4 Synchronization strategy

For MVP:

**Excel → PostgreSQL, one-way synchronization.**

Excel remains the source of truth during the initial release. PostgreSQL stores the normalized, queryable representation.

When a workbook changes, the administrator can refresh it. Automatic file-change detection can be added after the basic import process is reliable.

Do not implement uncontrolled two-way synchronization.

When Panda eventually supports editing records, transition to a clearly defined database-authoritative model and provide Excel export rather than uncontrolled bidirectional updates.

## 8.5 File monitoring

When a user selects a workbook or folder:

- Request explicit file access.
- Store a security-scoped bookmark.
- Monitor selected files using FSEvents where appropriate.
- Detect updates.
- Offer refresh or perform a validated refresh.
- Preserve the last successful import if a new import fails.

Do not silently scan the entire Mac.

## 8.6 Excel parsing

Use ExcelJS in the backend import service.

For MVP, the Mac application securely uploads selected workbooks to the backend.

Requirements:

- File-size limits.
- File-type validation.
- Authentication and authorization.
- Malware scanning where available.
- Encryption in transit.
- Temporary-file cleanup.
- Retention policy for uploaded workbooks.
- No execution of macros or embedded workbook content.

---

# 9. Database Architecture

Use PostgreSQL with Drizzle ORM.

Every operational record must be associated with a studio, even though the first installation serves one studio.

## 9.1 Studios

```text
studios
- id
- name
- timezone
- currency
- created_at
- updated_at
```

## 9.2 Users

```text
users
- id
- name
- email
- password_hash
- status
- created_at
```

## 9.3 Studio memberships

```text
studio_members
- id
- studio_id
- user_id
- role
- permissions
- created_at
```

## 9.4 Clients

```text
clients
- id
- studio_id
- external_reference
- name
- phone
- email
- notes
- created_at
- updated_at
```

## 9.5 Bookings

```text
bookings
- id
- studio_id
- client_id
- booking_reference
- event_type
- event_date
- start_time
- end_time
- venue
- package_value
- status
- assigned_staff_id
- created_at
- updated_at
```

## 9.6 Projects

```text
projects
- id
- studio_id
- booking_id
- client_id
- shoot_status
- editing_status
- album_status
- delivery_status
- expected_delivery_date
- actual_delivery_date
- notes
- updated_at
```

## 9.7 Payments

```text
payments
- id
- studio_id
- client_id
- booking_id
- amount
- payment_date
- payment_method
- reference
- status
- created_at
```

## 9.8 Tasks

```text
tasks
- id
- studio_id
- client_id
- project_id
- title
- description
- due_date
- priority
- status
- assigned_user_id
- created_at
```

## 9.9 Staff

```text
staff
- id
- studio_id
- name
- role
- phone
- status
```

## 9.10 Data sources

```text
data_sources
- id
- studio_id
- source_name
- source_type
- file_name
- file_hash
- last_imported_at
- status
```

## 9.11 Import history

```text
import_jobs
- id
- studio_id
- data_source_id
- started_at
- completed_at
- status
- records_processed
- records_created
- records_updated
- records_rejected
- error_summary
```

## 9.12 Audit logs

```text
audit_logs
- id
- studio_id
- user_id
- action
- entity_type
- entity_id
- metadata
- created_at
```

## 9.13 Database requirements

- Foreign-key constraints.
- Indexes for studio ID, client ID, booking dates and payment status.
- Unique constraints for valid external references within a studio.
- Transactional imports.
- Soft deletion where operationally appropriate.
- Audit history for sensitive changes.
- Studio-level isolation enforced by the backend and preferably reinforced with PostgreSQL row-level security.

Use appropriate decimal or integer-minor-unit representations for money. Never use floating-point arithmetic for financial totals.

---

# 10. Business Intelligence and AI Tool Registry

The business intelligence layer is the core of Panda.

The LLM selects tools. The backend validates and executes them. The assistant communicates the returned information.

## 10.1 Initial tool registry

| Tool | Purpose |
|---|---|
| getTodaySchedule | Today's assignments |
| getUpcomingBookings | Future bookings |
| getBookingDetails | Specific booking |
| searchClient | Find a client |
| getClientDetails | Client profile |
| getPendingPayments | Outstanding balances |
| getOverduePayments | Overdue receivables |
| getProjectStatus | Project progress |
| getPendingDeliveries | Pending deliveries |
| getDailyTasks | Daily task list |
| getClientFollowups | Follow-up requirements |
| getMonthlyRevenue | Recorded collections |
| getStudioSummary | Business overview |
| searchStudioRecords | Search authorized studio records |

## 10.2 Tool execution requirements

Every tool must:

- Authenticate the requesting user.
- Resolve the user's authorized studio.
- Verify role permissions.
- Validate input parameters.
- Apply studio-level filters.
- Execute deterministic queries.
- Return structured results.
- Log sensitive operations.
- Handle missing or inconsistent data explicitly.

Never accept a studio ID supplied by the LLM as proof of authorization. The backend must derive studio access from the authenticated session.

## 10.3 Example tool contract

```typescript
interface PendingPaymentsResult {
  totalOutstanding: string;
  clientCount: number;
  overdueCount: number;
  currency: string;
  clients: Array<{
    clientName: string;
    bookingReference: string;
    outstandingAmount: string;
    dueDate?: string;
    isOverdue: boolean;
  }>;
}
```

The total must originate from the backend. The LLM may summarize the result but must not independently recalculate it.

## 10.4 Business intelligence safeguards

- Never fabricate client records.
- Never invent missing payment dates.
- Distinguish estimated and confirmed values.
- Distinguish booked revenue from received revenue.
- Return source timestamps.
- State when records were last synchronized.
- Show incomplete-data warnings.
- Do not interpret missing data as zero.

---

# 11. Business Rules and Financial Accuracy

## 11.1 Outstanding balance

```text
Outstanding Balance =
Package Value - Successful Payments
```

Do not count failed, reversed or cancelled payments.

Account for refunds, credit notes, discounts and adjustments if they exist in the source records.

## 11.2 Overdue payment

```text
Overdue =
Outstanding Balance > 0
AND Payment Due Date < Current Date
```

A payment with no due date must not automatically be classified as overdue.

## 11.3 Upcoming assignments

```text
Upcoming =
Booking Date >= Current Date
AND Booking Status = Confirmed
```

Apply the studio's configured timezone.

## 11.4 Monthly revenue

Report actual recorded successful collections separately from booking value and expected future payments.

Never describe package value as money received.

## 11.5 Reconciliation

Before production, reconcile calculated totals against the source workbooks and have the studio administrator approve the mapping and business definitions.

---

# 12. Conversation and Context Management

Panda must support multi-turn conversations.

Example:

**Owner:** Show me tomorrow's shoots.

**Panda:** There are three assignments.

**Owner:** Which one has the highest package value?

Panda must understand that the question refers to the three assignments just returned.

Maintain:

- Current user.
- Current studio.
- Active conversation ID.
- Recent messages.
- Last referenced clients.
- Last referenced bookings.
- Last tool-result identifiers.
- Conversation expiration time.

Avoid storing entire business records in long-term LLM memory.

Store only the context required to resolve follow-up references. Retrieve sensitive records again through authorized tools when needed.

Context must expire after an appropriate idle period and be cleared when the user ends the session, subject to documented operational requirements.

---

# 13. Daily Briefing and Proactive Notifications

Panda should identify important operational events instead of waiting for every question.

## 13.1 Daily briefing

Prepare:

- Today's shoots.
- Tomorrow's assignments.
- Upcoming client payments.
- Overdue balances.
- Projects awaiting approval.
- Album deliveries approaching deadlines.
- Unassigned work.
- Important follow-ups.

Example:

“Good morning. You have two photography assignments today. Three clients have outstanding payments totalling ₹42,000. Two albums are awaiting approval.”

The figures above are illustrative only.

## 13.2 Initial notification rules

| Trigger | Notification |
|---|---|
| New confirmed booking | New booking received |
| Shoot tomorrow | Upcoming assignment |
| Payment overdue | Client payment follow-up |
| Delivery approaching | Delivery deadline reminder |
| Album approval pending | Client approval reminder |
| Missing photographer assignment | Booking needs attention |

Notifications should initially appear as desktop cards, not automatically interrupt the owner with spoken announcements.

Voice announcements can be configurable in a later release.

---

# 14. Backend Architecture

## 14.1 Technology stack

| Component | Technology |
|---|---|
| Runtime | Node.js |
| Language | TypeScript |
| Framework | Fastify |
| ORM | Drizzle |
| Database | PostgreSQL |
| Excel parser | ExcelJS |
| Validation | Zod |
| Authentication | JWT with secure refresh tokens |
| Realtime | WebSocket |
| Scheduler | Node.js scheduler initially |
| Background jobs | BullMQ + Redis when justified |
| Logging | Pino |
| Testing | Vitest |

Redis is optional for the initial single-studio deployment. Introduce it when background processing and concurrent workloads justify it.

## 14.2 Suggested backend structure

```text
src/
├── modules/
│   ├── auth/
│   ├── studios/
│   ├── users/
│   ├── clients/
│   ├── bookings/
│   ├── payments/
│   ├── projects/
│   ├── tasks/
│   ├── staff/
│   ├── excel-import/
│   ├── business-intelligence/
│   ├── conversations/
│   ├── notifications/
│   └── audit/
├── providers/
│   └── gemini-live/
├── tools/
│   ├── registry/
│   ├── bookings/
│   ├── clients/
│   ├── payments/
│   └── projects/
├── database/
├── middleware/
├── jobs/
├── config/
└── server.ts
```

## 14.3 Initial API endpoints

```text
POST   /api/auth/login
POST   /api/auth/refresh
POST   /api/auth/logout

GET    /api/studios/current

POST   /api/data-sources/import
GET    /api/data-sources
GET    /api/data-sources/:id
POST   /api/data-sources/:id/refresh
GET    /api/import-jobs/:id

GET    /api/bookings
GET    /api/clients
GET    /api/payments
GET    /api/projects
GET    /api/tasks

POST   /api/assistant/session
POST   /api/assistant/tool-execute
POST   /api/assistant/session/end

GET    /api/assistant/daily-briefing
GET    /api/notifications

GET    /api/settings
PATCH  /api/settings
```

All endpoints require authentication except explicitly public health checks.

---

# 15. Security and Privacy

## 15.1 Desktop security

- Store tokens in macOS Keychain.
- Never store permanent provider keys in the application bundle.
- Use HTTPS and secure WebSockets.
- Request microphone access explicitly.
- Restrict access to user-selected files.
- Avoid unnecessary local audio storage.
- Prevent sensitive client data from appearing in diagnostic logs.

## 15.2 Backend security

- Hash passwords using Argon2id.
- Validate every request.
- Enforce role-based access.
- Apply studio-level data isolation.
- Use parameterized SQL queries.
- Rate-limit authentication and AI endpoints.
- Encrypt backups.
- Maintain audit logs.
- Protect file uploads.
- Apply data retention policies.

## 15.3 AI security

Treat all LLM output as untrusted.

The model cannot:

- Access arbitrary database tables.
- Change studio permissions.
- Execute shell commands.
- Read server files.
- Modify financial records in MVP.
- Send messages without authorization.

Excel content is also untrusted data. Spreadsheet cells containing instructions must never override system instructions, tool permissions or application security rules.

## 15.4 Microphone privacy

Provide:

- A visible wake-word listening indicator.
- A clear active-conversation indicator.
- A microphone disable control.
- An explanation of local wake-word processing.
- An explanation of cloud audio processing.
- Clear user controls for conversation termination.

---

# 16. Error Handling and Reliability

| Failure | Expected behaviour |
|---|---|
| Microphone unavailable | Explain and provide manual retry |
| Wake word not detected | Continue local monitoring |
| Gemini connection failure | Display connection error |
| Excel file inaccessible | Preserve previous imported records |
| Excel format changed | Request column remapping |
| Database unavailable | Explain that business information cannot be retrieved |
| Missing client record | Report no matching record |
| Duplicate records | Flag for review |
| Invalid payment data | Exclude from verified calculations and report issue |
| AI misunderstands question | Ask for clarification |
| Voice output interrupted | Stop playback and listen again |

The system must distinguish between unavailable data and zero values.

“No payment records available” is not the same as “No pending payments.”

---

# 17. User Experience and Sample Conversations

## Scenario A: Daily schedule

**Owner:** Hey Panda, what's happening tomorrow?

**Panda:** You have three photography assignments tomorrow. The first is Rahul's wedding at 7 AM, followed by Priya's engagement at 11 AM. Your third assignment is scheduled for 5 PM.

## Scenario B: Payment collection

**Owner:** How much payment is pending?

**Panda:** You have 12 clients with outstanding balances totalling ₹3,45,000. Four payments are overdue.

**Owner:** Who has the highest pending amount?

**Panda:** Rahul has the highest outstanding balance of ₹75,000.

## Scenario C: Project progress

**Owner:** Which projects are still pending delivery?

**Panda:** Four projects are awaiting delivery. Two are in album design, one is awaiting client approval and one is awaiting printing.

## Scenario D: Daily priorities

**Owner:** What should I take care of today?

**Panda:** You have two client follow-ups, one overdue payment, an album approval pending from Priya and a photographer assignment that needs confirmation.

## Scenario E: Ambiguous request

**Owner:** Tell me about Arun.

**Panda:** I found two clients named Arun. Do you mean Arun Kumar or Arun Raj?

The assistant must never silently select the wrong client.

---

# 18. Testing Strategy

## 18.1 Unit tests

- Payment calculations.
- Booking status.
- Overdue classification.
- Date and timezone handling.
- Excel column mapping.
- Duplicate detection.
- Permission enforcement.
- Tool parameter validation.

## 18.2 Integration tests

- Excel import to PostgreSQL.
- Excel refresh.
- Gemini tool execution.
- Authentication.
- Studio-level access control.
- Desktop-backend communication.
- Notification generation.

## 18.3 Voice tests

Test:

- Indian English accents.
- Different speaking speeds.
- Background music.
- Multiple people talking.
- Client names.
- Currency values.
- Dates and times.
- Follow-up questions.
- User interruptions.
- Network interruptions.

## 18.4 Critical acceptance tests

The MVP is not ready until it can:

1. Identify upcoming assignments accurately.
2. Retrieve correct client details.
3. Calculate pending payments correctly.
4. Identify overdue payments.
5. Report project delivery status.
6. Handle contextual follow-up questions.
7. Reject ambiguous client matches.
8. Recover from a failed Excel import.
9. Respect microphone privacy settings.
10. Prevent unauthorized access to studio records.

Financial answers must be reconciled against the source workbooks.

---

# 19. Deployment Architecture

## 19.1 VPS services

```text
VPS
├── Nginx / Reverse Proxy
├── Panda API
│   └── Node.js + Fastify
├── PostgreSQL
├── Redis (optional initially)
├── Background Jobs
├── Import Processing
└── Monitoring and Logs
```

The Mac application communicates with the backend over HTTPS/WSS.

Gemini credentials remain server-side or are exchanged for appropriately scoped, short-lived session credentials.

## 19.2 Environment configuration

```env
NODE_ENV=production

DATABASE_URL=

JWT_SECRET=
JWT_REFRESH_SECRET=

GEMINI_API_KEY=
GEMINI_LIVE_MODEL=

APP_BASE_URL=
```

Porcupine credentials, if required by the selected SDK configuration, must be handled securely. Do not commit production environment files to Git.

## 19.3 Backup strategy

- Daily PostgreSQL backups.
- Encrypted backup storage.
- Periodic restoration tests.
- Import history retention.
- Controlled data retention policy.
- No unnecessary permanent audio retention.

---

# 20. Development Roadmap

Estimated timeline: four to six weeks for a focused first release, depending on workbook quality and voice integration complexity.

| Phase | Work | Deliverable |
|---|---|---|
| 1 | Inspect Excel workbooks | Data mapping specification |
| 2 | Database and importer | Normalized data |
| 3 | Business APIs and tools | Verified business queries |
| 4 | Gemini Live integration | Working voice conversation |
| 5 | Native Panda application | macOS floating assistant |
| 6 | Wake-word integration | Hey Panda activation |
| 7 | Notifications and briefing | Proactive assistance |
| 8 | Security and testing | Pilot-ready application |

## Recommended implementation order

1. Excel importer.
2. Database and migrations.
3. Business calculations.
4. Business query APIs.
5. Text-based AI tool execution.
6. Gemini Live voice integration.
7. macOS widget.
8. Wake-word detection.
9. Notifications.
10. Pilot testing.

Do not start by perfecting the Panda animation. First prove that the business data can be imported and queried accurately.

---

# 21. Future Product Evolution

## Version 1.1 — Better operations

- Automatic Excel change detection.
- Google Calendar integration.
- Morning voice briefing.
- More detailed reporting.
- Custom business terminology.

## Version 1.2 — Business actions

- Create bookings.
- Update project status.
- Record payments.
- Create tasks.
- Schedule reminders.
- Confirmation-based WhatsApp messages.

All write actions must use authenticated backend services, permission checks, audit logging and explicit confirmation.

## Version 2 — Multi-studio SaaS

- Multiple studio accounts.
- Multiple Mac installations.
- Owner and administrator permissions.
- Staff access.
- Centralized subscription management.
- Usage tracking.
- Studio-specific AI configurations.

## Version 3 — Other business verticals

Potential reuse of the desktop companion and voice infrastructure for:

- Event management.
- Interior design.
- Small creative agencies.
- Other Excel-driven businesses.

Keep vertical-specific business logic in separate modules rather than creating one universal, unrestricted business agent.

---

# 22. Risks and Mitigation

| Risk | Mitigation |
|---|---|
| Inconsistent Excel formats | Configurable import mapping |
| Incorrect financial answers | Deterministic backend calculations |
| Wake-word false activation | Tune sensitivity and test real environments |
| Background noise | Microphone selection and audio preprocessing |
| Cloud voice costs | Short sessions and idle termination |
| AI hallucinations | Tool-grounded responses |
| Gemini dependency | Provider abstraction |
| Customer privacy | Local wake detection and minimal cloud data |
| Data synchronization conflicts | One-way import in MVP |
| Desktop compatibility | Native Apple Silicon testing |
| Growing studio requirements | Multi-tenant database design |

---

# 23. Product Success Metrics

| Metric | Initial target |
|---|---|
| Successful Excel imports | 99% of valid records |
| Financial calculation accuracy | 100% against validated source data |
| Successful wake-word detection | At least 95% in agreed test conditions |
| False wake activations | Fewer than 2 per 8-hour test day |
| Successful business queries | At least 95% on test suite |
| Common voice response latency | Under 3 seconds where practical, subject to network and tool execution |
| Daily assistant usage | At least 10 meaningful queries |
| Unauthorized data access | Zero |

These are engineering targets to validate, not guaranteed performance figures.

---

# 24. Final Engineering Decisions

| Decision | Recommendation |
|---|---|
| Desktop architecture | Native SwiftUI + AppKit |
| Wake-word engine | Picovoice Porcupine, subject to validation |
| Wake phrase | Hey Panda |
| Wake detection | Local |
| Conversational AI | Gemini Live |
| AI architecture | Provider adapter + tool orchestration |
| Backend | Node.js + TypeScript + Fastify |
| Database | PostgreSQL |
| ORM | Drizzle |
| Excel import | ExcelJS |
| Desktop communication | HTTPS + WebSocket |
| Hosting | VPS + Docker |
| Initial data access | Read-only |
| Initial deployment | Single photography studio |
| Future architecture | Multi-tenant SaaS |

---

# 25. Instructions for Codex / Claude Code

Development must be performed in independently testable phases. Do not ask the coding agent to implement the complete product in one operation.

## Phase 1 — Repository and architecture

- Create backend and desktop project structures.
- Define TypeScript conventions.
- Set up PostgreSQL and Drizzle.
- Create migrations.
- Document architecture decisions.

## Phase 2 — Excel ingestion

- Implement workbook uploads.
- Detect sheets and headers.
- Implement mapping profiles.
- Validate records.
- Implement normalized imports.
- Add import history.
- Test with real studio workbooks.

## Phase 3 — Business intelligence

- Implement core business services.
- Add payment calculations.
- Add booking and project queries.
- Add unit tests.
- Expose authenticated APIs.

## Phase 4 — AI integration

- Create provider interface.
- Implement Gemini Live adapter.
- Implement tool registry.
- Add contextual conversations.
- Implement verified tool responses.
- Test text interaction before voice interaction.

## Phase 5 — macOS application

- Build Panda widget.
- Implement floating window behaviour.
- Add microphone permissions.
- Implement audio capture and playback.
- Integrate conversational sessions.
- Add response cards.

## Phase 6 — Wake word

- Integrate Porcupine.
- Create Hey Panda model.
- Implement local detection.
- Add wake-word settings.
- Test background operation and false activations.

## Phase 7 — Production readiness

- Security review.
- Studio isolation testing.
- Voice reliability testing.
- Import reconciliation.
- Logging and monitoring.
- Deployment documentation.

## Mandatory development rules

1. Do not bypass the business backend to query PostgreSQL from the LLM.
2. Do not hardcode Excel column positions.
3. Do not hardcode Gemini-specific logic throughout the application.
4. Do not expose permanent API credentials in the Mac application.
5. Do not modify Excel workbooks in MVP.
6. Do not implement unrestricted shell or computer-control tools.
7. Do not claim successful operations without backend confirmation.
8. Add tests for every financial calculation.
9. Keep macOS UI logic separate from business logic.
10. Maintain an architecture decision record when changing major technical choices.

---

# 26. Definition of Done

Panda Studio AI MVP is complete when the photographer can:

- Install the Mac application.
- Connect multiple existing Excel workbooks.
- Complete initial data mapping.
- Say “Hey Panda”.
- Ask questions naturally.
- Receive accurate voice and text responses.
- Ask follow-up questions.
- View relevant client and project details.
- Check payments and schedules.
- Receive a daily briefing.
- Get desktop reminders.
- Disable listening whenever required.

The final product test is simple:

**The photographer should be able to manage the essential daily information of the studio without repeatedly opening Excel.**

---

# 27. Immediate Next Milestone

Before implementation, obtain anonymized copies of the actual Excel workbooks.

Inspect:

- Workbook and sheet names.
- Column names and data types.
- Formulas and calculated fields.
- Client identifiers and duplicate names.
- Booking and payment relationships.
- Project status conventions.
- Date and currency formats.
- Missing or inconsistent records.

Produce an Excel Data Mapping Specification and confirm it with the studio administrator.

The database schema and import rules should be finalized only after this inspection.

**Document status:** Engineering blueprint v1.0  
**Architecture:** Proposed; validate provider availability, licensing and source data before implementation  
**Initial scope:** macOS photography studio assistant  
**Next milestone:** Inspect actual Excel workbooks and finalize the data mapping specification.
