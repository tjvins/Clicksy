import Foundation

/// The reply text when Full Jarvis answered with one tool and no second model turn (M10). It is written from the tool
/// result alone, so every name, time, phone and ₹ figure in it is the tool's; nothing is added up or guessed here
public enum AnswerSentence {
    static let maxItems = 4

    public static func make(for card: AnswerCard) -> String {
        if QueryCards.isGeneral(card.tool) { return QueryCards.sentence(card) }
        let display = CardPresenter.present(card)
        if let draft = display.draft { return draft }
        if let message = display.crewMessage { return "Here is the WhatsApp message for \(message.name). Tap Send to send it." }
        let result = card.result
        let kind = result["kind"]?.string ?? "ok"
        if kind == "ok", let isFree = result["isFree"]?.bool { return availabilitySentence(result, isFree: isFree) }
        // Ends on the question, so a spoken or read reply is heard as asking the owner to choose
        if kind == "ambiguous", !display.choices.isEmpty {
            return "More than one match: \(display.choices.joined(separator: ", ")). Which one do you mean?"
        }
        if let message = display.message, kind != "ok" || display.figures.isEmpty && CardPresenter.firstList(result).isEmpty {
            return sentences([message, display.choices.isEmpty ? nil : display.choices.joined(separator: ", ")])
        }
        if card.tool == "getDailyBriefing" { return briefingSentence(result) }
        if card.tool == "getDataQualityReport" { return qualitySentence(result) }
        if result["client"] != nil || result["booking"] != nil { return recordSentence(result) }
        if let clashes = result["clashes"]?.array { return listSentence(clashes.map(clashLine), empty: "No clashes") }
        return generalSentence(result, display: display)
    }

    // MARK: Shapes

    /// One client or booking: who, phone, then each booking's money, unpaid instalments and shoots
    static func recordSentence(_ result: JSONValue) -> String {
        var parts: [String?] = []
        if let client = result["client"] {
            parts.append([client["name"]?.string, client["phone"]?.string.map { "phone \($0)" }].compactMap { $0 }.joined(separator: ", "))
        }
        let bookings = result["bookings"]?.array ?? [result].filter { $0["booking"] != nil }
        for entry in bookings {
            parts.append(bookingLine(entry))
            parts += (entry["balance"]?["milestones"]?.array ?? []).compactMap(milestoneLine)
            parts += (entry["events"]?.array ?? []).map(eventLine)
        }
        return sentences(parts)
    }

    static func bookingLine(_ entry: JSONValue) -> String? {
        let booking = entry["booking"]
        let balance = entry["balance"]
        let ref = booking?["bookingRef"]?.string.map { "Booking \($0)" } ?? "Booking"
        let money = [("package", balance?["packageValue"] ?? booking?["packageValue"]), ("received", balance?["received"]),
                     ("balance", balance?["balance"]), ("overdue", balance?["overdue"])]
            .compactMap { label, value in value?.paise.map { "\(label) \(Rupees.format(paise: $0))" } }
        guard !money.isEmpty else { return booking?["clientName"]?.string.map { "\(ref) for \($0)" } }
        return "\(ref): \(money.joined(separator: ", "))"
    }

    static func milestoneLine(_ item: JSONValue) -> String? {
        guard let unpaid = item["unpaid"]?.paise, unpaid > 0 else { return nil }
        let due = item["dueDate"]?.string.map { " due \(displayDate($0))" } ?? " with no due date"
        return "\(item["name"]?.string ?? "Instalment") \(Rupees.format(paise: unpaid)) unpaid\(due)"
    }

    static func eventLine(_ event: JSONValue) -> String {
        let name = event["clientName"]?.string
        let place = event["venue"]?.string.map { "at \($0)" }
        let when = [event["date"]?.string.map(displayDate), event["start"]?.string].compactMap { $0 }.joined(separator: ", ")
        let crew = (event["crew"]?.array ?? []).compactMap { $0["crewName"]?.string }
        return [name, place, when.isEmpty ? nil : when, crew.isEmpty ? nil : "crew \(crew.joined(separator: " and "))"]
            .compactMap { $0 }.joined(separator: ", ")
    }

    /// Shoots by name and time, then money due and overdue by client, then deliveries near their deadline
    static func briefingSentence(_ result: JSONValue) -> String {
        // A section studio-core left null has no mapped sheet behind it: it is named as missing, never read as "none"
        let missing = [("upcomingShoots", "shoots"), ("paymentsDueNext7Days", "payment due dates"), ("overdue", "payments"),
                       ("deliveriesAtRisk", "deliveries")].filter { result[$0.0]?.isNull ?? true }.map(\.1)
        let missingLine = missing.isEmpty ? nil : "Your sheets have no \(missing.joined(separator: ", ")) to check"
        let shoots = (result["upcomingShoots"]?.array ?? []).prefix(maxItems).map(eventLine)
        let due = result["paymentsDueNext7Days"]
        let dueLine = due?["totalDue"]?.paise.flatMap { $0 > 0 ? "Due in 7 days: \(Rupees.format(paise: $0)), " + (due?["milestones"]?.array ?? []).map(itemLine).joined(separator: "; ") : nil }
        let overdue = result["overdue"]
        let overdueLine = overdue?["totalOverdue"]?.paise.flatMap { total -> String? in
            guard total > 0 else { return nil }
            let who = (overdue?["bookings"]?.array ?? []).compactMap { booking in
                booking["clientName"]?.string.map { name in booking["overdue"]?.paise.map { "\(name) \(Rupees.format(paise: $0))" } ?? name }
            }
            return "Overdue: \(Rupees.format(paise: total)), " + who.joined(separator: "; ")
        }
        let deliveries = (result["deliveriesAtRisk"]?.array ?? []).prefix(maxItems).map { "Delivery at risk: " + itemLine($0) }
        let hasSchedule = result["upcomingShoots"]?.array != nil
        let shootParts: [String] = shoots.isEmpty ? (hasSchedule ? ["No shoots coming up"] : []) : Array(shoots)
        let parts = shootParts + [dueLine, overdueLine].compactMap { $0 } + deliveries + [missingLine].compactMap { $0 }
        return sentences(parts)
    }

