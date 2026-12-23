import Foundation

/// One person on the studio's team list (M22), from `getTeam`
public struct TeamMember: Sendable, Equatable, Identifiable {
    public let name: String
    /// E.164 ("+919876543210"); nil when no list has a number for them
    public let phone: String?
    public let role: String?
    /// False when either list marks them inactive; phOS then never messages them
    public let isActive: Bool
    /// On the phOS Team sheet, which phOS can change; otherwise on the owner's own team tab
    public let isKeptByPhos: Bool
    /// Inactive on the phOS list itself, so Make active there brings them back; inactive only on the owner's tab is
    /// changed in that sheet
    public let isInactiveOnPhosList: Bool

    public var id: String { "\(isKeptByPhos ? "phos" : "owner")|\(name)" }
}

/// What a team change came to: a proposal to confirm on screen, or why phOS would not plan it
public enum TeamProposal: Sendable, Equatable {
    case change(ProposedChange)
    case refused(String)
}

/// The team list as the Settings Team card and the crew message card use it. Every write goes through
/// `/v1/changes/propose`, then the owner's Confirm, like any other change
public enum TeamList {
    /// The phOS Team sheet's name, which names it to `updateRecord` and `cancelRecord` when the owner keeps a team tab too
    static let phosSheet = "phOS Team"

    /// One row per person: the phOS entry's details win over the owner's tab, and inactive on either list makes them
    /// inactive, as it does for messages
    public static func members(from result: JSONValue) -> [TeamMember] {
        let rows = (result["members"]?.array ?? []).compactMap { member -> (key: String, value: JSONValue)? in
            member["name"]?.string.map { (nameKey($0), member) }
        }
        var order: [String] = []
        var byPerson: [String: [JSONValue]] = [:]
        for row in rows {
            if byPerson[row.key] == nil { order.append(row.key) }
            byPerson[row.key, default: []].append(row.value)
        }
        return order.compactMap { key in
            let person = byPerson[key] ?? []
            let kept = person.first { $0["isKeptByPhos"]?.bool == true }
            guard let main = kept ?? person.first, let name = main["name"]?.string else { return nil }
            return TeamMember(name: name, phone: main["phone"]?.string ?? person.lazy.compactMap { $0["phone"]?.string }.first,
                              role: main["role"]?.string ?? person.lazy.compactMap { $0["role"]?.string }.first,
                              isActive: !person.contains { $0["status"]?.string == "inactive" },
                              isKeptByPhos: kept != nil, isInactiveOnPhosList: kept?["status"]?.string == "inactive")
        }
    }

    /// "+919876543210" as "+91 98765 43210"; other numbers as stored
    public static func showPhone(_ phone: String) -> String {
        guard phone.hasPrefix("+91"), phone.count == 13 else { return phone }
        let digits = phone.dropFirst(3)
        return "+91 \(digits.prefix(5)) \(digits.suffix(5))"
    }

    public static func addArgs(name: String, phone: String, role: String?) -> JSONValue {
        var fields: [String: JSONValue] = ["name": .string(name), "phone": .string(phone)]
        if let role, !role.isEmpty { fields["role"] = .string(role) }
        return .object(["fields": .object(fields)])
    }

    /// Changes a phOS-kept person's number or role; a blank role is left as it is
    public static func editArgs(name: String, phone: String, role: String?) -> JSONValue {
        var fields: [String: JSONValue] = ["phone": .string(phone)]
        if let role, !role.isEmpty { fields["role"] = .string(role) }
        return .object(["entity": .string("TeamMember"), "who": .string(name), "sheet": .string(phosSheet), "fields": .object(fields)])
    }

    /// Inactive is a status, never a removed row; active again is the same cell set back
    public static func statusChange(name: String, isActive: Bool) -> (tool: String, args: JSONValue) {
        let target: [String: JSONValue] = ["entity": .string("TeamMember"), "who": .string(name), "sheet": .string(phosSheet)]
        if !isActive { return ("cancelRecord", .object(target)) }
        return ("updateRecord", .object(target.merging(["fields": .object(["status": .string("Active")])]) { $1 }))
    }

    static func nameKey(_ name: String) -> String {
        name.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }).joined(separator: " ")
    }
}

public extension ToolsClient {
    /// Plans a team change and writes nothing
    func proposeTeamChange(_ tool: String, args: JSONValue) async throws -> TeamProposal {
        let reply = try await proposeChange(tool, args: args)
        switch reply.plan {
        case .proposal(let sent): return .change(try ProposedChange(tool: tool, args: args, sent: sent))
        case .refusal(let refusal): return .refused(refusal.message)
        case .other(let message): return .refused(message)
        }
    }

    /// A WhatsApp number for someone: added to the phOS Team list, or, when they are on it already, their number changed
    func proposeTeamNumber(name: String, phone: String) async throws -> TeamProposal {
        let reply = try await proposeChange("addTeamMember", args: TeamList.addArgs(name: name, phone: phone, role: nil))
        if case .refusal(let refusal) = reply.plan, refusal.kind == "already_on_team" {
            return try await proposeTeamChange("updateRecord", args: TeamList.editArgs(name: name, phone: phone, role: nil))
        }
        switch reply.plan {
        case .proposal(let sent): return .change(try ProposedChange(tool: "addTeamMember", args: TeamList.addArgs(name: name, phone: phone, role: nil), sent: sent))
        case .refusal(let refusal): return .refused(refusal.message)
        case .other(let message): return .refused(message)
        }
    }
}
