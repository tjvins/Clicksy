# VALIDATION - phOS

Date: 2026-12-15 · Source: ref/Panda-Studio-AI-Engineering-Development-Blueprint.md (read-only) plus the decisions recorded in CLAUDE.md · Status: BUILD

> Every role below is an AI imagining that person. Treat each point as a hypothesis to check, not a fact

## 1. The idea as understood

phOS is a macOS menu bar assistant for photography studio owners. It reads the studio's Google Sheets and Docs (bookings, clients, payments, projects, enquiries) and answers questions by voice and text: date availability, crew per event, milestone payments, the delivery pipeline, quotation follow-ups. It also gives a morning briefing, desktop reminders, copy-ready message drafts and a data-quality report. Google Sheets stays the master copy. There is no self-managed database: sign-in is with Google, tokens sit in the macOS Keychain, and one stateless "phOS Tools" service runs every calculation, relays to Gemini and serves a remote MCP endpoint, so Claude and ChatGPT can use the same tools. Voice runs in three switchable modes (hybrid, fully local, Gemini Live), and the transcript is always shown. The pilot owner already gets answers by connecting ChatGPT to their sheets. The bet is that most photographers cannot set that up and would pay for a zero-setup, photography-specific version.

**Assumptions made:**
- B2B, sold to the studio owner, who is also the main user
- Region: India first (Indian English, ₹ amounts, wedding-heavy studios)
- Paid subscription through the App Store; price not decided
- Small team building it; a timeline of months, not weeks
- The studio admin role has been removed, so nobody is paid to keep the sheets up to date

## 2. Who is involved

| Group | Role in the project | Notes |
|---|---|---|
| Studio owner | Buyer, payer, main user | Works mostly at the Mac (pilot) |
| Photographers, videographers, editors | Affected (crew assignment, deadlines) | Future users through Drive sharing |
| Studio clients (couples, families) | Affected: their names, phones and payments are processed | Personal data subjects under DPDP |
| Former studio admin role | The work phOS replaces | Their data entry duty now falls on someone |
| Google, Apple, Gemini provider | Platform dependencies | Verification, App Store review, API terms |
| Claude / ChatGPT | Optional AI apps through MCP | Third parties receiving studio data |
| Everyone else | Catch-all | Album printers, venues, vendors named in sheets |

## 3. Role reviews

### 3.1 Target customer (buyer) - owner of a 6-person wedding studio in Coimbatore, runs on Google Sheets - Score 3/5
**Critiques**
- "I already ask ChatGPT about my sheets" (the pilot does): the reason to pay is unproven for owners who manage that themselves
- No price has been set, so value versus cost can't be judged
- Mac only: owners who run the business from a Windows PC or a phone are excluded
**Suggestions**
- Lead with what ChatGPT doesn't do: exact totals, a briefing without being asked, clash warnings, follow-up lists
- Test a price with real owners before building billing
**Score reason:** the pain (lost admin) is real, but willingness to pay over a free chatbot is open

### 3.2 Daily end user - the same owner between shoots and editing sessions - Score 3/5
**Critiques**
- With the admin gone, who updates the sheets? phOS reads only, so stale sheets mean wrong answers by week 2
- Speaking aloud in a studio with clients or editing audio playing is awkward; text input matters as much as voice
- The first wrong total destroys trust in every answer after it
**Suggestions**
- Put the "last synced" time and the source sheet in every answer
- Bring voice data entry ("record ₹20,000 from Priya today") forward, with confirmation, since it replaces the admin's main chore
**Score reason:** useful daily if the data is fresh; the data entry gap is the week-2 killer

### 3.3 Skeptical investor - Score 2/5
**Critiques**
- The niche (Mac-using studios that run on Google Sheets) may be small; its size is unknown and needs checking
- Google (Gemini in Sheets) and ChatGPT connectors are moving toward "ask your spreadsheet" for free
- The moat is thin unless the photography-specific setup and accuracy are clearly better
**Suggestions**
- Treat the auto-mapping of messy studio sheets plus studio workflow knowledge as the moat, and measure setup time
- Size the market with real counts of studios and their tools before scaling spend
**Score reason:** why-now is fair, but defensibility against platform features is a serious open question

