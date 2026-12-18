import Foundation

/// A file dropped on the lens or the talk panel (M14), checked on this Mac before anything is sent. The Worker checks
/// the content again; this only spares the owner an upload that would be refused
public enum DocumentDrop {
    /// The Worker's limit (T10 `MAX_DOCUMENT_BYTES`)
    public static let maxBytes = 10 * 1024 * 1024
    static let extensions: Set<String> = ["png", "jpg", "jpeg", "heic", "heif", "webp", "pdf"]

    public enum Problem: Error, Equatable {
        case unsupported(name: String)
        case tooLarge(name: String)
        case unreadable(name: String)
        case several

        public var message: String {
            switch self {
            case .unsupported(let name): "phOS reads photos, screenshots and PDFs only, so \(name) was not read"
            case .tooLarge(let name): "\(name) is over 10 MB. Send a smaller photo or PDF"
            case .unreadable(let name): "phOS couldn't open \(name). Try saving it again or take a screenshot of it"
            case .several: "Drop one document at a time"
            }
        }
    }

    /// The file's bytes, or the plain reason phOS will not send it
    public static func load(_ urls: [URL]) -> Result<(name: String, data: Data), Problem> {
        guard urls.count == 1, let url = urls.first else { return .failure(.several) }
        let name = url.lastPathComponent
        guard extensions.contains(url.pathExtension.lowercased()) else { return .failure(.unsupported(name: name)) }
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        if size > maxBytes { return .failure(.tooLarge(name: name)) }
        guard let data = try? Data(contentsOf: url), !data.isEmpty else { return .failure(.unreadable(name: name)) }
        if data.count > maxBytes { return .failure(.tooLarge(name: name)) }
        return .success((name, data))
    }
}

/// What `/v1/documents/read` found: proposals for the confirmation card, one at a time, questions about values it
/// could not read, and one line per date the document names, checked against the schedule
public struct DocumentReading: Decodable, Sendable, Equatable {
    public enum Kind: String, Decodable, Sendable { case booking, payment, enquiry, unknown }

    public let kind: Kind
    public let changes: [ProposedChange]
    public let questions: [String]
    public let schedule: [String]

    /// The answer shown under the dropped file; written here, never by the AI
    public var answer: String {
        let found: String
        switch kind {
        case .booking: found = "This looks like an invitation."
        case .payment: found = "This looks like a payment."
        case .enquiry: found = "This looks like an enquiry."
        case .unknown: return "This doesn't look like an invitation, a payment screenshot or an enquiry, so phOS added nothing."
        }
        let count = changes.count
        let proposed = count == 0 ? "phOS has nothing to add from it yet." : count == 1 ? "phOS found 1 change to review." : "phOS found \(count) changes to review, one at a time."
        let lines = [found + " " + proposed] + schedule + questions
        return lines.joined(separator: "\n")
    }
}
