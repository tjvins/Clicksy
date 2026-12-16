import Foundation
import Testing
@testable import ClicksyKit

@Suite struct HistoryRetentionTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    func conversation(ages: [TimeInterval]) -> Conversation {
        var conversation = Conversation()
        for age in ages { conversation.append(.init(role: .user, text: "q\(age)", at: now - age)) }
        return conversation
    }

    @Test func dropsTurnsOlderThanSevenDays() {
        var history = conversation(ages: [8 * 86_400, 6 * 86_400, 60])
        history.prune(keeping: .week, now: now)
        #expect(history.entries.map(\.text) == ["q518400.0", "q60.0"])
    }

    @Test func keepsEverythingUntilCleared() {
        var history = conversation(ages: [400 * 86_400, 60])
        history.prune(keeping: .forever, now: now)
        #expect(history.entries.count == 2)
    }

    @Test func dontKeepDropsEveryEarlierTurn() {
        var history = conversation(ages: [1, 60])
        history.prune(keeping: .none, now: now)
        #expect(history.entries.isEmpty)
    }

    @Test func entriesCachedWithoutATimeCountAsOld() throws {
        let legacy = Data(#"{"entries":[{"id":"7C1B2C1E-0000-4000-8000-000000000001","role":"user","text":"old","cards":[]}]}"#.utf8)
        var history = try JSONDecoder().decode(Conversation.self, from: legacy)
        history.prune(keeping: .month, now: now)
        #expect(history.entries.isEmpty)
    }

    @Test func defaultsToThirtyDays() {
        let defaults = UserDefaults(suiteName: "clicksy.tests.\(UUID().uuidString)")!
        #expect(HistoryRetention.current(defaults) == .month)
    }
}

@Suite struct LockAfterIdleTests {
    @Test func locksOnceIdleReachesTheChosenTime() {
        #expect(!LockAfterIdle.fiveMinutes.shouldLock(idleSeconds: 299))
        #expect(LockAfterIdle.fiveMinutes.shouldLock(idleSeconds: 300))
    }

    @Test func defaultsToFiveMinutes() {
        let defaults = UserDefaults(suiteName: "clicksy.tests.\(UUID().uuidString)")!
        #expect(LockAfterIdle.current(defaults) == .fiveMinutes)
    }
}

@Suite(.serialized) struct ThisMacDataTests {
    @Test func removeLeavesNoCacheHistoryKeychainItemOrPreference() throws {
        let keychain = makeKeychain()
        let folder = FileManager.default.temporaryDirectory.appending(path: "clicksy-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let suite = "clicksy.tests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.set("week", forKey: HistoryRetention.defaultsKey)
        let cache = EncryptedCache(file: folder.appending(path: "cache.bin"), keychain: keychain)
        var history = Conversation()
        history.append(.init(role: .user, text: "Who owes me?"))
        try cache.save(CachedState(conversation: history))
        try keychain.set(Data("refresh".utf8), for: "google-refresh-token")
        try keychain.set(Data("owner@example.com".utf8), for: "google-email")
        let data = ThisMacData(keychain: keychain, folder: folder, defaultsSuite: suite)
        #expect(try !data.isEmpty())

        try data.remove()

        #expect(try data.isEmpty())
        #expect(!FileManager.default.fileExists(atPath: folder.path))
        #expect(try keychain.data(for: EncryptedCache.keyAccount) == nil)
        #expect(try keychain.data(for: "google-refresh-token") == nil)
        #expect(try cache.load() == nil)
    }

    @Test func removeIsSafeWhenNothingIsStored() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "clicksy-\(UUID().uuidString)", directoryHint: .isDirectory)
        let data = ThisMacData(keychain: makeKeychain(), folder: folder, defaultsSuite: "clicksy.tests.\(UUID().uuidString)")
        try data.remove()
        #expect(try data.isEmpty())
    }
}

