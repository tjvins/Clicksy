import Foundation

/// Reads the owner's picked spreadsheets straight from Google for the local copy, with the same `drive.file` token and
/// the same Sheets options as the Worker, so studio-core sees identical rows
public struct GoogleSheetsReader: Sendable {
    let account: GoogleAccount
    let session: URLSession

    public init(account: GoogleAccount, session: URLSession = .shared) {
        self.account = account
        self.session = session
    }

    /// Picker ids are base64url-like; anything else never reaches a Google URL
    static func isSpreadsheetID(_ id: String) -> Bool {
        (10...128).contains(id.count) && id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
    }

    public func modifiedTime(of spreadsheetId: String) async throws -> String? {
        var components = URLComponents(string: "https://www.googleapis.com/drive/v3/files/\(try checked(spreadsheetId))")!
        components.queryItems = [.init(name: "fields", value: "modifiedTime")]
        struct File: Decodable { let modifiedTime: String? }
        let data = try await send(components.url!)
        guard let file = try? JSONDecoder().decode(File.self, from: data) else { throw ToolsError.malformedResponse("Drive file time") }
        return file.modifiedTime
    }

    /// Google's reply as text, numbers and date serials unformatted as studio-core parses them
    public func batchGet(_ spreadsheetId: String, ranges: [String]) async throws -> String {
        var components = URLComponents(string: "https://sheets.googleapis.com/v4/spreadsheets/\(try checked(spreadsheetId))/values:batchGet")!
        components.queryItems = [.init(name: "valueRenderOption", value: "UNFORMATTED_VALUE"), .init(name: "dateTimeRenderOption", value: "SERIAL_NUMBER")]
            + ranges.map { .init(name: "ranges", value: $0) }
        let data = try await send(components.url!)
        guard (try? JSONSerialization.jsonObject(with: data)) is [String: Any] else { throw ToolsError.malformedResponse("Sheets batchGet") }
        return String(decoding: data, as: UTF8.self)
    }

    private func checked(_ spreadsheetId: String) throws -> String {
        guard Self.isSpreadsheetID(spreadsheetId) else { throw StudioEngineError.refused(code: "MAPPING_INVALID", message: "Your sheet setup could not be read. Review it again in Settings") }
        return spreadsheetId
    }

    private func send(_ url: URL) async throws -> Data {
        var request = URLRequest(url: url)
        request.timeoutInterval = 60
        request.setValue("Bearer \(try await account.currentTokens().accessToken)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await sendRequest(request, session: session)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard !(200..<300).contains(status) else { return data }
        // Same owner-facing codes the Worker gives for the same Google answers
        switch status {
        case 401: throw ToolsError.service(status: 401, code: "GOOGLE_TOKEN_INVALID", message: "Your Google access has expired. Sign in again", correlationId: nil)
        case 429: throw ToolsError.service(status: 503, code: "GOOGLE_BUSY", message: "Google is busy right now. Try again in a minute", correlationId: nil)
        case 403, 404: throw ToolsError.service(status: 403, code: "SHEET_NOT_ACCESSIBLE", message: "Clicksy cannot open one of your sheets. Pick it again in Settings", correlationId: nil)
        default: throw ToolsError.service(status: status, code: "HTTP_\(status)", message: "Google did not answer. Your answers use the copy on this Mac", correlationId: nil)
        }
    }
}