    static func availabilitySentence(_ result: JSONValue, isFree: Bool) -> String {
        let date = result["date"]?.string.map(displayDate) ?? "That date"
        guard !isFree else { return "\(date) is free." }
        return sentences(["\(date) is taken"] + (result["events"]?.array ?? []).map(eventLine))
    }

    static func clashLine(_ clash: JSONValue) -> String {
        let reason = switch clash["kind"]?.string {
        case "no_crew": "no crew assigned"
        case "double_booked", "booking_clash": "double booked"
        case "crew_clash": "crew booked twice"
        default: (clash["kind"]?.string ?? "clash").replacingOccurrences(of: "_", with: " ")
        }
        let events = clash["event"].map { [$0] } ?? clash["events"]?.array ?? []
        let who = events.compactMap { $0["clientName"]?.string }.joined(separator: " and ")
        let date = clash["date"]?.string.map(displayDate)
        return [who.isEmpty ? nil : who, date, reason].compactMap { $0 }.joined(separator: ", ")
    }

    static func qualitySentence(_ result: JSONValue) -> String {
        let lines = (result["tabs"]?.array ?? []).flatMap { tab -> [String] in
            let name = tab["name"]?.string ?? tab["tab"]?.string ?? "a sheet"
            return (tab["issues"]?.array ?? []).compactMap { issue in
                switch issue["kind"]?.string {
                case "same_name": issue["name"]?.string.map { "\($0) appears more than once in \(name)" }
                case "possible_duplicate": "possible duplicate rows in \(name)"
                case "missing_values": issue["field"]?.string.map { "\(CardPresenter.label($0)) is missing in \(name)" }
                case "rejected_row": issue["row"]?.paise.map { "row \($0) in \(name) is left out" }
                default: nil
                }
            }
        }
        let remap = (result["needsRemap"]?.array ?? []).compactMap { $0["name"]?.string.map { "the columns in \($0) changed" } }
        return listSentence(remap + lines, empty: "Your sheets have no problems phOS can see")
    }

    /// Top-level ₹ figures and counts, then the first list's items with their times, phones and amounts
    static func generalSentence(_ result: JSONValue, display: CardDisplay) -> String {
        let figures = display.figures.map { "\($0.label): \($0.value)" }.joined(separator: ", ")
        let list = CardPresenter.firstList(result)
        let items = list.prefix(maxItems).map(itemLine)
        let more = list.count - items.count
        let message = list.isEmpty && display.figures.isEmpty ? display.message : nil
        // getEnquiries also lists the open enquiries still waiting for a quote, which a status filter can leave out above
        let waiting = (result["withoutQuote"]?.array ?? []).prefix(maxItems).map(CardPresenter.personName).compactMap { $0 }
        let waitingLine = waiting.isEmpty ? nil : "Waiting for a quote: \(waiting.joined(separator: ", "))"
        return sentences([message, figures.isEmpty ? nil : figures] + items + [more > 0 ? "And \(more) more on the card" : nil, waitingLine])
    }

    static func itemLine(_ item: JSONValue) -> String {
        guard case .object(let fields) = item else { return item.string ?? "" }
        if fields["start"] != nil || fields["venue"] != nil { return eventLine(item) }
        let name = CardPresenter.personName(item)
        let detail = ["type", "role", "currentStage", "status", "name"].lazy.compactMap { key -> String? in
            guard let value = fields[key]?.string, value != name else { return nil }
            return value
        }.first
        let date = ["date", "eventDate", "dueDate", "promisedDate", "followUpDate"].lazy.compactMap { fields[$0]?.string }.first.map(displayDate)
        let time = fields["callTime"]?.string
        let phone = fields["phone"]?.string.map { "phone \($0)" }
        let money = ["overdue", "balance", "unpaid", "amount", "quoteAmount", "packageValue"].compactMap { key -> String? in
            guard let paise = fields[key]?.paise, paise != 0 || key == "balance" else { return nil }
            return "\(CardPresenter.label(key).lowercased()) \(Rupees.format(paise: paise))"
        }.prefix(2)
        return ([name, detail, date, time, phone] + money.map { Optional($0) }).compactMap { $0 }.joined(separator: ", ")
    }

    // MARK: Text

    static func listSentence(_ lines: [String], empty: String) -> String {
        guard !lines.isEmpty else { return empty + "." }
        let shown = Array(lines.prefix(maxItems))
        return sentences(shown + [lines.count > shown.count ? "And \(lines.count - shown.count) more on the card" : nil])
    }

    static func sentences(_ parts: [String?]) -> String {
        parts.compactMap { $0?.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.map { text in
            let capitalised = text.prefix(1).uppercased() + text.dropFirst()
            return capitalised.hasSuffix(".") || capitalised.hasSuffix("?") || capitalised.hasSuffix("!") ? capitalised : capitalised + "."
        }.joined(separator: " ")
    }
}
