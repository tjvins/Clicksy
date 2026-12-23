import Foundation
import Observation
import phOSKit

/// The Settings Team card (M22): the crew phOS can message, read with `getTeam`. Adding, editing and marking someone
/// inactive each go through a proposal the owner confirms on the card, as every write does
@MainActor
@Observable
final class TeamModel {
    enum Load: Equatable {
        case idle
        case loading
        case loaded
        case failed(String)
    }

    private(set) var members: [TeamMember] = []
    private(set) var load: Load = .idle
    /// Why phOS would not plan the last change, shown above the list
    private(set) var refusal: String?
    private(set) var isProposing = false
    let changes: ChangeConfirmation

    private let app: AppModel
    /// Stands in for the answer the card sits under; Settings has no conversation
    private let cardId = UUID()

    init(app: AppModel, authorizeChange: @escaping @MainActor () async -> Bool) {
        self.app = app
        changes = ChangeConfirmation(
            apply: { change in
                guard let client = app.tools else { throw ToolsError.notConnected }
                return try await client.applyChange(change)
            },
            authorize: authorizeChange)
        changes.onSaved = { [weak self] _ in await self?.saved() }
    }

    func reload() async {
        guard let tools = app.tools, app.isConnected else { return }
        if load != .loaded { load = .loading }
        do {
            members = TeamList.members(from: try await tools.runTool("getTeam", isReload: true).result)
            load = .loaded
        } catch {
            app.problems.record(error, area: "team")
            load = .failed(ErrorCopy(error).message)
        }
    }

    func add(name: String, phone: String, role: String) async {
        await propose { try await $0.proposeTeamChange("addTeamMember", args: TeamList.addArgs(name: name, phone: phone, role: role)) }
    }

    /// Someone from the owner's own team tab gets their number on the phOS list, which phOS then uses for them
    func setNumber(for member: TeamMember, phone: String, role: String) async {
        if member.isKeptByPhos {
            await propose { try await $0.proposeTeamChange("updateRecord", args: TeamList.editArgs(name: member.name, phone: phone, role: role)) }
        } else {
            await propose { try await $0.proposeTeamChange("addTeamMember", args: TeamList.addArgs(name: member.name, phone: phone, role: role.isEmpty ? (member.role ?? "") : role)) }
        }
    }

    func setActive(_ member: TeamMember, _ isActive: Bool) async {
        let change = TeamList.statusChange(name: member.name, isActive: isActive)
        await propose { try await $0.proposeTeamChange(change.tool, args: change.args) }
    }

    /// Signed out or disconnected: nothing of the last account's team stays on screen
    func reset() {
        changes.discard()
        members = []
        refusal = nil
        load = .idle
    }

    func cancelChange() {
        changes.discard()
    }

    private func propose(_ plan: (ToolsClient) async throws -> TeamProposal) async {
        guard let tools = app.tools, !isProposing, !changes.isApplying else { return }
        isProposing = true
        defer { isProposing = false }
        refusal = nil
        changes.discard()
        do {
            switch try await plan(tools) {
            case .change(let change): changes.show(change, under: cardId)
            case .refused(let message): refusal = message
            }
        } catch {
            app.problems.record(error, area: "team")
            refusal = ErrorCopy(error).message
        }
    }

    private func saved() async {
        await reload()
        await app.refreshLocalCopy(force: false)
    }
}
