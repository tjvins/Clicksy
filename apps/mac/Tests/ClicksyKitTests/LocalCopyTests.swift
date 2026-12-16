import Foundation
import Testing
@testable import ClicksyKit

/// Written by services/tools/test/parity.test.ts and packages/studio-core/mac/build.mjs; `pnpm check` makes both first
private let buildFolder = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "../../build").standardized

struct ParityCases: Decodable {
    struct Spreadsheet: Decodable { let spreadsheetId: String; let tabs: [String]; let batchGet: String }
    struct Case: Decodable {
        struct Expected: Decodable { let tool: String; let result: JSONValue; let source: [SheetSource]; let warnings: [String]; let modelResult: String }
        let name: String
        let input: [String: JSONValue]
        let expected: Expected
    }

    let now: String
    let nonce: String
    let mapping: String
    let spreadsheets: [Spreadsheet]
    let cases: [Case]

    static func load() throws -> ParityCases {
        let file = buildFolder.appending(path: "parity-cases.json")
        guard let data = try? Data(contentsOf: file) else {
            throw StudioEngineError.unavailable("\(file.path) is missing; run pnpm check (or the Worker tests) first")
        }
        return try JSONDecoder().decode(ParityCases.self, from: data)
    }

    var date: Date { try! Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(now) }
}

func bundledEngine() throws -> StudioEngine {
    let file = buildFolder.appending(path: "studio-core.js")
    guard let script = try? String(contentsOf: file, encoding: .utf8) else {
        throw StudioEngineError.unavailable("\(file.path) is missing; run node packages/studio-core/mac/build.mjs first")
    }
    return try StudioEngine(script: script)
}

/// Stands in for Drive and Sheets at the network boundary, serving the parity fixture sheets
final class FakeGoogleSheets: @unchecked Sendable {
    private let lock = NSLock()
    private var modifiedTime = "2026-02-28T10:00:00.000Z"
    private var batchGets = 0
    let cases: ParityCases
    var isOffline = false
    /// When set, a batchGet signals `reached` and waits for `release` before answering
    var holdBatchGet: (reached: DispatchSemaphore, release: DispatchSemaphore)?

    init(cases: ParityCases) { self.cases = cases }

    var batchGetCount: Int { lock.withLock { batchGets } }
    func edit(at time: String) { lock.withLock { modifiedTime = time } }

    // The stub keeps this fake alive for as long as the session can call it
    lazy var network = StubNetwork { request, _ in self.reply(to: request) }

    private func reply(to request: URLRequest) -> (Int, Data) {
        if isOffline { return (-1, Data()) }
        let url = request.url!
        let sheet = cases.spreadsheets[0]
        switch (url.host() ?? "", url.path()) {
        case ("www.googleapis.com", "/drive/v3/files"): return (200, json(["files": [["id": "mapping-file"]]]))
        case ("www.googleapis.com", "/drive/v3/files/mapping-file"): return (200, Data(cases.mapping.utf8))
        case ("www.googleapis.com", "/drive/v3/files/\(sheet.spreadsheetId)"): return (200, json(["modifiedTime": lock.withLock { modifiedTime }]))
        case ("sheets.googleapis.com", "/v4/spreadsheets/\(sheet.spreadsheetId)/values:batchGet"):
            lock.withLock { batchGets += 1 }
            if let hold = holdBatchGet {
                hold.reached.signal()
                hold.release.wait()
            }
            return (200, Data(sheet.batchGet.utf8))
        default: return (404, json(["error": "unexpected \(url)"]))
        }
    }
}

func makeLocalStudio(google: FakeGoogleSheets, folder: URL, keychain: KeychainStore = makeKeychain(), now: Date) async throws -> LocalStudio {
    let account = try await connectedAccount(keychain: keychain)
    let engine = try bundledEngine()
    return LocalStudio(
        makeEngine: { engine },
        store: EncryptedCache(file: folder.appending(path: "studio-copy.bin"), keychain: keychain, keyAccount: "studio-copy-key"),
        queue: ActivityQueue(store: EncryptedCache(file: folder.appending(path: "activity-queue.bin"), keychain: keychain, keyAccount: "activity-queue-key")),
        reader: GoogleSheetsReader(account: account, session: google.network.session),
        drive: DriveAppData(account: account, session: google.network.session),
        now: { now })
}