@Suite struct ProblemLogTests {
    @Test func keepsCodesAndCorrelationIdsButNoMessages() {
        var log = ProblemLog()
        log.record(ToolsError.service(status: 409, code: "MAPPING_MISSING", message: "Priya Sharma owes ₹20,000", correlationId: "c-1"), area: "ask")
        log.record(ToolsError.offline, area: "briefing")
        let report = log.report(appVersion: "0.1.0", macOS: "26.2", voiceMode: "Hybrid", isConnected: true)
        #expect(report.contains("ask  MAPPING_MISSING  id c-1"))
        #expect(report.contains("briefing  OFFLINE"))
        #expect(!report.contains("Priya"))
        #expect(!report.contains("20,000"))
    }

    @Test func keepsOnlyTheLastFifty() {
        var log = ProblemLog()
        for _ in 0..<60 { log.record(ToolsError.offline, area: "ask") }
        #expect(log.entries.count == 50)
    }
}

@Suite(.serialized) struct AccountServiceTests {
    @Test func signOutEverywherePostsWithTheIDToken() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, json(["signedOut": true])) }
        try await ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session).signOutEverywhere()
        let request = try #require(network.requests.first)
        #expect(request.url?.path.hasSuffix("/v1/account/sign-out-everywhere") == true)
        #expect(request.value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer ") == true)
    }

    @Test func signOutEverywhereFailureIsReported() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (-1, Data()) }
        await #expect(throws: ToolsError.offline) {
            try await ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session).signOutEverywhere()
        }
    }

    @Test func listsAIAppsWithAGetAndNoBody() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, json(["apps": [["kind": "claude", "name": "Claude", "connectedAt": 1_772_339_400]]])) }
        let apps = try await ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session).aiApps()
        #expect(apps == [AIAppConnection(kind: .claude, name: "Claude", connectedAt: 1_772_339_400)])
        let request = try #require(network.requests.first)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path.hasSuffix("/v1/account/ai-apps") == true)
    }

    @Test func unknownAIAppKindDecodesAsOther() throws {
        let data = Data(#"{"kind":"gemini","name":"Gemini","connectedAt":1}"#.utf8)
        #expect(try JSONDecoder().decode(AIAppConnection.self, from: data).kind == .other)
    }

    @Test func disconnectSendsADeleteForThatAppOnly() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, json(["disconnected": 1])) }
        try await ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session).disconnectAIApp(.claude)
        let request = try #require(network.requests.first)
        #expect(request.httpMethod == "DELETE")
        #expect(request.url?.path.hasSuffix("/v1/account/ai-apps/claude") == true)
    }

    @Test func rowsAlwaysShowClaudeAndChatGPTAndOtherOnlyWhenConnected() {
        let rows = AIAppRow.rows(from: [
            AIAppConnection(kind: .chatgpt, name: "ChatGPT", connectedAt: 100),
            AIAppConnection(kind: .chatgpt, name: "ChatGPT", connectedAt: 200),
        ])
        #expect(rows.map(\.kind) == [.claude, .chatgpt])
        #expect(rows[0].isConnected == false)
        #expect(rows[1].connectedAt == Date(timeIntervalSince1970: 200))
        #expect(AIAppRow.rows(from: [AIAppConnection(kind: .other, name: "Cursor", connectedAt: 1)]).map(\.kind) == [.claude, .chatgpt, .other])
    }

    @Test func findsTheActivitySheetByItsPrivateTag() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, json(["files": [["id": "act1"]]])) }
        let url = try await DriveAppData(account: account, session: network.session).activitySheetURL()
        #expect(url?.absoluteString == "https://docs.google.com/spreadsheets/d/act1")
        let query = try #require(network.requests.first?.url).absoluteString.removingPercentEncoding ?? ""
        #expect(query.contains("key='clicksyRole' and value='activity'"))
    }

    @Test func noActivitySheetYetIsNil() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, json(["files": []])) }
        #expect(try await DriveAppData(account: account, session: network.session).activitySheetURL() == nil)
    }
}

@Suite(.serialized) struct ForgetSignInTests {
    @Test func forgetClearsTheKeychainWithoutCallingGoogle() async throws {
        let keychain = makeKeychain()
        let network = StubNetwork { _, _ in (200, tokenReply()) }
        let account = GoogleAccount(keychain: keychain, client: GoogleTokenClient(config: testConfig, session: network.session))
        try await account.connect(code: "c", verifier: "v")
        let before = network.requests.count

        try await account.forget()

        #expect(try await account.state() == .notConnected)
        #expect(network.requests.count == before)
    }
}
