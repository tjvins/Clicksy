import ClicksyKit
import SwiftUI

/// DESIGN section 2 "Mapping review": suggested column per field, change, unmapped warning, confirm
struct MappingReviewView: View {
    @State var tabs: [TabReview]
    let confirm: ([TabReview]) async throws -> Void
    let cancel: () -> Void
    @State private var error: String?
    @State private var isSaving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Review your sheets").font(.system(size: 17, weight: .semibold))
                Text("Clicksy guessed what each tab holds. Check the columns; nothing is saved until you confirm")
                    .font(.system(size: 12)).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 20).padding(.vertical, 14)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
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
                    Text(tab.tab).font(.system(size: 13, weight: .semibold))
                    Text(tab.spreadsheetTitle).font(.system(size: 12)).foregroundStyle(.secondary)
                }
                Spacer()
                if tab.candidates.isEmpty {
                    Pill(text: tab.headerRow == nil ? "No header row found" : "Not recognised")
                } else {
                    Picker("Holds", selection: Binding(get: { tab.entity }, set: { tab.choose(entity: $0) })) {
                        Text("Don't use").tag(String?.none)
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
                       text: "Choose a column for \(tab.unmappedRequired.map(fieldLabel).joined(separator: ", "))")
            }
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
                ForEach(candidate.fields, id: \.field) { field in
                    GridRow {
                        Text(fieldLabel(field.field) + (field.required ? " *" : "")).font(.system(size: 13))
                        Picker(fieldLabel(field.field), selection: column(for: field.field)) {
                            Text("Not mapped").tag(String?.none)
                            ForEach(uniqueHeaders, id: \.self) { Text($0).tag(Optional($0)) }
                        }
                        .labelsHidden()
                        .frame(width: 240)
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

    /// A header written twice is listed once; mapping it makes the Worker ask for a remap, since the column is ambiguous
    private var uniqueHeaders: [String] {
        var seen = Set<String>()
        return tab.headers.filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    private func column(for field: String) -> Binding<String?> {
        Binding(get: { tab.columns[field] }, set: { tab.columns[field] = $0 })
    }
}

func entityLabel(_ entity: String) -> String {
    ["Client": "Clients", "Booking": "Bookings", "Event": "Events", "CrewAssignment": "Crew", "Payment": "Payments",
     "PaymentMilestone": "Payment milestones", "Project": "Delivery pipeline", "Enquiry": "Enquiries", "Task": "Tasks"][entity] ?? entity
}

/// camelCase field names as sentence case words: "packageValue" -> "Package value"
func fieldLabel(_ field: String) -> String {
    let words = field.replacing(/([a-z])([A-Z])/) { "\($0.1) \($0.2.lowercased())" }
    return words.prefix(1).uppercased() + words.dropFirst()
}