### 3.4 Product manager - Score 2/5
**Critiques**
- The MVP is very large: four feature groups, three voice modes, MCP, a menu bar app, a widget and enterprise security
- Voice is not needed to prove the core value; accurate answers from real sheets are
- Three voice modes triple the testing for an unproven product
**Suggestions**
- Smallest proof: text questions plus a morning briefing over one studio's real sheets, with 100% accurate money answers
- Ship one voice mode first (hybrid) and add the others behind the existing switch later
- Phase MCP after the Mac app works
**Score reason:** right direction, but the scope needs phasing before building

### 3.5 UX designer - Score 3/5
**Critiques**
- First run is the riskiest screen: Google sign-in shows an "unverified app" warning until Google verifies phOS
- Column mapping on messy sheets can lose non-technical owners
- Microphone, Keychain and Google permission prompts in one sitting feel intimidating
**Suggestions**
- A guided first run: connect, pick sheets, confirm a few suggested mappings, then show one wow answer within 10 minutes
- Ask for the microphone only at the first Talk, not during setup
**Score reason:** the design is solid; onboarding is where users will drop off

### 3.6 Tech architect - Score 3/5
**Critiques**
- With no database, the stateless service reads sheets on every request, which adds latency and hits Google's read limits
- Remote MCP with no storage needs the Google token wrapped inside the connector's token: possible but subtle to get right
- The local "Full Jarvis" model will choose tools poorly compared with Gemini
- Free-form sheets have no schema, so a renamed column breaks answers silently
**Suggestions**
- Cache per request and use the Mac's local cache; measure answer time against the 3-second target early
- Detect sheet structure changes and show a remap prompt instead of answering wrongly
**Score reason:** buildable; the sheet-as-database and token-wrapping choices need early spikes

### 3.7 Security reviewer - Score 3/5
**Critiques**
- Client names, phone numbers and payments go to Gemini and possibly to Claude or ChatGPT: each provider's data terms must be checked
- A sheet cell containing instructions could steer the AI (prompt injection)
- If the connector token is stolen it exposes studio finances; it needs short expiry and revocation
**Suggestions**
- Use Google Picker (drive.file) access only; narrow, read-only, typed tools; treat sheet text as data
- Log every MCP and AI request to the activity sheet; "Sign out everywhere" revokes all access
**Score reason:** risks are known and the design addresses them; they must be tested, not assumed

### 3.8 Competitor - Score 3/5
**Critiques**
- ChatGPT and Claude connectors to Google Drive already let a capable owner do this
- Photography studio management software (the category) could add an AI assistant on top of data it already structures
- Google could add voice Q&A to Sheets
**Suggestions**
- Win on zero setup, photography vocabulary and proactive briefings; integrate with Claude and ChatGPT rather than compete with them (the MCP plan does this)
**Score reason:** a real but beatable position if setup and accuracy are clearly better

### 3.9 Growth marketer - Score 4/5
**Critiques**
- Mac-only cuts the reachable audience; the share of owners on Mac needs checking
- Photographers rarely search for "AI assistant"; they respond to peers
**Suggestions**
- Reach owners through Instagram photographer communities, WhatsApp groups, photography associations and wedding expos
- A 30-second demo video, "Hey phOS, who owes me money?", shared by respected photographers
**Score reason:** the audience is reachable cheaply through tight communities

### 3.10 Sales rep - Score 3/5
**Critiques**
- Deal-killing objections: "my sheets are messy", "I use Windows", "ChatGPT is free", "I don't want my client data in the cloud"
- The owner signs alone, so the cycle is short, but setup help is needed to close
**Suggestions**
- Done-with-you onboarding for the first 20 studios: map their sheets together on a call
- Offer a phOS sheet template for studios with no system
**Score reason:** an easy decision-maker, but onboarding effort is high early on

