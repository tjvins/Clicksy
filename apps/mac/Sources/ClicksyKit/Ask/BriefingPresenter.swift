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
            list(result["todayShoots"], "Today's shoots", empty: "No shoots today", missing: "No schedule sheet mapped", line: shootLine),
            list(result["tomorrowShoots"], "Tomorrow's shoots", empty: "No shoots tomorrow", missing: "No schedule sheet mapped", line: shootLine),
            money(result["paymentsDueNext7Days"], "Payments due in 7 days", totalKey: "totalDue", listKey: "milestones",
                  empty: "Nothing due in the next 7 days", missing: "No payment milestones in your sheets", line: milestoneLine),
            money(result["overdue"], "Overdue payments", totalKey: "totalOverdue", listKey: "bookings",
                  empty: "No overdue payments", missing: "No payment records in your sheets", line: overdueLine),
            approvals(result["approvalWaits"]),
            list(result["deliveriesAtRisk"], "Deliveries at risk", empty: "No deliveries at risk", missing: "No delivery pipeline sheet mapped", line: deliveryLine),
            list(result["clashesNext7Days"], "Clashes and unstaffed shoots", empty: "No clashes in the next 7 days", missing: "No schedule sheet mapped", line: clashLine),
            list(result["quoteFollowUps"], "Quote follow-ups", empty: "No follow-ups due", missing: "No enquiries sheet mapped", line: followUpLine),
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

    private static func approvals(_ value: JSONValue?) -> BriefingDisplay.Section {
        let title = "Albums waiting for approval"
        guard let value, !value.isNull else { return .init(title: title, total: nil, lines: [], note: "No delivery pipeline sheet mapped") }
        let late = (value["overdue"]?.array ?? []).map { item in
            "\(name(item)) · waiting \(item["waitingDays"]?.paise.map(String.init) ?? "?") days"
        }
        let unknown = (value["unknownSince"]?.array ?? []).map { "\(name($0)) · since unknown" }
        let lines = late + unknown
        return .init(title: title, total: nil, lines: lines, note: lines.isEmpty ? "No albums waiting over 2 weeks" : nil)
    }

    static func shootLine(_ event: JSONValue) -> String {
        let crew = (event["crew"]?.array ?? []).compactMap { $0["crewName"]?.string }
        return [name(event), event["type"]?.string, event["start"]?.string, event["venue"]?.string,
                crew.isEmpty ? "no crew" : crew.joined(separator: ", ")].compactMap { $0 }.joined(separator: " · ")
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

    static func clashLine(_ clash: JSONValue) -> String {
        let date = clash["date"]?.string.map(displayDate) ?? ""
        switch clash["kind"]?.string {
        case "booking":
            let names = (clash["events"]?.array ?? []).map(name)
            return "\(date) · two bookings: \(names.joined(separator: ", "))"
        case "crew":
            return "\(date) · \(clash["crewName"]?.string ?? "crew") booked twice"
        default:
            return "\(date) · \(clash["event"].map(name) ?? "a shoot") has no crew"
        }
    }

    static func followUpLine(_ enquiry: JSONValue) -> String {
        [name(enquiry), enquiry["followUpDate"]?.string.map { "follow up \(displayDate($0))" }].compactMap { $0 }.joined(separator: " · ")
    }

    private static func name(_ item: JSONValue) -> String {
        item["clientName"]?.string ?? item["name"]?.string ?? "Unnamed"
    }
}
