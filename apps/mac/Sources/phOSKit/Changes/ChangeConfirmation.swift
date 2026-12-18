import Foundation
import Observation

/// The confirmation card's state (DESIGN section 2 "Confirmation card"). Nothing is written until `confirm`, which only
/// the on-screen Confirm button calls: voice never reaches it. One change is open at a time; a new one replaces it
@MainActor
@Observable
public final class ChangeConfirmation {
    public enum State: Equatable, Sendable {
        /// Waiting for Confirm; `notice` explains why it is shown again (row changed, offline, failed)
        case review(notice: String?)
        case applying
        case saved(row: Int, link: URL?, warnings: [String])
        /// The fresh plan after the row changed is one phOS cannot make (several matches, a record it cannot cancel)
        case refused(ChangeRefusal)
    }

    public static let rowChangedNotice = "This row changed in Google Sheets since I read it. Check the new details and confirm again"
    public static let offlineNotice = "Changes need internet. Nothing was saved"

    public private(set) var change: ProposedChange?
    /// The answer the card sits under
    public private(set) var entryId: UUID?
    public private(set) var state: State = .review(notice: nil)

    private let apply: @Sendable (ProposedChange) async throws -> ApplyResult
    /// Touch ID when App lock is on; false keeps the card open with nothing sent
    private let authorize: @MainActor () async -> Bool
    /// The sheet changed: refresh the local copy of that spreadsheet and drop cached answers
    @ObservationIgnored public var onSaved: (@MainActor (_ spreadsheetId: String) async -> Void)?
    /// The card shows how a Confirm ended (saved, shown again, refused); a dropped document moves on from here
    @ObservationIgnored public var onResult: (@MainActor (State) -> Void)?
    /// Bumped by show and discard, so a reply for a card that is gone does not reopen it
    private var generation = 0

    public init(apply: @escaping @Sendable (ProposedChange) async throws -> ApplyResult,
                authorize: @escaping @MainActor () async -> Bool) {
        self.apply = apply
        self.authorize = authorize
    }

    public var isApplying: Bool { state == .applying }

    public func show(_ change: ProposedChange, under entryId: UUID) {
        generation += 1
        self.change = change
        self.entryId = entryId
        state = .review(notice: nil)
    }

    /// Cancel, the panel closing, a new question or sign-out: the proposal is dropped and nothing is sent
    public func discard() {
        generation += 1
        change = nil
        entryId = nil
        state = .review(notice: nil)
    }

    /// The Confirm button. A second tap while saving, or a tap on a card already saved, sends nothing
    public func confirm() async {
        guard let change, case .review = state else { return }
        let started = generation
        state = .applying
        guard await authorize() else {
            if generation == started { state = .review(notice: nil) }
            return
        }
        guard generation == started else { return }
        do {
            let result = try await apply(change)
            // Written even if the panel closed meanwhile, so the next answer sees it
            if result.isWritten { await onSaved?(change.proposal.spreadsheet) }
            guard generation == started else { return }
            show(result, of: change)
            onResult?(state)
        } catch {
            guard generation == started else { return }
            state = .review(notice: Self.notice(for: error))
        }
    }

    /// Offline means the request never left this Mac. A timeout or a lost reply may come after the Worker wrote, so it
    /// never says "nothing was saved": Confirm again is safe, the Worker answers ALREADY_APPLIED instead of writing twice
    static func notice(for error: Error) -> String {
        switch error as? ToolsError {
        case .offline: offlineNotice
        case .service(let status, _, _, _) where status >= 500: unknownNotice
        case .malformedResponse: unknownNotice
        default: "Nothing was saved. \(ErrorCopy(error).message)"
        }
    }

    public static let unknownNotice = "phOS didn't hear back from Google Sheets, so it may have saved. Tap Confirm again to check: it never saves twice"

    private func show(_ result: ApplyResult, of change: ProposedChange) {
        switch result {
        case .saved(let row, let link, let warnings, let notConfirmed):
            let held = notConfirmed.isEmpty ? [] : ["Saved, but check the row in Google Sheets: \(notConfirmed.joined(separator: "; "))"]
            state = .saved(row: row, link: link, warnings: held + warnings)
        case .alreadySaved:
            state = .saved(row: change.proposal.row ?? 0, link: nil, warnings: ["This change was already saved"])
        case .rowChanged(.proposal(let fresh)):
            do {
                self.change = try ProposedChange(tool: change.tool, args: change.args, sent: fresh)
                state = .review(notice: Self.rowChangedNotice)
            } catch {
                state = .review(notice: "Nothing was saved. phOS's service sent an unexpected reply")
            }
        case .rowChanged(.refusal(let refusal)):
            state = .refused(refusal)
        case .rowChanged(.other(let message)):
            state = .refused(ChangeRefusal(kind: "other", message: "Nothing was saved. \(message)", matches: nil, link: nil))
        }
    }
}
