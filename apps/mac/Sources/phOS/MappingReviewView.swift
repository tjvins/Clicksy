import phOSKit
import SwiftUI

/// DESIGN section 2 "Mapping review": suggested column per field, change, unmapped warning, confirm
struct MappingReviewView: View {
    @State var tabs: [TabReview]
    /// false: the AI could not read the sheets just now, and the choices below are only header matches
    let isRecognised: Bool
    let confirm: ([TabReview]) async throws -> Void
    let retry: () async -> Void
    let cancel: () -> Void
    @State private var isRetrying = false
    @State private var error: String?
    @State private var isSaving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Review your sheets").font(.system(size: 17, weight: .semibold))
                Text("phOS read what each sheet holds and what your words mean. Check it; nothing is saved until you confirm")
                    .font(.system(size: 12)).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 20).padding(.vertical, 14)
            if !isRecognised {
                HStack(spacing: 10) {
                    Banner(symbol: "exclamationmark.triangle.fill",
                           text: "phOS couldn't read your sheets automatically just now (the AI service was busy). Try again, or check each sheet below yourself")
                    Button(isRetrying ? "Reading…" : "Try again") {
                        Task { isRetrying = true; await retry(); isRetrying = false }
                    }
                    .disabled(isRetrying)
                }
                .padding(.horizontal, 20).padding(.bottom, 12)
            }
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let note = MappingReview.otherTabsNote(tabs) { Banner(symbol: "info.circle.fill", text: note) }
                    ForEach($tabs) { $tab in TabReviewCard(tab: $tab) }
                }
                .padding(20)
            }
            CardFooter(status: error) {
                Button("Cancel", action: cancel).keyboardShortcut(.cancelAction)
                Button(isSaving ? "Saving…" : "Confirm mapping") { Task { await save() } }
                    .buttonStyle(.borderedProminent).tint(Theme.accent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(isSaving)
            }
        }
        .frame(width: 720, height: 560)
    }

    private func save() async {
        isSaving = true
        defer { isSaving = false }
        do {
            try await confirm(tabs)
        } catch {
            self.error = String(describing: error)
        }
    }
}

