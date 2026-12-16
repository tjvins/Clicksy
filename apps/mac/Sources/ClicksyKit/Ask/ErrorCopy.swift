import Foundation

/// DESIGN section 5: errors say what happened and what to do; the correlation id is kept for "report a problem"
public struct ErrorCopy: Sendable, Equatable {
    public let message: String
    public let canRetry: Bool
    public let opensMappingReview: Bool
    public let correlationId: String?

    public static let serviceDown = "Clicksy can't reach its service right now. Your data is safe in Google Sheets"

    public init(_ error: Error) {
        if let error = error as? JarvisError {
            if case .failed = error { self.init(message: error.description, canRetry: true) } else { self.init(message: error.description, canRetry: false) }
            return
        }
        guard let error = error as? ToolsError else {
            self.init(message: "\(Self.serviceDown). \(error)", canRetry: true)
            return
        }
        switch error {
        case .offline:
            self.init(message: "You're offline. Clicksy will answer again when you're back online", canRetry: true)
        case .notConnected:
            self.init(message: "Connect Google Drive in Settings > Integrations to ask about your studio", canRetry: false)
        case .malformedResponse:
            self.init(message: Self.serviceDown, canRetry: true)
        case .service(let status, let code, let message, let correlationId):
            self.init(copyFor: code, status: status, message: message, correlationId: correlationId)
        }
    }

    private init(copyFor code: String, status: Int, message: String, correlationId: String?) {
        switch code {
        case "MAPPING_MISSING":
            self.init(message: "Finish setup: confirm which sheets Clicksy reads", canRetry: false, opensMappingReview: true, correlationId: correlationId)
        case "MAPPING_INVALID", "SHEET_STRUCTURE_CHANGED":
            self.init(message: "Your sheet's columns changed. Review mapping", canRetry: false, opensMappingReview: true, correlationId: correlationId)
        case "RATE_LIMITED", "AI_BUSY":
            self.init(message: "Clicksy is busy. Try again in a minute", canRetry: true, correlationId: correlationId)
        case "UNAUTHENTICATED", "GOOGLE_TOKEN_INVALID", "GOOGLE_ACCESS_MISSING":
            self.init(message: "Your Google sign-in expired. Disconnect and connect Google Drive again in Settings", canRetry: false, correlationId: correlationId)
        case "ACCOUNT_SUSPENDED":
            self.init(message: "This account is suspended. Contact Clicksy support", canRetry: false, correlationId: correlationId)
        case "AI_UNAVAILABLE", "INTERNAL":
            self.init(message: Self.serviceDown, canRetry: true, correlationId: correlationId)
        default:
            // Worker messages for the rest (AI_NO_ANSWER, TAB_TOO_LARGE, INVALID_INPUT) are already written for the owner
            self.init(message: status >= 500 && message.isEmpty ? Self.serviceDown : message, canRetry: status >= 500 || code == "AI_NO_ANSWER",
                      correlationId: correlationId)
        }
    }

    public init(message: String, canRetry: Bool, opensMappingReview: Bool = false, correlationId: String? = nil) {
        self.message = message
        self.canRetry = canRetry
        self.opensMappingReview = opensMappingReview
        self.correlationId = correlationId
    }
}
