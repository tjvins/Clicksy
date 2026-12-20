# phOS - Product Requirements

Product only. No technology decisions here (see [ARCHITECTURE.md](ARCHITECTURE.md)). UI details live in [DESIGN.md](DESIGN.md), build order in [PLAN.md](PLAN.md)

Sources: the original blueprint in [ref/](../ref/Panda-Studio-AI-Engineering-Development-Blueprint.md) (read-only, "Panda" = phOS), superseded where this file says otherwise, and [VALIDATION.md](../VALIDATION.md) (verdict BUILD, 2026-12-15)

## 1. What It Is

phOS is an AI studio assistant for photography studio owners that lives in the macOS menu bar. It reads the studio's own Google Sheets and Docs and answers questions by voice and text: who owes money, what is shooting tomorrow, who is free on a date, which albums are late, which enquiries need a quote. It briefs the owner every morning, reminds them about what needs attention, drafts messages for them to send, and points out gaps in their sheets

**Why it exists:** a studio admin used to read the sheets daily, add shoots to the calendar and chase payments. That role is gone. The pilot owner gets some answers by connecting ChatGPT to their sheets, but most photographers cannot set that up, and a general chatbot does not act on its own, calculate exactly, or understand studio work. phOS is the zero-setup, photography-specific version, for many studios

**Product principles**
1. Answers come from the studio's real data; phOS never invents a client, amount or date
2. Every amount is calculated exactly and is never estimated by AI; booked value is never described as money received
3. Missing data is reported as missing, never as zero ("No payment records" is not "No pending payments")
4. Google Sheets stays the studio's master copy; phOS never takes their data elsewhere
5. Nothing is sent or changed without the owner's confirmation
6. Privacy first: no audio is stored, and the microphone is used only while talking to phOS

## 2. Who It Is For

| User | Who | Main need |
|---|---|---|
| Studio owner | Owner of a small or mid-size (mostly wedding) photography studio in India who keeps records in Google Sheets, works at a Mac | Run the studio's daily information without opening spreadsheets or employing an admin |
| Studio staff (later) | Photographers, videographers, editors | See their own shoots and deadlines; access limited to sheets the owner shares with them |
| AI app user | An owner who prefers Claude or ChatGPT | Ask the same questions from their AI app and get the same numbers |

## 3. Features

All "must" items ship in the first release (full MVP, decided 2026-12-15)

### 3.1 Setup and data connection - must
- Sign in with Google; connect Google Drive; choose the studio's folder; phOS reads every Google Sheet in it and sets itself up with no column mapping, and answers from the Word files, Google Docs, PDFs and text files in it too
- phOS works out what each sheet, column and status word means, whatever the studio calls them (bookings, events, crew, clients, payments, projects, enquiries, or not used); the owner confirms in plain words with a few clicks
- A setup checklist that ticks itself: connected, sheets picked, columns confirmed, first question asked
- Re-mapping prompt when a sheet's structure changes, instead of answering wrongly
- A phOS sheet template for studios with no system, or to fill gaps in their sheets
- Target: a new studio asks its first real question within 10 minutes

### 3.2 Asking phOS - must
- Ask by voice or by typing; the owner's words and phOS's reply are always shown as text
- Follow-up questions use context ("who is the first client?", "how much does he owe?")
- Every answer states how fresh the data is (last synced) and which sheet it came from
- Ambiguous names get a question back ("Arun Kumar or Arun Raj?"), never a guess
- Any sheet, as the owner keeps it (M12): a question about any column of any picked tab ("status of photo editing", "which bookings have an expected delivery date and how many") is answered in the owner's own words, with counts and totals worked out by phOS, not by the AI. Tabs that hold none of the usual records are read as written ("Other" in the sheet review)
- Indian currency format, written and spoken (₹3,45,000, "three lakh forty-five thousand")
- English only, tuned for Indian English accents and names

