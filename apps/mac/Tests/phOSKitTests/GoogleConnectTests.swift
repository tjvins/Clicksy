import Foundation
import Testing
@testable import phOSKit

@Suite struct PKCETests {
    @Test func matchesRFC7636Example() {
        let pkce = PKCE(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        #expect(pkce.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    @Test func generatesDifferentVerifiers() {
        #expect(PKCE.generate().verifier != PKCE.generate().verifier)
    }
}

@Suite struct AuthorizationRequestTests {
    let request = AuthorizationRequest(config: testConfig, pkce: PKCE(verifier: "v".padding(toLength: 43, withPad: "v", startingAt: 0)), state: "state-1")

    @Test func asksToReadTheFolderAndWriteSheetsButNeverToChangeAllOfDrive() throws {
        let items = URLComponents(url: request.url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let scope = try #require(items.first { $0.name == "scope" }?.value)
        #expect(Set(scope.split(separator: " ").map(String.init)) == Set(GoogleScope.all))
        // Full Drive could delete or move any file; phOS only reads Drive and writes into sheets
        #expect(!scope.split(separator: " ").contains("https://www.googleapis.com/auth/drive"))
        #expect(items.first { $0.name == "code_challenge_method" }?.value == "S256")
        #expect(items.first { $0.name == "redirect_uri" }?.value == "com.googleusercontent.apps.1234-abc:/oauth2redirect")
    }

    @Test func readsCodeFromMatchingRedirect() throws {
        let url = URL(string: "com.googleusercontent.apps.1234-abc:/oauth2redirect?state=state-1&code=abc")!
        #expect(try request.code(fromRedirect: url) == "abc")
    }

    @Test func refusesRedirectForAnotherRequest() {
        let url = URL(string: "com.googleusercontent.apps.1234-abc:/oauth2redirect?state=other&code=abc")!
        #expect(throws: GoogleAuthError.stateMismatch) { try request.code(fromRedirect: url) }
    }

    @Test func treatsAccessDeniedAsCancelled() {
        let url = URL(string: "com.googleusercontent.apps.1234-abc:/oauth2redirect?error=access_denied&state=state-1")!
        #expect(throws: GoogleAuthError.cancelled) { try request.code(fromRedirect: url) }
    }
}

@Suite(.serialized) struct GoogleAccountTests {
    @Test func connectStoresRefreshTokenInKeychainAndSendsVerifier() async throws {
        let network = StubNetwork { _, _ in (200, tokenReply()) }
        let keychain = makeKeychain()
        defer { try? keychain.delete(GoogleAccount.refreshTokenAccount); try? keychain.delete(GoogleAccount.emailAccount) }
        let account = GoogleAccount(keychain: keychain, client: GoogleTokenClient(config: testConfig, session: network.session))

        let state = try await account.connect(code: "code-1", verifier: "verifier-1")

        #expect(state == .connected(email: "owner@studio.test"))
        #expect(try keychain.data(for: GoogleAccount.refreshTokenAccount) == Data("refresh-1".utf8))
        let fields = formFields(network.requests[0].httpBody ?? Data())
        #expect(fields["code_verifier"] == "verifier-1")
        #expect(fields["client_secret"] == nil)
    }

    @Test func refusesGrantWithoutDriveScopes() async throws {
        let network = StubNetwork { _, _ in (200, tokenReply(scope: "openid email")) }
        let keychain = makeKeychain()
        let account = GoogleAccount(keychain: keychain, client: GoogleTokenClient(config: testConfig, session: network.session))

        await #expect(throws: GoogleAuthError.missingScopes(GoogleScope.required)) {
            try await account.connect(code: "c", verifier: "v")
        }
        #expect(try await account.state() == .notConnected)
    }

