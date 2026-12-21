# phOS - Design

UI only. Reference mockup (clickable): https://claude.ai/artifact/3mUSoGUgPAu3CrG6npQzQy

phOS is a native SwiftUI app, so it follows macOS conventions (system font, system controls, light and dark appearance). Tailwind does not apply to native Swift UI; any future web surface (Picker page, privacy pages) uses Tailwind

## 1. Tokens

| Token | Light | Use |
|---|---|---|
| `accent` | #4F46E5 | Primary buttons, selected tab, switches on, user bubble |
| `accentSoft` | #EEF0FF (text #3730A3) | Info pills, selected card tint |
| `text` | #1D1D1F | Body text |
| `textMuted` | #5F6368 | Descriptions, labels (passes 4.5:1 on white) |
| `border` | #E3E3E8 | Cards, inputs |
| `divider` | #EFEFF2 | Rows inside cards |
| `headerTint` | #FAFAFB | Card header rows and footers |
| `success` | #ECFDF5 / #047857 | Connected pill |
| `warning` | #FFFBEB / #92400E | Waiting, at risk |
| `danger` | #B91C1C, border #FCA5A5 | Disconnect, clear, remove |
| `neutralPill` | #F2F2F5 / #48484A | Not connected, coming soon |

- Dark appearance uses macOS semantic colours with the same accent; every pairing checked at 4.5:1
- Type: system font (SF Pro). Window title 13 semibold, page title 17 semibold, card title 13 semibold, body 13, captions 12, pills 11 semibold
- Radii: cards 10-12, buttons and inputs 6-7, pills fully round, widget circular
- Spacing: card rows 10 x 16, card gaps 14, settings content padding 18-24

**Artwork:** [assets/widget.png](../assets/widget.png) is for the app icon, floating widget and Account header only. The menu bar uses a monochrome template icon (lens outline with mic) drawn at 18 px

## 2. Components

