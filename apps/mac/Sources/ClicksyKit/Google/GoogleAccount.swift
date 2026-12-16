import Foundation

public enum ConnectionState: Equatable, Sendable {
    case notConnected
    case connected(email: String)
}

/// The owner's Google connection. Only the refresh token is persisted (Keychain); access and ID tokens live in memory
public actor GoogleAccount {
    static let refreshTokenAccount = "google-refresh-token"
    static let emailAccount = "google-email"

    private let keychain: KeychainStore
    private let client: GoogleTokenClient
    private let now: @Sendable () -> Date
    private var tokens: GoogleTokens?
    private var pendingRefresh: Task<GoogleTokens, Error>?
    /// Bumped on disconnect, so a refresh that finishes afterwards cannot put tokens back
    private var generation = 0

    public init(keychain: KeychainStore, client: GoogleTokenClient, now: @escaping @Sendable () -> Date = Date.init) {
        self.keychain = keychain
        self.client = client
        self.now = now
    }

    public func state() throws -> ConnectionState {
        guard try keychain.data(for: Self.refreshTokenAccount) != nil else { return .notConnected }
        let email = try keychain.data(for: Self.emailAccount).map { String(decoding: $0, as: UTF8.self) } ?? ""
        return .connected(email: email)
    }

    /// Completes sign-in with the code from Google's redirect
    @discardableResult
    public func connect(code: String, verifier: String) async throws -> ConnectionState {
        let fresh = try await client.exchange(code: code, verifier: verifier, now: now())
        guard let refreshToken = fresh.refreshToken else { throw GoogleAuthError.malformedResponse("no refresh token") }
        let email = emailFromIDToken(fresh.idToken) ?? ""
        try keychain.set(Data(refreshToken.utf8), for: Self.refreshTokenAccount)
        try keychain.set(Data(email.utf8), for: Self.emailAccount)
        tokens = fresh
        return .connected(email: email)
    }

    /// Valid tokens for one request, refreshed when within a minute of expiry. Concurrent callers share one refresh
    public func currentTokens() async throws -> GoogleTokens {
        if let tokens, tokens.isFresh(at: now()) { return tokens }
        if let pendingRefresh { return try await pendingRefresh.value }
        guard let stored = try keychain.data(for: Self.refreshTokenAccount) else { throw ToolsError.notConnected }
        let refreshToken = String(decoding: stored, as: UTF8.self)
        let task = Task { [client, now] in try await client.refresh(refreshToken, now: now()) }
        let started = generation
        pendingRefresh = task
        defer { if generation == started { pendingRefresh = nil } }
        let fresh = try await task.value
        guard generation == started else { throw ToolsError.notConnected }
        tokens = fresh
        return fresh
    }

    /// Revokes the Google grant, then removes every local token. Local removal happens even when Google
    /// cannot be reached, and the revoke failure is rethrown so the owner can be told
    public func disconnect() async throws {
        try await disconnect(revoking: true)
    }

    /// Local only: for when the service says the account signed out everywhere and the grant is already revoked
    public func forget() async throws {
        try await disconnect(revoking: false)
    }

    private func disconnect(revoking: Bool) async throws {
        let stored = try keychain.data(for: Self.refreshTokenAccount).map { String(decoding: $0, as: UTF8.self) }
        var revokeError: Error?
        generation += 1
        pendingRefresh?.cancel()
        pendingRefresh = nil
        tokens = nil
        // Removed before the revoke call, so no refresh can start from it while Google answers
        try keychain.delete(Self.refreshTokenAccount)
        try keychain.delete(Self.emailAccount)
        if revoking, let stored {
            do { try await client.revoke(stored) } catch { revokeError = error }
        }
        if let revokeError { throw DisconnectError.revokeFailed(String(describing: revokeError)) }
    }
}

public enum DisconnectError: Error, Equatable, CustomStringConvertible {
    case revokeFailed(String)

    public var description: String {
        "Clicksy was disconnected on this Mac, but Google could not be reached to end its access. Remove Clicksy at myaccount.google.com/permissions"
    }
}