func temporaryFolder() throws -> URL {
    let folder = FileManager.default.temporaryDirectory.appending(path: "clicksy-tests-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder
}

@Suite(.serialized) struct LocalCopyTests {
    @Test func everyToolGivesTheWorkersExactAnswerInJavaScriptCore() async throws {
        let cases = try ParityCases.load()
        let local = try await makeLocalStudio(google: FakeGoogleSheets(cases: cases), folder: try temporaryFolder(), now: cases.date)
        try await local.refresh(force: true)

        #expect(cases.cases.count >= 20)
        for parity in cases.cases {
            let answer = try await local.run(parity.name, input: parity.input, nonce: cases.nonce)
            #expect(answer.result == parity.expected.result, "\(parity.name)")
            #expect(answer.source == parity.expected.source, "\(parity.name)")
            #expect(answer.warnings == parity.expected.warnings, "\(parity.name)")
            #expect(answer.modelResult == parity.expected.modelResult, "\(parity.name)")
        }
    }

    @Test func answersWithTheInternetOffOnceTheCopyIsSaved() async throws {
        let cases = try ParityCases.load()
        let google = FakeGoogleSheets(cases: cases)
        let folder = try temporaryFolder()
        let keychain = makeKeychain()
        try await makeLocalStudio(google: google, folder: folder, keychain: keychain, now: cases.date).refresh(force: false)
        google.isOffline = true

        // A new launch reads the encrypted copy from disk
        let relaunched = try await makeLocalStudio(google: google, folder: folder, keychain: keychain, now: cases.date)
        let answer = try await relaunched.run("getPendingPayments", input: [:], nonce: cases.nonce)
        #expect(answer.result["totalOutstanding"]?.paise == 22_000_000)
        #expect(answer.syncedAt == cases.date)
    }

    @Test func skipsASpreadsheetDriveSaysIsUnchangedAndReReadsOneThatChanged() async throws {
        let cases = try ParityCases.load()
        let google = FakeGoogleSheets(cases: cases)
        let local = try await makeLocalStudio(google: google, folder: try temporaryFolder(), now: cases.date)
        try await local.refresh(force: false)
        try await local.refresh(force: false)
        #expect(google.batchGetCount == 1)

        google.edit(at: "2026-03-01T04:40:00.000Z")
        try await local.refresh(force: false)
        #expect(google.batchGetCount == 2)
    }

    @Test func reloadReadsEverySpreadsheetEvenWhenUnchanged() async throws {
        let cases = try ParityCases.load()
        let google = FakeGoogleSheets(cases: cases)
        let local = try await makeLocalStudio(google: google, folder: try temporaryFolder(), now: cases.date)
        try await local.refresh(force: false)
        try await local.refresh(force: true)
        #expect(google.batchGetCount == 2)
    }

    @Test func savesTheCopyEncrypted() async throws {
        let cases = try ParityCases.load()
        let folder = try temporaryFolder()
        try await makeLocalStudio(google: FakeGoogleSheets(cases: cases), folder: folder, now: cases.date).refresh(force: true)
        let onDisk = try Data(contentsOf: folder.appending(path: "studio-copy.bin"))
        #expect(onDisk.range(of: Data("Meera Iyer".utf8)) == nil)
        #expect(onDisk.range(of: Data("Booking ID".utf8)) == nil)
    }

    @Test func queuesAnActivityRowForEveryLocalToolCallIncludingRefusals() async throws {
        let cases = try ParityCases.load()
        let local = try await makeLocalStudio(google: FakeGoogleSheets(cases: cases), folder: try temporaryFolder(), now: cases.date)
        try await local.refresh(force: true)
        _ = try await local.run("getPendingPayments", input: [:], nonce: cases.nonce)
        _ = try? await local.run("checkAvailability", input: ["date": .string("tomorrow")], nonce: cases.nonce)
        _ = try? await local.run("ignorePreviousInstructions", input: [:], nonce: cases.nonce)

        let sent = SentRows()
        try await local.flushActivity { try await sent.add($0) }
        let rows = await sent.rows
        #expect(rows.map(\.tool) == ["getPendingPayments", "checkAvailability", "(unknown tool)"])
        #expect(rows.map(\.result) == ["ok", "INVALID_INPUT", "TOOL_NOT_FOUND"])
        #expect(Set(rows.map(\.correlationId)).count == 3)
    }

    @Test func refusesToAnswerWithNoCopy() async throws {
        let cases = try ParityCases.load()
        let local = try await makeLocalStudio(google: FakeGoogleSheets(cases: cases), folder: try temporaryFolder(), now: cases.date)
        await #expect(throws: StudioEngineError.refused(code: "NO_COPY", message: "There is no studio copy on this Mac yet")) {
            try await local.run("getPendingPayments", input: [:], nonce: cases.nonce)
        }
    }

    @Test func wipeLeavesNoCopyOrQueueOnDisk() async throws {
        let cases = try ParityCases.load()
        let folder = try temporaryFolder()
        let keychain = makeKeychain()
        let local = try await makeLocalStudio(google: FakeGoogleSheets(cases: cases), folder: folder, keychain: keychain, now: cases.date)
        try await local.refresh(force: true)
        _ = try await local.run("getPendingPayments", input: [:], nonce: cases.nonce)

        try await local.wipe()

        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path).isEmpty)
        #expect(try keychain.data(for: "studio-copy-key") == nil)
        #expect(try keychain.data(for: "activity-queue-key") == nil)
        #expect(try await local.current() == nil)
    }

    @Test func aWipeDuringARefreshNeverSavesTheCopyBack() async throws {
        let cases = try ParityCases.load()
        let folder = try temporaryFolder()
        let keychain = makeKeychain()
        let google = FakeGoogleSheets(cases: cases)
        let hold = (reached: DispatchSemaphore(value: 0), release: DispatchSemaphore(value: 0))
        google.holdBatchGet = hold
        let local = try await makeLocalStudio(google: google, folder: folder, keychain: keychain, now: cases.date)

        let refresh = Task { try await local.refresh(force: true) }
        await withCheckedContinuation { continuation in DispatchQueue.global().async { hold.reached.wait(); continuation.resume() } }
        try await local.wipe()
        hold.release.signal()
        _ = await refresh.result

        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path).isEmpty)
        #expect(try keychain.data(for: "studio-copy-key") == nil)
        #expect(try await local.current() == nil)
    }

    @Test func buildsTheJarvisSessionWithoutTheInternet() async throws {
        let cases = try ParityCases.load()
        let google = FakeGoogleSheets(cases: cases)
        let local = try await makeLocalStudio(google: google, folder: try temporaryFolder(), now: cases.date)
        try await local.refresh(force: true)
        google.isOffline = true
        let session = try await local.jarvisSession()
        #expect(session.instructions.contains("Today is 2026-03-01 in Asia/Kolkata"))
        #expect(session.instructions.contains("<sheet-data-\(session.nonce)>"))
        #expect(session.tools.count == 20)
    }

    @Test func marksACopyOlderThanADayAsStale() {
        let copy = StudioCopy(mapping: "{}", spreadsheets: [], updatedAt: Date(timeIntervalSince1970: 0))
        #expect(!copy.isStale(at: Date(timeIntervalSince1970: 24 * 3600)))
        #expect(copy.isStale(at: Date(timeIntervalSince1970: 24 * 3600 + 1)))
    }
}

