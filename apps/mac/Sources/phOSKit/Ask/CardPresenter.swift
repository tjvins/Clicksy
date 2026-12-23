import Foundation

/// What an answer card shows (DESIGN section 2): title, figures, items and source, or the question back. Data warnings are not shown (owner decision 2026-12-16); the AI still gets them
public struct CardDisplay: Sendable, Equatable {
    public struct Figure: Sendable, Equatable {
        public let label: String
        public let value: String
    }

    public let title: String
    public let message: String?
    public let figures: [Figure]
    public let items: [String]
    public let moreCount: Int
    /// Names to choose between when the result is ambiguous; each becomes a button
    public let choices: [String]
    public let draft: String?
    /// A crew WhatsApp message the owner can send with one tap (PRD 3.18)
    public var crewMessage: CrewMessageDraft? = nil
    /// A crew message that could not be written for want of a number: the card asks for it inline (M22)
    public var missingNumber: MissingCrewNumber? = nil
    public let sourceTabs: [String]
    public let needsRemap: Bool
}

public struct CrewMessageDraft: Sendable, Equatable {
    public let name: String
    /// Digits only, country code first
    public let number: String
    public let text: String
}

public struct MissingCrewNumber: Sendable, Equatable {
    public let name: String
    /// The shoot the owner asked about, so the message is written again for it once the number is saved
    public let clientName: String?
    public let date: String?

    /// `draftCrewMessage`'s input for the same message again
    public var draftInput: [String: JSONValue] {
        var input: [String: JSONValue] = ["crewName": .string(name)]
        if let clientName { input["clientName"] = .string(clientName) }
        if let date { input["date"] = .string(date) }
        return input
    }
}

public enum CardPresenter {
    static let maxItems = 6

    public static func present(_ card: AnswerCard) -> CardDisplay {
        let result = card.result
        let kind = result["kind"]?.string ?? "ok"
        let tabs = Array(Set(card.source.map(\.label))).sorted()
        if QueryCards.isGeneral(card.tool) { return QueryCards.display(card, tabs: tabs) }
        let figures = topLevelFigures(result)
        let list = firstList(result)
        let items = list.prefix(maxItems).map(describeItem).filter { !$0.isEmpty }
        return CardDisplay(
            title: title(for: card.tool),
            message: message(kind: kind, result: result, tabs: tabs) ?? emptyMessage(card.tool, kind: kind, result: result, figures: figures),
            figures: kind == "ok" || kind == "found" ? figures : [],
            items: kind == "ambiguous" ? [] : items,
            moreCount: kind == "ambiguous" ? 0 : max(0, list.count - maxItems),
            choices: kind == "ambiguous" ? (result["matches"]?.array ?? []).compactMap { $0.string ?? choiceLabel($0) } : [],
            draft: kind == "draft" ? result["text"]?.string : nil,
            crewMessage: kind == "crew_message" ? crewMessage(result) : nil,
            missingNumber: card.tool == "draftCrewMessage" ? missingNumber(kind: kind, result) : nil,
            sourceTabs: tabs,
            needsRemap: kind == "needs_remap")
    }

    static func missingNumber(kind: String, _ result: JSONValue) -> MissingCrewNumber? {
        guard kind == "no_phone" || kind == "not_on_team", let name = result["name"]?.string ?? result["query"]?.string else { return nil }
        return MissingCrewNumber(name: name, clientName: result["asked"]?["clientName"]?.string, date: result["asked"]?["date"]?.string)
    }

    static func crewMessage(_ result: JSONValue) -> CrewMessageDraft? {
        guard let name = result["recipient"]?["name"]?.string, let number = result["recipient"]?["number"]?.string,
              let text = result["text"]?.string else { return nil }
        return CrewMessageDraft(name: name, number: number, text: text)
    }

    /// An answer whose lists are all empty says so in words, so the card is never a bare title
    static func emptyMessage(_ tool: String, kind: String, result: JSONValue, figures: [CardDisplay.Figure]) -> String? {
        guard kind == "ok", figures.isEmpty, case .object(let fields) = result else { return nil }
        let lists = fields.values.compactMap(\.array)
        guard !lists.isEmpty, lists.allSatisfy(\.isEmpty) else { return nil }
        return ["getTodaySchedule": "No shoots today", "getUpcomingBookings": "No shoots in this period",
                "getCrewSchedule": "No shoots for this crew member", "getClashes": "No clashes",
                "getPendingPayments": "Nobody owes anything", "getOverduePayments": "Nothing is overdue",
                "getMilestonesDue": "No payments due in this period", "getPendingDeliveries": "No deliveries pending",
                "getEnquiries": "No enquiries", "getQuoteFollowups": "No follow-ups due"][tool] ?? "Nothing to show"
    }