    @Test func refreshesExpiredAccessTokenOnce() async throws {
        let network = StubNetwork { _, body in
            formFields(body)["grant_type"] == "refresh_token" ? (200, tokenReply(refresh: nil, access: "access-2")) : (200, tokenReply())
        }
        let keychain = makeKeychain()
        defer { try? keychain.delete(GoogleAccount.refreshTokenAccount); try? keychain.delete(GoogleAccount.emailAccount) }
        let clock = TestClock(Date(timeIntervalSince1970: 1_000_000))
        let account = GoogleAccount(keychain: keychain, client: GoogleTokenClient(config: testConfig, session: network.session), now: clock.read)
        try await account.connect(code: "c", verifier: "v")

        clock.advance(by: 3600)
        let tokens = try await account.currentTokens()

        #expect(tokens.accessToken == "access-2")
        #expect(tokens.refreshToken == "refresh-1")
        #expect(network.requests.count == 2)
    }

    @Test func disconnectRevokesAndClearsKeychain() async throws {
        let network = StubNetwork { request, _ in
            request.url?.path == "/revoke" ? (200, Data()) : (200, tokenReply())
        }
        let keychain = makeKeychain()
        let account = GoogleAccount(keychain: keychain, client: GoogleTokenClient(config: testConfig, session: network.session))
        try await account.connect(code: "c", verifier: "v")

        try await account.disconnect()

        #expect(network.requests.last?.url?.path == "/revoke")
        #expect(formFields(network.requests.last?.httpBody ?? Data())["token"] == "refresh-1")
        #expect(try keychain.data(for: GoogleAccount.refreshTokenAccount) == nil)
        #expect(try await account.state() == .notConnected)
        await #expect(throws: ToolsError.notConnected) { try await account.currentTokens() }
    }

    @Test func refreshFinishingAfterDisconnectDoesNotRestoreTokens() async throws {
        let network = StubNetwork { request, body in
            if formFields(body)["grant_type"] == "refresh_token" {
                Thread.sleep(forTimeInterval: 0.3)
                return (200, tokenReply(refresh: nil, access: "late"))
            }
            return request.url?.path == "/revoke" ? (200, Data()) : (200, tokenReply())
        }
        let clock = TestClock(Date(timeIntervalSince1970: 1_000_000))
        let account = GoogleAccount(keychain: makeKeychain(), client: GoogleTokenClient(config: testConfig, session: network.session), now: clock.read)
        try await account.connect(code: "c", verifier: "v")
        clock.advance(by: 3600)

        let refresh = Task { try await account.currentTokens() }
        try await Task.sleep(for: .milliseconds(50))
        try await account.disconnect()

        await #expect(throws: (any Error).self) { try await refresh.value }
        await #expect(throws: ToolsError.notConnected) { try await account.currentTokens() }
    }

    @Test func disconnectClearsLocallyEvenWhenGoogleIsUnreachable() async throws {
        let network = StubNetwork { request, _ in
            request.url?.path == "/revoke" ? (-1, Data()) : (200, tokenReply())
        }
        let keychain = makeKeychain()
        let account = GoogleAccount(keychain: keychain, client: GoogleTokenClient(config: testConfig, session: network.session))
        try await account.connect(code: "c", verifier: "v")

        await #expect(throws: DisconnectError.self) { try await account.disconnect() }

        #expect(try keychain.data(for: GoogleAccount.refreshTokenAccount) == nil)
        #expect(try await account.state() == .notConnected)
    }
}

final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var now: Date

    init(_ start: Date) { now = start }

    var read: @Sendable () -> Date { { [self] in lock.withLock { now } } }

    func advance(by seconds: TimeInterval) { lock.withLock { now += seconds } }
}

/// A connected account whose token endpoint always answers, for clients that need tokens
func connectedAccount(keychain: KeychainStore = makeKeychain()) async throws -> GoogleAccount {
    let network = StubNetwork { _, _ in (200, tokenReply()) }
    let account = GoogleAccount(keychain: keychain, client: GoogleTokenClient(config: testConfig, session: network.session))
    try await account.connect(code: "c", verifier: "v")
    return account
}
