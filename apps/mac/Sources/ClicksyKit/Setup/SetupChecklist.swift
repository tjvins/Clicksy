import Foundation

/// PRD 3.1: connected, sheets picked, columns confirmed, fast answers decided, first question asked. Each step ticks
/// itself from real state
public struct SetupChecklist: Sendable, Equatable {
    public enum Step: String, CaseIterable, Sendable {
        case connected = "Connect Google Drive"
        case picked = "Pick your studio sheets"
        case confirmed = "Confirm columns"
        case fastAnswers = "Choose fast answers"
        case firstQuestion = "Ask your first question"
    }

    public enum Status: Sendable, Equatable { case pending, done, failed(String) }

    public let statuses: [Step: Status]

    /// `localCopy` is the owner's answer to keeping an encrypted copy on this Mac; either answer completes the step
    public init(connection: ConnectionState, settings: StudioSettings?, firstQuestionAsked: Bool, remapNeeded: Bool, localCopy: LocalCopyConsent?) {
        let isConnected = connection != .notConnected
        let hasPicked = isConnected && !(settings?.pickedFiles.isEmpty ?? true)
        let isConfirmed = hasPicked && settings?.mappingConfirmedAt != nil
        statuses = [
            .connected: isConnected ? .done : .pending,
            .picked: hasPicked ? .done : .pending,
            .confirmed: remapNeeded && isConfirmed ? .failed("A sheet's columns changed. Review mapping") : isConfirmed ? .done : .pending,
            .fastAnswers: isConfirmed && localCopy != nil ? .done : .pending,
            .firstQuestion: isConfirmed && firstQuestionAsked ? .done : .pending,
        ]
    }

    public func status(of step: Step) -> Status { statuses[step] ?? .pending }

    public var isComplete: Bool { Step.allCases.allSatisfy { status(of: $0) == .done } }
}