### 3.3 Voice modes - must
The owner chooses in Settings and can switch at any time:
- **Hybrid** (default): Mac speech recognition, cloud AI for understanding, Mac voice. Low cost
- **Full Jarvis**: everything on the Mac, including the AI (Apple's on-device model; needs macOS 26+ with Apple Intelligence), except a question about the owner's own columns that the built-in questions do not cover, which Gemini answers (owner decision 2026-12-16). No cloud AI cost for the rest; with the owner's consent the studio's sheets are kept as an encrypted copy on the Mac, so answers come in about 2 s and work offline
- **Gemini Live**: cloud voice conversation. Most natural and fastest; highest cost
- Talk by keyboard shortcut, menu bar Talk, or clicking the floating widget; interrupting phOS while it speaks stops it
- Spoken replies can be turned off (text only)

### 3.4 Schedule, availability and crew - must
- Today's and upcoming shoots; one client can have several events (for example mehendi, sangeet, wedding, reception), each with date, timing, venue and crew
- "Am I free on <date>?" and "Is <crew member> free on <date>?"
- Crew per event (photographer, videographer, drone, candid) and call times
- Warnings: two bookings on one date, the same crew member booked twice, a shoot with no one assigned

### 3.5 Payments - must
- Pending and overdue balances per client and in total; milestone payments (advance, event day, delivery)
- Outstanding balance = package value minus successful payments; failed, reversed or cancelled payments never count; refunds, discounts and adjustments are applied when the sheets record them
- Overdue = balance above zero and due date before today (studio time zone); a payment with no due date is never overdue
- Money received this month is reported separately from booked value and expected payments

### 3.6 Delivery pipeline - must
- Stages: raw backup, photo selection by the client, editing, album design, client approval, printing, delivery
- "Which clients haven't sent their selection?", "Which albums have waited for approval over 2 weeks?", promised delivery dates at risk this week

### 3.7 Enquiries and quotations - must
- Enquiries with no quote yet, quotes needing a follow-up, enquiries for a given date

### 3.8 Daily briefing and reminders - must
- Morning briefing at a chosen time: upcoming shoots (every shoot on the next 2 dates that have one, shown as date, event, customer), payments due and overdue, deliveries near deadline. Approvals, clashes, unassigned shoots and quote follow-ups are left out of the briefing (owner decision 2026-12-16); approvals and unassigned shoots stay as reminders
- Desktop reminder cards (not spoken): new confirmed booking, shoot tomorrow, payment overdue, delivery approaching, approval pending, shoot with no crew
- Reminders run while the Mac is on (accepted trade-off)

### 3.9 Message drafts - must
- "Draft a polite payment reminder for Priya": copy-ready text the owner sends themselves. phOS never sends messages to clients on its own; the only messages phOS sends are the crew WhatsApp messages in 3.18 and the booking form link in 3.19, each as described there

### 3.10 Data-quality report - must
- Lists gaps that make answers unreliable: bookings with no phone, payments with no date, events with no venue, duplicate clients, unreadable amounts or dates

### 3.11 Use from Claude and ChatGPT - must
- Owners add phOS as a connector in Claude or ChatGPT and sign in with Google; the same read-only questions work there with the same numbers, including questions about any column of the folder's sheets
- Each connected AI app is listed in Settings and can be disconnected

### 3.12 Trust, privacy and control - must
- Activity log in the owner's Drive: connections, syncs, AI app requests, settings changes
- Touch ID lock option, lock after idle, sign out everywhere (revokes access on every Mac and AI app)
- Questions and answers are never saved: each opening of phOS (panel close or app quit) starts a fresh conversation; only the last briefing is kept, encrypted, for offline use; with the owner's consent an encrypted copy of the studio sheets is kept on this Mac for fast and offline answers (switch in Privacy & Security, removed with the switch, Disconnect and Remove all data); audio never stored
- Remove all phOS data from this Mac
- Privacy policy and terms before the first paying studio

### 3.13 Menu bar app and widget - must
- Menu bar icon next to the clock with Talk, Reload (sync now), Launch at Login, Settings, Quit
- Floating lens widget, shown by default, can be hidden
- Settings: General, Voice, Integrations, Privacy & Security, Account

### 3.14 Changing studio data - must (before the pilot, decided 2026-12-16)
- Add, edit and cancel any record by typing or voice: "Record ₹20,000 from Priya today", "Mark the Sharma album approved", "Change Ravi's phone to 98450 12345", "Cancel the Sharma booking"
- phOS shows what it will change (before and after); nothing is written until the owner taps Confirm on screen. It then writes to the Google Sheet in the owner's own format and words and logs it in the Activity sheet
- Cancel marks the record cancelled (bookings) or lost (enquiries); phOS never removes a row. Records that cannot be cancelled open in Google Sheets
- Only from the phOS Mac app; Claude and ChatGPT stay read-only

### 3.15 Plans, free trial and AI usage - must before the first paying studio (decided 2026-12-17)
- phOS supplies the AI. The owner never enters a Gemini, OpenRouter or any other AI key; the studio pays phOS, and AI usage is phOS's main revenue
- Low-priced plan: a small monthly fee with a fair-use number of questions included, plus top-up packs. The monthly fee also covers studios that mostly ask from Claude or ChatGPT, where phOS pays for no AI. Prices are set from the cost per question measured in the pilot
- Free trial: 3 days or a question cap, whichever ends first, on the same AI as paid plans (never a weaker or free model, so the trial shows the real product and studio data never goes to a provider that may train on it). Gemini Live is limited in the trial
- The owner sees usage in their own words, never "tokens": questions left, Live voice minutes left, renewal date, in Settings and in the talk panel when running low
- Warning at 20% left. phOS never stops in the middle of a conversation; at zero, questions that need no cloud AI keep working (Full Jarvis on-device answers, briefing, reminders), and the talk panel offers Top up
- Payment outside the App Store (the app ships as a DMG)

### 3.17 Drop anything on the lens - must (decided 2026-12-17)
- The owner drags a screenshot, photo or PDF onto the floating widget; phOS reads it and shows a proposed change with Confirm (same flow as 3.14), never a silent write
- A wedding invitation card becomes a booking with every event (date, timing, venue); a UPI or bank payment screenshot becomes "Record ₹20,000 from Priya on 16 Dec?"; a WhatsApp or Instagram enquiry screenshot becomes an enquiry with the date checked against the schedule
- Unclear text is asked about, never guessed; the file is read once and never stored
- This is reading documents, not judging photos; photo editing stays out of scope

### 3.18 WhatsApp for crew - must (decided 2026-12-17)
- Owner only, from the phOS Mac app (never over MCP). Messages go from a separate studio WhatsApp number linked once by QR code, not the owner's personal number and not the official Business API; the owner accepts the risk of WhatsApp banning that number
- The WhatsApp connection runs on phOS's own WhatsApp gateway (changed 2026-12-18), one session per studio; the owner links and unlinks it from the Mac app, and unlinking deletes the session. Messages go out only while the Mac is on (same trade-off as reminders)
- **Paid add-on (decided 2026-12-18):** WhatsApp is charged separately from the plan in 3.15, as a monthly add-on priced from the gateway cost per linked number plus margin. Before buying, the owner sees what it does, the price, and that WhatsApp may ban the studio number (an unofficial connection), and accepts that in writing with the refund rule. phOS sets up the studio's WhatsApp connection on request after purchase; the owner then links the number by QR in the app. Without the add-on, or after it lapses, nothing is sent; after a grace period the linked number is unlinked and its session deleted. The owner never sees a key, session id or gateway address
- **Assign tasks:** "Assign the Sharma wedding to Sundar" finds Sundar's phone on the studio's team tab (name, phone, role; recognised like the other tabs, decided 2026-12-18), shows the message and recipient, and sends only after the owner taps Send. The assignment is also written to the sheet through the 3.14 change flow. Two matching names get a question back; a missing phone number is asked for and offered to be saved to the sheet
- **Event-day reminders:** once switched on in Settings, each assigned crew member gets an automatic WhatsApp on the event day: event, client, call time, venue map link and the contact person on site
- **Shoot-day check-in:** at each crew member's call time phOS asks "Reached <venue>?"; the owner sees who has arrived ("3 of 4 at the Taj, Arjun not yet")
- **Replies:** crew can reply OK, Done or Reached; while the Mac is on it checks for replies every few minutes (decided 2026-12-18; nothing stored on phOS's side); phOS reads only replies to its own messages, recognises only those words, shows anything else to the owner as text and never acts on it (reply text is untrusted, like sheet text)
- Every message sent and reply read is logged in the Activity sheet

### 3.19 Booking details form - must (decided 2026-12-17)
- "Send the booking form to Priya" gives the client a link to a short phOS form: event names, dates, timings, venues, contact person, addresses
- The link is sent from the studio WhatsApp number after the owner taps Send (or copied by the owner)
- Answers are never written into the studio's records directly: phOS shows them to the owner as a proposed booking with Confirm (3.14 flow)
- The studio data in the answers is never readable by phOS's server: answers are encrypted in the client's browser to a key held on the owner's Mac and collected by the Mac (phOS holds no Google access when the client submits). Open: needs the owner's sign-off on keeping that ciphertext in Workers KV until collected

### 3.16 Later
- Google Calendar: add confirmed shoots automatically
- WhatsApp briefing and reminders on the phone
- Wake word "Hey phOS"
- Windows app (next platform after Mac)
- Staff-specific views

## 4. Out of Scope

| Item | Decided |
|---|---|
| Invoices and GST | 2026-12-15 |
| Sending messages to clients automatically (crew WhatsApp in 3.18 is the only automatic sending) | 2026-12-15, changed 2026-12-17 |
| Photo editing, or judging photo content (reading documents dropped on the lens is in, 3.17) | Blueprint, changed 2026-12-17 |
| Equipment tracking, staff salaries | 2026-12-15 |
| Payment collection | Blueprint |
| Uncontrolled two-way sync; phOS as master copy of studio data | 2026-12-15 |
| Languages other than English | 2026-12-15 (MVP) |
| iOS and Android apps | Blueprint |

## 5. Terminology

| Term | Meaning |
|---|---|
| Booking | A client's confirmed engagement with the studio; may contain several events |
| Event | One shoot day or session within a booking (for example wedding, reception) |
| Crew | Photographers, videographers, drone and candid operators assigned to an event |
| Package value | Agreed price of a booking; never "money received" |
| Milestone payment | A scheduled payment: advance, event day, delivery |
| Outstanding balance | Package value minus successful payments |
| Overdue | Outstanding balance with a due date in the past |
| Selection | The client's chosen photos for editing and the album |
| Delivery pipeline | Backup, selection, editing, album design, approval, printing, delivery |
| Enquiry | A potential client who asked about a date or package |
| Briefing | The morning summary |
| Activity log | The "Clicksy Activity" sheet in the owner's Drive |
