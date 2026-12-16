import Foundation

/// The morning briefing as sections (PRD 3.8). A section the sheets hold no records for says so; it is never "none"
public struct BriefingDisplay: Sendable, Equatable {
    public struct Section: Sendable, Equatable {
        public let title: String
        public let total: String?
        public let lines: [String]
        /// Set when the section has no records at all, or nothing in it today
        public let note: String?
    }

    public let date: String?
    public let sections: [Section]

    /// Lines a spoken briefing reads out: titles with totals or counts, skipping sections with nothing to say
    public var spokenSummary: String {
        sections.compactMap { section -> String? in
            guard section.note == nil else { return nil }
            let count = section.lines.count
            return "\(section.title): \(section.total ?? "\(count) item\(count == 1 ? "" : "s")")"
        }.joined(separator: ". ")
    }
}

public enum BriefingPresenter {
    public static func present(_ result: JSONValue) -> BriefingDisplay {
        BriefingDisplay(date: result["date"]?.string.map(displayDate), sections: [
            list(result["upcomingShoots"], "Upcoming shoots", empty: "No upcoming shoots", missing: "No schedule sheet mapped", line: shootLine),
            money(result["paymentsDueNext7Days"], "Payments due in 7 days", totalKey: "totalDue", listKey: "milestones",
                  empty: "Nothing due in the next 7 days", missing: "No payment milestones in your sheets", line: milestoneLine),
            money(result["overdue"], "Overdue payments", totalKey: "totalOverdue", listKey: "bookings",
                  empty: "No overdue payments", missing: "No payment records in your sheets", line: overdueLine),
            list(result["deliveriesAtRisk"], "Deliveries at risk", empty: "No deliveries at risk", missing: "No delivery pipeline sheet mapped", line: deliveryLine),
        ])
    }

    private static func list(_ value: JSONValue?, _ title: String, empty: String, missing: String, line: (JSONValue) -> String) -> BriefingDisplay.Section {
        guard let items = value?.array else { return .init(title: title, total: nil, lines: [], note: missing) }
        return .init(title: title, total: nil, lines: items.map(line), note: items.isEmpty ? empty : nil)
    }

    private static func money(_ value: JSONValue?, _ title: String, totalKey: String, listKey: String, empty: String, missing: String,
                              line: (JSONValue) -> String) -> BriefingDisplay.Section {
        guard let value, !value.isNull else { return .init(title: title, total: nil, lines: [], note: missing) }
        let items = value[listKey]?.array ?? []
        let total = value[totalKey]?.paise.map { Rupees.format(paise: $0) }
        return .init(title: title, total: items.isEmpty ? nil : total, lines: items.map(line), note: items.isEmpty ? empty : nil)
    }

    /// Date, event, customer: a shoot from a job tracker has no event type, so that part is left out. A shoot not yet
    /// confirmed says so, since the owner plans for it differently
    static func shootLine(_ event: JSONValue) -> String {
        let tentative = event["bookingStatus"]?.string == "tentative" ? "tentative" : nil
        return [event["date"]?.string.map(displayDate), event["type"]?.string, name(event), tentative].compactMap { $0 }.joined(separator: " · ")
    }

    static func milestoneLine(_ item: JSONValue) -> String {
        [name(item), item["name"]?.string, item["unpaid"]?.paise.map { Rupees.format(paise: $0) },
         item["dueDate"]?.string.map { "due \(displayDate($0))" }].compactMap { $0 }.joined(separator: " · ")
    }

    static func overdueLine(_ item: JSONValue) -> String {
        [name(item), item["overdue"]?.paise.map { "\(Rupees.format(paise: $0)) overdue" }].compactMap { $0 }.joined(separator: " · ")
    }

    static func deliveryLine(_ item: JSONValue) -> String {
        let promised = item["promisedDate"]?.string.map(displayDate) ?? "?"
        return "\(name(item)) · \(item["isLate"]?.bool == true ? "late, promised \(promised)" : "promised \(promised)")"
    }

    private static func name(_ item: JSONValue) -> String {
        item["clientName"]?.string ?? item["name"]?.string ?? "Unnamed"
    }
}