| Component | States |
|---|---|
| Menu bar icon | Idle, listening (filled), syncing, attention dot |
| Menu bar menu | Header (logo, phOS, sync status dot and text), Talk ⌥Space, Reload (sync Google data), Launch at Login check, Settings… ⌘,, Quit ⌘Q |
| Floating widget | Idle, listening, thinking, speaking, answer ready, error, something waiting; hideable; motion in [section 3](#floating-widget-motion) |
| Talk panel | Listening, thinking, answering with cards, error with retry; mode pill; Stop; transcript always visible; closing the panel clears the conversation, any error and the typed text |
| Answer card | Title, figures, source line with the update time ("From your Bookings sheet, updated 10:42"); when the data is over 24 h old an amber "Data may be out of date" line with Reload; data warnings are not shown on cards or the briefing (owner decision 2026-12-16), the AI still receives them |
| Document drop (M14) | One photo, screenshot (PNG, JPEG, HEIC, WebP) or PDF up to 10 MB dropped on the lens or the talk panel. Lens: a full accent ring round the glass and a 5% grow while a file is over it; the thinking spinner while reading (VoiceOver "reading a document"). Panel: dashed accent border with "Drop to read / Invitation, payment screenshot or enquiry"; status line "Reading the document…". The owner's line reads "Read <file name>"; phOS answers "This looks like an invitation. phOS found 3 changes to review, one at a time.", then one line per date ("14 Feb 2027 is free", "… already has Meera's Wedding") and any questions. The first proposal opens in the confirmation card; after Saved (1.2 s) or Cancel the next shows under "Next: <summary>. Tap Confirm to save." A new question drops the rest. Refusals in plain words: "phOS reads photos, screenshots and PDFs only, so <name> was not read", "<name> is over 10 MB…", "phOS couldn't open <name>…", "Drop one document at a time"; offline uses the usual banner, with no Retry (the file is dropped again) |
| Confirmation card | Under the answer that proposed a change (typed, Hybrid, Gemini Live, Full Jarvis via HANDOFF). Tinted header: icon, title in plain words ("Record a payment", "Add an enquiry", "Change a row", "Cancel booking"), spreadsheet and tab with "row N" or "new row", Saved pill once written. Body: left-aligned table Field, Before (struck through), After; a new row shows Field, Value only; blanks read "(blank)"; warnings with a triangle icon. Footer: Confirm (only primary action), Cancel, "Nothing is saved until you confirm". States: review; saving (both buttons disabled, spinner, "Saving to Google Sheets…"); Saved (green footer "Saved in row N", Open in Google Sheets at that row; "Saved, but check the row in Google Sheets: …" when the re-read differs; "This change was already saved"); row changed (banner "This row changed in Google Sheets since I read it. Check the new details and confirm again" over the fresh table); offline (banner "Changes need internet. Nothing was saved", Confirm again); other failure ("Nothing was saved. <reason>"); refused after a row change (message with match buttons or Open in Google Sheets). Cancel removes the card and adds "Okay, nothing was saved."; a new question or closing the panel drops it; with App lock on, Confirm asks for Touch ID. Voice reads the summary and "Tap Confirm to save"; spoken words never confirm |
| Change refusal | Under the AI's own words: one button per match when several records match (the choice is asked as the next question), or Open in Google Sheets at the row of a record phOS cannot cancel |
| Settings window | Toolbar tabs: General, Voice, Integrations, Usage, Subscription, Privacy & Security, Account (Usage and Subscription from M19, M20) |
| Privacy & Security tab | App lock card (Require Touch ID switch, Lock after idle select) and a read-only Conversations card ("Each time you open phOS it starts fresh") side by side; Access and data card: activity log Open in Google Sheets, Sign out everywhere and Remove from this Mac (both destructive, confirmed in a dialog), result banner; Fast answers card (switch "Keep an encrypted copy of my studio data on this Mac for fast and offline answers", "Copy on this Mac" row with its update time or progress and Reload; turning it off deletes the copy) |
| Usage tab | M19, PRD 3.15. Two-column card grid. This month card: Questions bar "42 of 75" with "30 asked · 6 drops (12)", Live voice bar "6 of 10 min", "Resets 20 Jan, in 9 days"; bars accent, amber from 80% used, red when empty. Extra from packs card: questions and Live minutes left from packs, "Used after the monthly allowance, kept while your plan is active", Recharge (opens Subscription). Last 30 days card: daily bars for questions, drops and Live minutes. Free, not counted card: morning briefings, reminders, Claude / ChatGPT questions this month. States: team account ("Team account · no limits", usage counts without bars against a limit, no Recharge); trial ("Free trial · 2 days left", bars out of 20 questions and 5 min); grace (amber banner "Your plan ended on 20 Dec. 5 questions and 5 voice minutes until 23 Dec", bars out of the grace amounts, Renew); used up (red banner "This month's 75 questions are used. Recharge or wait for 20 Jan"); plan ended (bars greyed, "Plan ended 20 Dec"); offline (last figures, "Updated 10:42", Refresh); loading (placeholder bars in the same layout). Never shows tokens |
| Subscription tab | M20, PRD 3.15. Your plan card: "phOS Yearly · ₹4,999" with Active pill, "75 questions + 10 Live min every month", renewal date with days left, Renew (only in the last 30 days or after the end). Add-ons card: WhatsApp for crew with status pill and renewal date, Buy or Renew, "Manage in Integrations". Recharge card: rows Questions (₹99 · 30, ₹199 · 70), Voice (₹99 · 10 min, ₹199 · 20 min, ₹499 · 60 min), Season (₹499 · 150 questions + 20 min); "Packs stay while your plan is active · Pay by UPI". Payments card: left-aligned table Date, What, Amount, Invoice (Download). Buying opens the Razorpay page in the browser; the tab shows "Waiting for payment…" and updates when it is confirmed. States: team account (only a card "Team account, provided by phOS" with the end date if any; no plan, packs or Buy); trial (Buy yearly plan ₹4,999 is the only primary action, packs hidden); plan ended (banner "Renew to keep asking"); offline (buying disabled, "Needs internet"); loading (placeholder cards) |
| Talk panel billing notices | M19. One 20% warning a day ("12 questions left this month · Recharge"); used up (reply area: reason and Recharge, never mid-answer); grace ("4 of 5 grace questions left · Renew", "3 of 5 grace minutes left · Renew"); Live minutes used up ("Your Live minutes are used. Switching to normal voice", said and shown); ended ("Renew to keep using phOS", Renew as the only action) |
| Operator Console | T13, PRD 3.20. Web page on its own host, operator only, same tokens and type as the Mac app (light and dark). Left nav (w-48): Plan and rules, Packs, Trial and grace, Razorpay, Studios, Team, Audit log, Reconcile. Plan and rules starts with a Billing enforcement card (Switch; when off, an amber banner on every console page "Billing enforcement is off since 20 Dec: nobody is limited"). Each settings page is a bordered card grid with labelled fields (limits as hints), footer row with Review changes; review dialog shows a left-aligned Field, Current, New table and a CONFIRM text field before Save. Razorpay card: write-only fields showing "Set · ends 4f2a" and Replace. Studios: search by email, then a detail page (plan card, usage bars as in the Usage tab, payments table, actions Grant or extend, Add pack, Record refund, Suspend, and a Billing switch with optional end date, each confirmed). Team: Add team member (email, optional end date), table Email, Since, Ends, Questions, Live min, AI cost this month (left-aligned), cost alert amount field; a pending row shows "Not signed in yet". Audit log: table Time, Who, What, Old, New, IP with Restore this version on config rows. States: loading skeletons, empty search, error with correlation id, signed-out page |
| Account tab | Google account card (email, Signed in pill, Sign out of this Mac) or Not signed in; Help card (Report a problem: Save report…, error count; Version) |
| Settings card | Tinted header row, switch rows, select rows, button rows |
| Switch | On, off, disabled, focus ring |
| Voice mode card | Selected (2 px accent border, tint), unselected, focus, unavailable (badge "Preparing" or "Not available") |
| Reading voice card | Voice tab, under Voice mode: Voice select (Automatic, then voices grouped by Indian, British, American English; detail names the Automatic voice) with Play sample, Speed segmented control (Relaxed, Normal, Quick), tinted footer pointing to Premium voices with Open System Settings; changing the voice plays the sample |
| Integration card | Not connected (3-step guide), waiting for sign-in, connected (account, access, last sync, file list, Add files, Sync now, Disconnect), error |
| WhatsApp card | Integrations tab (M15). Not bought: what it does (crew assignments, event-day reminders, check-ins), yearly price, ban-risk note, Add WhatsApp (opens the Subscription tab purchase) (only primary action). Not set up (M21): one form card, fields Studio WhatsApp number ("+91 98765 43210") and Connection ID only, each with helper text saying phOS sent it; the connection key stays in the Worker (WHATSAPP_DEMO_KEY), never on screen; pasted spaces trimmed; capability list beside the form; footer "No connection details yet? Ask phOS to set up WhatsApp for your studio" and Save and connect (only primary). Save checks the details: Checking the details with phOS…, then a wrong field shows its own message under it (number does not match the connection, ID not found, key does not match). Could not check: Try again and Change details. Linked to another phone: Wrong number pill, "Ask phOS to link the studio number to this connection, then tap Refresh", Refresh and Change details. Set up, not linked: "Ask phOS to link the studio number to this connection, then tap Refresh", Change details and Refresh (phOS never links from the app; linking is done in the gateway dashboard). Linked: number, status pill (Connected, Phone offline, Logged out), Send test (to the studio number itself, result shown in the row), Disconnect (destructive, confirmed: forgets the details on this Mac only; never logs the number out of the gateway, the phone stays linked). Automation rows: Event-day reminders switch with time select, Check-in at call time switch, daily sending limit shown read-only. Last messages: sent, replies, and failed or missed ones with the reason. Lapsed: banner "WhatsApp is paused. Renew to send again" with Renew. Never shows a key, session id or gateway address |
| AI app connector card | Connector URL with Copy; Claude and ChatGPT rows: connected / not connected |
| Setup checklist | Each step pending, done, failed; the "Choose fast answers" step offers Keep a copy or Not now |
| Mapping review | One card per spreadsheet (its name first, then the tab); what it holds, preselected from recognition, or "Other (read as written)" (pill "Read as written" when no record kind fits; still answered from, M12; a banner names any past the 20th); column per field; each of the owner's status words with what it means (a dropdown in plain words, e.g. "Pending" means "Not confirmed yet"); unmapped warning; confirm |
| Reminder card | macOS notification with action button |

## 3. Layout and Navigation

- Menu bar dropdown 300 px wide under the icon
- Floating widget 112 px, 24 px from the edges, bottom-right by default; dragged, it snaps to the nearest corner of the display it is dropped on and remembers both the corner and the display (the main display when that one is disconnected); the talk panel 340 px opens beside it on the screen side (above a bottom corner, below a top corner)

### Floating widget motion

The widget is a camera lens and moves like one (owner decision 2026-12-16). Iris blades and the ring glow are drawn in SwiftUI over [assets/widget.png](../assets/widget.png); the artwork itself is never redrawn

| When | Motion |
|---|---|
| Appears | Iris opens from closed, 0.4 s |
| Idle | One move every 5 s (the first 3-5 s after the widget shows), dealt from a shuffled deck so none repeats until all seven have run (owner decision 2026-12-16; nothing runs between moves): **autofocus hunt** (the iris blades turn 22 degrees one way and 10 back while the glass blurs, then snap sharp and four focus brackets flash twice), **glint** (a slanted streak of light crosses the glass and ends in a small flare), **zoom pull** (the glass zooms in 10% while the blades turn, then back), **aperture breathing** (the iris closes a little and opens while the mic glows), **wink** (one eye, either side, shuts and springs open), **sparkle** (three small stars twinkle in turn just outside the neon ring), **sound wave** (three rings spread out from the mic and fade). Only the blades and glass turn; the artwork's lettering never rotates. While idle the mic is covered by two small white eyes that blink once every 2 s (skipped while a wink holds one shut) (owner decision 2026-12-16); the mic shows again while listening, thinking, speaking or on error |
| Watching | While idle and on screen, the mic pupil, the eyes and its shine lean up to 2.5 pt toward the pointer (fully once it is 250 pt away), like an eye following you; mouse-moved monitors only, no Accessibility permission, stopped while the widget is hidden, covered or the display sleeps |
| Hover | Scales to 105%, ring brighter and turning slowly; tooltip "Talk to phOS" |
| Click | Shutter: presses to 92% and springs back, iris snaps shut and open, short white flash; soft shutter click sound (Voice tab switch "Shutter sound", on by default), 60 ms, made in code from two decaying noise bursts so there is no sound file to license; listening starts only after the click ends, and there is no click while phOS speaks |
| Listening | Iris opens wider with the owner's voice level (replaces the voice bars) |
| Thinking | A bright spot travels round the neon ring (replaces the spinner) |
| Speaking | Green ring glow breathes (0.6 s in, 0.6 s out) while phOS speaks; the voice providers expose no output level, so it does not follow the voice itself (decided while building M11) |
| Answer ready | One shutter click and flash, no sound |
| Error | Short side-to-side shake, red ring |
| Something waiting | A red dot over the artwork's bottom dot blinks like a recording light from the moment a reminder or the briefing card is posted while the talk panel is closed, until the owner opens Talk or the briefing |
| Dragging | Tilts slightly toward the drag direction; snaps to a corner on release |

- macOS Reduce Motion: no scaling, shake, tilt, rotation, idle moves or pointer watching; states show as a still ring colour and the dot stays lit without blinking
- Hidden widget or a hidden screen runs no animation
- Settings window opens at 920 x 540 (min 760 x 420), resizable, titled by the selected tab, toolbar tabs centred; cards fill the width (no fixed width caps); two-column card grids where rows are short; Integrations puts the Setup steps in a 260 pt side panel beside the Drive card
- First run: welcome, then Connect Google Drive, choose the studio folder (phOS reads it by itself), first question; microphone permission is asked at the first Talk, not during setup

## 4. Copy Rules

- Plain, short, studio words from [PRD.md section 5](PRD.md#5-terminology): booking, event, crew, selection, album, milestone
- Amounts in Indian format: ₹3,45,000; spoken as lakh and thousand
- Never call package value "received"; say "booked" and "received" distinctly
- Missing data: "No payment records found in your Payments sheet", never "₹0 pending"
- Always name the source: "From your Bookings sheet, updated 10:42"
- Ambiguity: ask ("Do you mean Arun Kumar or Arun Raj?")
- Errors say what happened and what to do: "Your Payments sheet's columns changed. Review mapping"
- No em dashes; sentence case labels

## 5. Loading and Errors

- Talk panel shows "Listening…" then "Checking your Bookings sheet…" with the sheet name, never a bare spinner
- Settings sections load with skeleton rows matching the final layout
- Each integration and section fails on its own with a retry; one failing sheet never blanks the others
- Offline: show the last cached answer or briefing with its time and an "Offline" pill
- Service or AI unavailable: "phOS can't reach its service right now. Your data is safe in Google Sheets. Retry"