### 3.11 Support / ops lead - Score 3/5
**Critiques**
- Top tickets will be "wrong answer" (sheet changed or stale), "Google disconnected" and "mic not working"
- With no database, support can't see a studio's state; debugging needs the owner's consent and logs
- An outage of the Tools service or Gemini stops all answers
**Suggestions**
- "Report a problem" sends logs without studio data; data-quality report built in; a status page for the service
**Score reason:** little to run day to day, but support visibility is low

### 3.12 Legal / compliance - Score 4/5
**Critiques**
- India's DPDP Act 2023: the studio is the data fiduciary for its clients; phOS processes their personal data and needs a processor agreement and privacy terms
- Google API user data policy and verification apply before public launch
- App Store privacy disclosures must state that audio and text go to an AI provider
**Suggestions**
- Privacy policy and terms before the first paying studio; check the Gemini paid-tier data terms (no training on inputs)
- Never store audio; keep conversation retention user-controlled
**Score reason:** clear obligations, all manageable with work before launch

## 4. Scorecard

| # | Role | Score | One-line reason |
|---|---|---|---|
| 1 | Target customer | 3/5 | Real pain; paying over free ChatGPT unproven |
| 2 | Daily end user | 3/5 | Who keeps the sheets updated without the admin |
| 3 | Skeptical investor | 2/5 | Thin moat against Google/ChatGPT features |
| 4 | Product manager | 2/5 | MVP scope too large; needs phasing |
| 5 | UX designer | 3/5 | Onboarding and Google verification friction |
| 6 | Tech architect | 3/5 | Sheets as database and token wrapping need spikes |
| 7 | Security reviewer | 3/5 | Known risks, need testing |
| 8 | Competitor | 3/5 | Beatable on setup and accuracy |
| 9 | Growth marketer | 4/5 | Reachable through photographer communities |
| 10 | Sales rep | 3/5 | Short cycle, high onboarding effort |
| 11 | Support / ops lead | 3/5 | Low ops, low support visibility |
| 12 | Legal / compliance | 4/5 | DPDP and Google policy manageable |
| | **Average** | 3.0/5 | |
| | **Lowest score** | 2/5 (investor, product manager) | defensibility and scope are the weak links |

## 5. Pre-build checks

### 5.1 Who was forgotten
- **Whoever now enters data:** with the admin gone, the owner or crew must update the sheets, and nothing helps them do it
- **Studio clients:** their personal data flows to AI providers; they never agreed to that directly
- **Crew:** they are assigned in sheets but get nothing from phOS in the MVP

### 5.2 Objections
- "I can already ask ChatGPT"
- "My sheets are a mess, it won't understand them"
- "I'm on Windows / I'm always on my phone"
- "Why pay every month for this?"
- "Is my client data safe?"

### 5.3 Options compared
| Option | Pushback | Verdict |
|---|---|---|
| A. Full MVP as decided (4 groups, 3 voice modes, MCP) | PM, investor: too big, slow to learn | Highest risk |
| B. Phased: text plus briefing first, then hybrid voice, then the other modes and MCP | Least pushback; proves accuracy and willingness to pay early | **Least pushback** |
| C. MCP-only (no Mac app; owners use Claude/ChatGPT) | Fails the "can't set up ChatGPT" customer | Good later add-on, weak alone |

### 5.4 Risks
| Risk | Type | Level | Why |
|---|---|---|---|
| Sheets go stale without an admin | Business | High | Wrong answers kill trust |
| Owners won't pay over free AI chat | Business | High | Revenue model unproven |
| Google/ChatGPT ship the same feature | Business | Medium | Platform features are moving fast |
| Mac-only limits the market | Business | Medium | Share of Mac owners is unknown |
| Sheet structure changes break answers | Technical | Medium | No schema; needs detection |
| Latency and Google read limits with no database | Technical | Medium | Every answer reads sheets |
| Client data sent to AI providers | Security / legal | Medium | Needs terms, minimal data, logging |
| Prompt injection through sheet cells | Security | Medium | Sheets are untrusted text |
| Google verification delays public launch | Legal / ops | Medium | Takes weeks; start early |