private struct TabReviewCard: View {
    @Binding var tab: TabReview

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    // The spreadsheet's name leads: tab names are often just "Sheet1" in every file
                    Text(tab.spreadsheetTitle).font(.system(size: 13, weight: .semibold))
                    Text("Tab: \(tab.tab)").font(.system(size: 12)).foregroundStyle(.secondary)
                }
                Spacer()
                if tab.candidates.isEmpty {
                    // A tab with headers is still read as written for any question (M12)
                    Pill(text: tab.headerRow == nil ? "No header row found" : "Read as written")
                } else {
                    Picker("Holds", selection: Binding(get: { tab.entity }, set: { tab.choose(entity: $0) })) {
                        Text("Other (read as written)").tag(String?.none)
                        ForEach(tab.candidates, id: \.entity) { Text(entityLabel($0.entity)).tag(Optional($0.entity)) }
                    }
                    .frame(width: 200)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 10)
            .background(Theme.headerTint)
            if let candidate = tab.candidate {
                Divider()
                fieldRows(candidate)
            }
        }
        .background(Theme.card)
        .clipShape(RoundedRectangle(cornerRadius: 11))
        .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Theme.border))
    }

    private func fieldRows(_ candidate: EntityCandidate) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if !tab.unmappedRequired.isEmpty {
                Banner(symbol: "exclamationmark.triangle.fill",
                       text: "Choose a column for \(tab.unmappedRequired.map { ownerFieldLabel($0, entity: candidate.entity) }.joined(separator: ", "))")
            }
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
                ForEach(candidate.fields, id: \.field) { field in
                    GridRow {
                        Text(ownerFieldLabel(field.field, entity: candidate.entity) + (field.required ? " *" : "")).font(.system(size: 13))
                        Picker(ownerFieldLabel(field.field, entity: candidate.entity), selection: column(for: field.field)) {
                            Text("Not mapped").tag(String?.none)
                            ForEach(uniqueHeaders, id: \.self) { Text($0).tag(Optional($0)) }
                        }
                        .labelsHidden()
                        .frame(width: 240)
                    }
                }
                ForEach(statusFields(candidate), id: \.field) { field in
                    ForEach((tab.statusWords[field.field] ?? [:]).keys.sorted(), id: \.self) { word in
                        GridRow {
                            Text("\(ownerFieldLabel(field.field, entity: candidate.entity)) \u{201C}\(word.capitalized)\u{201D} means").font(.system(size: 13))
                            Picker(word, selection: meaning(of: word, for: field.field)) {
                                ForEach(field.meanings ?? [], id: \.self) { Text(meaningLabel($0)).tag($0) }
                            }
                            .labelsHidden()
                            .frame(width: 240)
                        }
                    }
                }
                if candidate.fields.contains(where: { $0.type == "date" }) {
                    GridRow {
                        Text("Dates are written as").font(.system(size: 13))
                        Picker("Date format", selection: $tab.dateFormat) {
                            ForEach(DateFormat.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                        }
                        .labelsHidden()
                        .frame(width: 240)
                    }
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
    }

    /// Status fields mapped to a column, whose words the owner can see and correct
    private func statusFields(_ candidate: EntityCandidate) -> [EntityCandidate.Field] {
        candidate.fields.filter { $0.type == "status" && tab.columns[$0.field] != nil }
    }

    private func meaning(of word: String, for field: String) -> Binding<String> {
        Binding(get: { tab.statusWords[field]?[word] ?? "" }, set: { tab.setMeaning($0, of: word, for: field) })
    }

    /// A header written twice is listed once; mapping it makes the Worker ask for a remap, since the column is ambiguous
    private var uniqueHeaders: [String] {
        var seen = Set<String>()
        return tab.headers.filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    private func column(for field: String) -> Binding<String?> {
        Binding(get: { tab.columns[field] }, set: { tab.setColumn($0, for: field) })
    }
}

func entityLabel(_ entity: String) -> String {
    ["Client": "Clients", "Booking": "Bookings", "Event": "Shoot schedule", "TeamMember": "Team list (names and phones)", "CrewAssignment": "Crew assignments", "Payment": "Payments from clients",
     "PaymentMilestone": "Instalments due", "Project": "Editing and delivery", "Enquiry": "Enquiries", "Task": "To-do list"][entity] ?? entity
}

/// The left-hand labels in the owner's words, not phOS's field names
func ownerFieldLabel(_ field: String, entity: String) -> String {
    let common = ["clientName": "Client's name", "bookingRef": "Booking number", "status": "Status", "phone": "Phone", "email": "Email",
                  "venue": "Venue", "start": "Start time", "end": "End time", "eventType": "Event type", "eventDate": "Event date",
                  "photographer": "Photographer", "videographer": "Videographer", "crewNames": "Other crew"]
    let byEntity: [String: [String: String]] = [
        "Booking": ["packageValue": "Total amount", "amountPaid": "Paid so far (advance)", "balanceDue": "Balance still due", "status": "Booking status"],
        "Payment": ["amount": "Amount received", "date": "Date received", "method": "Paid by (UPI, cash…)", "reference": "Transaction number", "status": "Payment status"],
        "PaymentMilestone": ["name": "Instalment name", "amount": "Instalment amount", "dueDate": "Due date"],
        "Client": ["name": "Client's name", "externalRef": "Client ID"],
        "Event": ["type": "Event type", "date": "Shoot date"],
        "TeamMember": ["name": "Team member", "phone": "WhatsApp number", "role": "Role"],
        "CrewAssignment": ["eventDate": "Shoot date", "crewName": "Crew member", "role": "Role", "callTime": "Reporting time"],
        "Project": ["shootDate": "Shoot date", "backup": "Backup", "selection": "Photo selection", "editing": "Editing", "albumDesign": "Album design",
                    "approval": "Client approval", "printing": "Printing", "delivery": "Delivery", "approvalSentDate": "Sent for approval on",
                    "promisedDate": "Promised delivery date", "deliveredDate": "Delivered on"],
        "Enquiry": ["name": "Name", "askedDate": "Enquiry date", "status": "Enquiry status", "quoteAmount": "Quote or budget", "followUpDate": "Follow-up date"],
        "Task": ["title": "Task", "dueDate": "Due date"],
    ]
    return byEntity[entity]?[field] ?? common[field] ?? fieldLabel(field)
}

/// What a status meaning is called on screen, in the owner's terms
func meaningLabel(_ meaning: String) -> String {
    ["received": "Money received", "pending": "Not received yet", "failed": "Failed", "reversed": "Reversed", "refunded": "Refunded",
     "confirmed": "Confirmed, going ahead", "tentative": "Not confirmed yet", "cancelled": "Cancelled", "completed": "Completed",
     "new": "New enquiry", "quoted": "Quote sent", "following_up": "Following up", "won": "Booked", "lost": "Lost",
     "not_started": "Not started", "in_progress": "In progress", "waiting_approval": "Waiting for client", "done": "Done",
     "open": "To do"][meaning] ?? meaning
}

/// camelCase field names as sentence case words: "packageValue" -> "Package value"
func fieldLabel(_ field: String) -> String {
    let words = field.replacing(/([a-z])([A-Z])/) { "\($0.1) \($0.2.lowercased())" }
    return words.prefix(1).uppercased() + words.dropFirst()
}