    /// DESIGN section 4: missing data is named as missing, never shown as zero
    static func message(kind: String, result: JSONValue, tabs: [String]) -> String? {
        let sheet = tabs.isEmpty ? "your sheets" : "your \(tabs.joined(separator: ", ")) sheet\(tabs.count > 1 ? "s" : "")"
        switch kind {
        case "no_records": return "No records found in \(sheet)"
        case "not_found": return "No match found in \(sheet)"
        case "ambiguous": return "More than one match. Which one do you mean?"
        case "needs_remap":
            let changed = tabsNeedingRemap(in: result)
            return "The columns in \(changed.isEmpty ? "a sheet" : changed.joined(separator: ", ")) changed. phOS is reading it again, so ask again in a minute"
        case "nothing_to_send": return result["reason"]?.string ?? "Nothing to send"
        case "no_phone": return "\(result["name"]?.string ?? "This person") has no WhatsApp number on your team list. Add it below, then send"
        case "not_on_team": return "\(result["query"]?.string ?? "That person") isn't on your team list yet. Add their WhatsApp number below, then send"
        case "inactive": return "\(result["name"]?.string ?? "This person") is marked inactive on your team list, so phOS won't message them. Make them active in Settings > Team first"
        case "no_shoot": return "No upcoming shoot found for \(result["clientName"]?.string ?? result["crewName"]?.string ?? "them")"
        default: return nil
        }
    }

    static func title(for tool: String) -> String {
        let titles = [
            "getTodaySchedule": "Today's shoots", "getUpcomingBookings": "Upcoming bookings", "getBookingDetails": "Booking",
            "checkAvailability": "Availability", "getCrewSchedule": "Crew schedule", "getClashes": "Clashes",
            "searchClient": "Client search", "getClientDetails": "Client", "getPendingPayments": "Pending payments",
            "getOverduePayments": "Overdue payments", "getMilestonesDue": "Payments due", "getMonthlyCollections": "Collections",
            "getDeliveryPipeline": "Delivery pipeline", "getPendingDeliveries": "Pending deliveries", "getEnquiries": "Enquiries",
            "getQuoteFollowups": "Quote follow-ups", "getDailyBriefing": "Briefing", "draftMessage": "Message draft", "draftCrewMessage": "WhatsApp to crew",
            "getDataQualityReport": "Data quality",
        ]
        return titles[tool] ?? tool
    }

    static func topLevelFigures(_ result: JSONValue) -> [CardDisplay.Figure] {
        guard case .object(let fields) = result else { return [] }
        return fields.keys.sorted().compactMap { key in
            guard Rupees.moneyFields.contains(key), let paise = fields[key]?.paise else { return nil }
            return CardDisplay.Figure(label: label(key), value: Rupees.format(paise: paise))
        } + fields.keys.sorted().compactMap { key in
            guard key.hasSuffix("Count"), let count = fields[key]?.paise else { return nil }
            return CardDisplay.Figure(label: label(key), value: String(count))
        }
    }

    /// The first list in the result, ordered by key so the same result always shows the same list
    static func firstList(_ result: JSONValue) -> [JSONValue] {
        if let array = result.array { return array }
        guard case .object(let fields) = result else { return [] }
        let preferred = ["bookings", "events", "milestones", "payments", "clients", "projects", "enquiries", "assignments", "clashes", "items", "tabs"]
        for key in preferred + fields.keys.sorted() where key != "matches" {
            if let array = fields[key]?.array, !array.isEmpty { return array }
        }
        return []
    }

    /// One line per record: name, then date, then the first money figure
    static func describeItem(_ item: JSONValue) -> String {
        guard case .object(let fields) = item else { return item.string ?? "" }
        let name = personName(item) ?? fields["tab"]?.string ?? fields["type"]?.string
        let date = ["date", "eventDate", "dueDate", "promisedDate", "followUpDate"].lazy.compactMap { fields[$0]?.string }.first
        let detail = ["type", "venue", "currentStage", "name"].lazy.compactMap { key -> String? in
            guard let value = fields[key]?.string, value != name else { return nil }
            return value
        }.first
        let money = ["overdue", "balance", "unpaid", "amount", "quoteAmount", "packageValue"].lazy.compactMap { key -> String? in
            guard let paise = fields[key]?.paise, paise != 0 || key == "balance" else { return nil }
            return "\(label(key)) \(Rupees.format(paise: paise))"
        }.first
        return [name, detail, date.map(displayDate), money].compactMap { $0 }.joined(separator: " · ")
    }

    /// Two clients can share a name, so a choice carries the phone or booking ref that tells them apart
    static func choiceLabel(_ item: JSONValue) -> String? {
        guard let name = personName(item) else { return nil }
        let detail = item["phone"]?.string ?? item["bookingRef"]?.string ?? item["externalRef"]?.string
        return detail.map { "\(name) (\($0))" } ?? name
    }

    static func personName(_ item: JSONValue) -> String? {
        item["clientName"]?.string ?? item["crewName"]?.string ?? item["name"]?.string
    }

    /// "totalOutstanding" -> "Total outstanding"
    static func label(_ key: String) -> String {
        let spaced = key.replacing(/([a-z])([A-Z])/) { "\($0.1) \($0.2.lowercased())" }
        return spaced.prefix(1).uppercased() + spaced.dropFirst()
    }
}

/// YYYY-MM-DD as "16 Dec 2026"; anything else is shown as written
public func displayDate(_ text: String) -> String {
    let parts = text.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3, (1...12).contains(parts[1]) else { return text }
    let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    return "\(parts[2]) \(months[parts[1] - 1]) \(parts[0])"
}
