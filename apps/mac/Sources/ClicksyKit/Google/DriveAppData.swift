import Foundation

/// Small JSON files in the owner's Drive app data folder (`drive.appdata`): the mapping profile and Clicksy settings.
/// The folder is private to Clicksy and hidden in the owner's Drive
public struct DriveAppData: Sendable {
    let account: GoogleAccount
    let session: URLSession

    public init(account: GoogleAccount, session: URLSession = .shared) {
        self.account = account
        self.session = session
    }

    public func read(_ name: String) async throws -> Data? {
        let token = try await account.currentTokens().accessToken
        guard let id = try await fileID(named: name, token: token) else { return nil }
        var request = URLRequest(url: URL(string: "https://www.googleapis.com/drive/v3/files/\(id)?alt=media")!)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return try await send(request, operation: "read \(name)")
    }

    /// Replaces the file's content, creating it on first write
    public func write(_ name: String, data: Data) async throws {
        let token = try await account.currentTokens().accessToken
        if let id = try await fileID(named: name, token: token) {
            var request = URLRequest(url: URL(string: "https://www.googleapis.com/upload/drive/v3/files/\(id)?uploadType=media")!)
            request.httpMethod = "PATCH"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = data
            _ = try await send(request, operation: "update \(name)")
            return
        }
        let boundary = "clicksy-\(UUID().uuidString)"
        let metadata = try JSONSerialization.data(withJSONObject: ["name": name, "parents": ["appDataFolder"]])
        var body = Data("--\(boundary)\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".utf8)
        body += metadata
        body += Data("\r\n--\(boundary)\r\nContent-Type: application/json\r\n\r\n".utf8)
        body += data
        body += Data("\r\n--\(boundary)--\r\n".utf8)
        var request = URLRequest(url: URL(string: "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart")!)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("multipart/related; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        _ = try await send(request, operation: "create \(name)")
    }

    /// Oldest first, matching the Worker, so two copies made by a race resolve to the same file
    private func fileID(named name: String, token: String) async throws -> String? {
        var components = URLComponents(string: "https://www.googleapis.com/drive/v3/files")!
        components.queryItems = [
            .init(name: "spaces", value: "appDataFolder"),
            .init(name: "q", value: "name = '\(name)' and trashed = false"),
            .init(name: "fields", value: "files(id)"),
            .init(name: "orderBy", value: "createdTime"),
        ]
        var request = URLRequest(url: components.url!)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let data = try await send(request, operation: "find \(name)")
        struct Listing: Decodable {
            struct File: Decodable { let id: String }
            let files: [File]
        }
        guard let listing = try? JSONDecoder().decode(Listing.self, from: data) else {
            throw ToolsError.malformedResponse("Drive file list for \(name)")
        }
        return listing.files.first?.id
    }

    private func send(_ request: URLRequest, operation: String) async throws -> Data {
        let (data, response) = try await sendRequest(request, session: session)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            throw ToolsError.service(status: status, code: "DRIVE_\(status)", message: "Google Drive refused to \(operation)", correlationId: nil)
        }
        return data
    }
}