### 5.5 Feature ranking
| Feature | Rank | Reason |
|---|---|---|
| Accurate answers over real sheets (payments, schedule, delivery, availability) | Must have | Core value |
| Guided Google setup with column mapping and data-quality report | Must have | Without it nothing works |
| Morning briefing and desktop reminders | Must have | The proactive part ChatGPT lacks |
| Menu bar app with text plus hybrid voice, transcript shown | Must have | The product surface |
| Crew clashes, enquiries and follow-ups, message drafts | Should have | High value, depends on sheet columns |
| Voice data entry with confirmation (write back to Sheets) | Should have | Fixes the stale-sheet risk |
| Full Jarvis and Gemini Live modes | Later | Behind the existing switch |
| MCP for Claude and ChatGPT | Later | After the Mac app proves value |
| Wake word "Hey phOS" | Later | Shortcut and click are enough first |
| Invoices/GST, auto-sent WhatsApp | Cut (MVP) | Out of scope |

### 5.6 Pitch test
**Original:** "A voice-first AI studio assistant for photographers"
**Reaction:** vague; sounds like every AI tool
**Better:** "phOS reads your studio's Google Sheets and tells you who owes money, what's shooting tomorrow and which albums are late, without you opening a spreadsheet"

## 6. Riskiest assumptions and real check plan

| # | Assumption | How to check | Holds if | Change plan if |
|---|---|---|---|---|
| 1 | Studios keep their sheets updated without an admin | Ask 5 studio owners (including the pilot) "Who updates your sheets, and when did you last update the payments sheet?" and look at the pilot's last-edit dates | 4 of 5 update at least weekly | Bring voice data entry into the MVP, or rethink the sheet-only approach |
| 2 | Owners will pay a yearly fee over free ChatGPT | Show 10 owners the mockup and a demo video, then ask for a paid pilot commitment at ₹4,999 a year | 3 of 10 commit | Rethink pricing, positioning or the buyer |
| 3 | Target owners run the business from a Mac | Poll 20 studios through a photographer WhatsApp group: "What do you use for studio admin: Mac, Windows, phone?" | 50% or more use a Mac daily | Plan Windows or mobile, or a cross-platform app |

**Where this panel is least reliable for this project:** local Indian studio habits (who keeps records, how they pay), the real size of the Mac-using studio market, willingness to pay against free tools, and DPDP details. All need real checks.

## 7. Decisions

| # | Decision | Options | Recommended | Chosen | Date |
|---|---|---|---|---|---|
| 1 | MVP phasing | Full MVP / Phased (text+briefing, then voice, then MCP) | Phased | Full MVP at once (all four feature groups, three voice modes, MCP in the first release) | 2026-12-15 |
| 2 | Voice data entry (write back) | MVP / Soon after launch / Later | Soon after launch | Soon after launch (the phase after read-only answers) | 2026-12-15 |
| 3 | Platform | Mac only / Mac then Windows / Cross-platform | Mac first, check assumption 3 | Mac first, Windows in the next phase | 2026-12-15 |
| 4 | Pricing model | Monthly / Annual / One-time / Later | Monthly with annual discount | ₹4,999 a year (GST included) with 75 questions and 10 Live minutes a month, drops at 2 questions, recharge packs from ₹99; phOS supplies the AI; free trial (3 days or 20 questions and 5 Live minutes) on the same Gemini as paid plans (see PRD 3.15). Changed from monthly 2026-12-20: South Indian owners will not pay monthly | 2026-12-20 |

## 8. Your decision

**Verdict:** BUILD (user decision, 2026-12-15)
**Real checks done:** the project was requested directly by the pilot photography studio owner, who already uses ChatGPT over their Google Sheets; demand from that studio is confirmed. Assumptions 2 (paying over free tools, beyond the pilot) and 3 (Mac share of studios) were not checked and stay open risks
**Notes:** full MVP at once; voice data entry soon after launch; Mac first, Windows next phase; pricing decided 2026-12-17 and changed 2026-12-20: ₹4,999 yearly plan with a monthly allowance plus recharge packs, phOS supplies the AI
