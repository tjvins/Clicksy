import Foundation

/// Cards and reply text for the general sheet tools (M12): `queryRows` rows, counts per value and totals in the owner's
/// own words, and `getSheetMap`'s tabs. Every count and ₹ figure is studio-core's; nothing is added up here
enum QueryCards {
    static let maxItems = 6
    static let maxCellsPerRow = 3

    static func isGeneral(_ tool: String) -> Bool { tool == "queryRows" || tool == "getSheetMap" }

    static func display(_ card: AnswerCard, tabs: [String]) -> CardDisplay {
        let result = card.result
        let kind = result["kind"]?.string ?? "ok"
        let lines = kind == "ok" ? itemLines(card) : []
        return CardDisplay(
            title: card.tool == "getSheetMap" ? "Your sheets" : result["tab"]?.string ?? "From your sheet",
            message: message(card, kind: kind, tabs: tabs),
            figures: kind == "ok" ? figures(result) : [],
            items: Array(lines.prefix(maxItems)),
            moreCount: max(0, lines.count - maxItems),
            choices: [],
            draft: nil,
            sourceTabs: tabs,
            needsRemap: false)
    }

    static func sentence(_ card: AnswerCard) -> String {
        let result = card.result
        let kind = result["kind"]?.string ?? "ok"
        if kind != "ok" { return AnswerSentence.sentences([message(card, kind: kind, tabs: card.source.map(\.label))]) }
        if card.tool == "getSheetMap" {
            let names = (result["tabs"]?.array ?? []).compactMap { $0["tab"]?.string }
            return AnswerSentence.sentences(["Clicksy reads \(names.count) tab\(names.count == 1 ? "" : "s"): \(names.joined(separator: ", "))"])
        }
        let figureLine = figures(result).map { "\($0.label): \($0.value)" }.joined(separator: ", ")
        let lines = itemLines(card)
        let more = lines.count - min(lines.count, AnswerSentence.maxItems)
        return AnswerSentence.sentences([figureLine] + lines.prefix(AnswerSentence.maxItems).map { Optional($0) }
                                        + [more > 0 ? "And \(more) more on the card" : nil])
    }

    /// Rows matched, then the total of the summed column; a null total means no amounts to add, never ₹0
    static func figures(_ result: JSONValue) -> [CardDisplay.Figure] {
        var figures: [CardDisplay.Figure] = []
        if let matched = result["matchedCount"]?.paise { figures.append(.init(label: "Rows", value: String(matched))) }
        if let column = result["sumColumn"]?.string {
            figures.append(.init(label: "Total \(column)", value: result["sum"]?.paise.map { Rupees.format(paise: $0) } ?? "No amounts"))
        }
        return figures
    }

    /// Counts per value when grouped (the owner's own status words), otherwise the rows by their first few cells
    static func itemLines(_ card: AnswerCard) -> [String] {
        let result = card.result
        if card.tool == "getSheetMap" {
            return (result["tabs"]?.array ?? []).compactMap { tab in
                tab["tab"]?.string.map { "\($0) · \(tab["rowCount"]?.paise ?? 0) rows" }
            }
        }
        if let groups = result["groups"]?.array {
            return groups.map { group in
                let value = group["value"]?.string ?? "(empty)"
                let sum = group["sum"]?.paise.map { " · \(Rupees.format(paise: $0))" } ?? ""
                return "\(value): \(group["count"]?.paise ?? 0)\(sum)"
            }
        }
        return (result["rows"]?.array ?? []).map { row in
            (row["cells"]?.array ?? []).prefix(maxCellsPerRow).compactMap { $0["value"]?.string.map(displayDate) }.joined(separator: " · ")
        }
    }

    static func message(_ card: AnswerCard, kind: String, tabs: [String]) -> String? {
        let result = card.result
        switch kind {
        case "ok":
            return result["matchedCount"]?.paise == 0 ? "No rows match in \(result["tab"]?.string ?? "that tab")" : nil
        case "unknown_column":
            return "\(result["tab"]?.string ?? "That tab") has no column named \(result["column"]?.string ?? "that")"
        case "unreadable":
            let tab = result["tab"]?.string ?? "That tab"
            return result["reason"]?.string == "too_large"
                ? "\(tab) has more than 10,000 rows. Move older rows to an archive tab"
                : "\(tab) could not be read. It may have been renamed or removed; review your sheets in Settings"
        case "not_found":
            return "No tab named \(result["query"]?["tab"]?.string ?? "that") in your sheets"
        default:
            return CardPresenter.message(kind: kind, result: result, tabs: tabs)
        }
    }
}