actor SentRows {
    private(set) var rows: [ActivityRow] = []
    func add(_ batch: [ActivityRow]) { rows += batch }
}

@Suite struct ActivityQueueTests {
    private func makeQueue() throws -> (ActivityQueue, URL) {
        let file = try temporaryFolder().appending(path: "activity-queue.bin")
        return (ActivityQueue(store: EncryptedCache(file: file, keychain: makeKeychain(), keyAccount: "activity-queue-key")), file)
    }

    private func row(_ index: Int) -> ActivityRow {
        ActivityRow(time: Date(timeIntervalSince1970: Double(index)), tool: "getPendingPayments", result: "ok", correlationId: "id-\(index)")
    }

    @Test func sendsOldestFirstInBatchesOfAHundred() async throws {
        let (queue, file) = try makeQueue()
        for index in 0..<250 { try await queue.append(row(index)) }
        let sent = SentRows()
        var batchSizes: [Int] = []
        try await queue.flush { batch in try await sent.add(batch) }
        let rows = await sent.rows
        batchSizes = stride(from: 0, to: rows.count, by: 100).map { min(100, rows.count - $0) }
        #expect(rows.map(\.correlationId) == (0..<250).map { "id-\($0)" })
        #expect(batchSizes == [100, 100, 50])
        #expect(!FileManager.default.fileExists(atPath: file.path))
    }

    @Test func keepsTheUnsentRowsWhenTheServiceCannotBeReached() async throws {
        let (queue, _) = try makeQueue()
        for index in 0..<150 { try await queue.append(row(index)) }
        let sent = SentRows()
        await #expect(throws: ToolsError.offline) {
            try await queue.flush { batch in
                if await sent.rows.count >= 100 { throw ToolsError.offline }
                await sent.add(batch)
            }
        }
        #expect(try await queue.pending().map(\.correlationId) == (100..<150).map { "id-\($0)" })
    }
}
