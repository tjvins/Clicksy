import Foundation
import Testing
@testable import ClicksyKit
#if canImport(FoundationModels)
import FoundationModels
#endif

private func toolReply(_ tool: String, fenced: String = "<sheet-data-n>{}</sheet-data-n>") -> Data {
    json(["tool": tool, "result": ["kind": "ok", "totalOverdue": 4_500_000], "source": [["spreadsheetId": "sheet-1", "tab": "Payments"]],
          "syncedAt": "2026-12-16T03:30:00.000Z", "warnings": ["2 row(s) in Payments could not be read"], "modelResult": fenced])
}

@Suite(.serialized) struct JarvisToolRunnerTests {
    @Test func runsADeclaredToolWithTheSessionNonceAndKeepsItsCard() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, toolReply("getOverduePayments", fenced: "<sheet-data-n>{\"totalOverdue\":\"₹45,000\"}</sheet-data-n>")) }
        let runner = JarvisToolRunner(tools: ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session),
                                      nonce: String(repeating: "a", count: 32), allowed: ["getOverduePayments"])

        let text = await runner.run("getOverduePayments", input: [:])

        #expect(text.contains("₹45,000"))
        #expect(text.contains("2 row(s) in Payments could not be read"))
        let request = try #require(network.requests.first)
        #expect(request.url?.path == "/v1/tools/getOverduePayments")
        #expect(request.value(forHTTPHeaderField: "X-Clicksy-Live-Nonce") == String(repeating: "a", count: 32))
        let cards = await runner.cards
        #expect(cards.map(\.tool) == ["getOverduePayments"])
        #expect(cards.first?.result["totalOverdue"]?.paise == 4_500_000)
    }

    @Test func refusesAToolThatWasNotDeclaredWithoutCallingTheService() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, toolReply("x")) }
        let runner = JarvisToolRunner(tools: ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session),
                                      nonce: "n", allowed: ["getOverduePayments"])

        #expect(await runner.run("deleteEverything", input: [:]).hasPrefix("Error: no such tool"))
        #expect(await runner.run("../ask", input: [:]).hasPrefix("Error: no such tool"))
        #expect(network.requests.isEmpty)
    }

    @Test func countsOnlyToolsThatReachedTheSheetsAsRuns() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, toolReply("getUpcomingBookings")) }
        let runner = JarvisToolRunner(tools: ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session),
                                      nonce: "n", allowed: ["getUpcomingBookings"])

        #expect(await runner.runs == 0)
        _ = await runner.run("madeUpTool", input: [:])
        #expect(await runner.runs == 0)
        _ = await runner.run("getUpcomingBookings", input: [:])
        #expect(await runner.runs == 1)
    }

    @Test func tellsTheOwnerNoSheetWasReadInsteadOfGuessing() {
        let copy = ErrorCopy(JarvisError.noSheetRead)
        #expect(copy.message.hasPrefix("I didn't check your sheets for that, so I won't guess"))
        #expect(!copy.canRetry)
    }

    @Test func stopsAfterTenToolRuns() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, toolReply("getTodaySchedule")) }
        let runner = JarvisToolRunner(tools: ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session),
                                      nonce: "n", allowed: ["getTodaySchedule"])

        for _ in 0..<10 { _ = await runner.run("getTodaySchedule", input: [:]) }
        let eleventh = await runner.run("getTodaySchedule", input: [:])

        #expect(eleventh.hasPrefix("Error: tool limit reached"))
        #expect(network.requests.count == 10)
    }

    @Test func keepsOfflineAsTheErrorTheOwnerSees() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (-1, Data()) }
        let runner = JarvisToolRunner(tools: ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session),
                                      nonce: "n", allowed: ["getTodaySchedule"])

        #expect(await runner.run("getTodaySchedule", input: [:]).hasPrefix("Error: the tool failed"))
        #expect(await runner.blockingError == .offline)
        #expect(await runner.cards.isEmpty)
    }

    @Test func decodesTheSessionFromTheWorker() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in
            (200, json(["instructions": "You are Clicksy", "nonce": String(repeating: "b", count: 32),
                        "tools": [["name": "checkAvailability", "description": "Is a date free", "parameters": ["type": "object", "required": ["date"]]]]]))
        }
        let session = try await ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session).jarvisSession()

        #expect(session.tools.map(\.name) == ["checkAvailability"])
        #expect(network.requests.first?.url?.path == "/v1/jarvis/session")
    }
}

@Suite struct JarvisPromptTests {
    @Test func refusesAResultTooLongForTheModelInsteadOfCuttingIt() {
        let long = ToolResponse(tool: "getPendingPayments", result: .null, source: [], syncedAt: Date(), warnings: [],
                                modelResult: String(repeating: "x", count: JarvisPrompt.maxResultCharacters + 1))
        #expect(JarvisPrompt.modelText(for: long).hasPrefix("Error: this result is too long"))
    }

    @Test func neverShowsThePaiseResultToTheModel() {
        let reply = ToolResponse(tool: "getPendingPayments", result: .object(["totalOutstanding": .number(16_000_000)]), source: [],
                                 syncedAt: Date(), warnings: [], modelResult: nil)
        #expect(!JarvisPrompt.modelText(for: reply).contains("16000000"))
    }

    @Test func carriesRecentTurnsForFollowUpQuestions() {
        let prompt = JarvisPrompt.question("how much does he owe?", turns: [AskTurn(role: .user, text: "who is Arun?"), AskTurn(role: .assistant, text: "Arun Kumar, 98400 12345")])
        #expect(prompt.contains("Owner: who is Arun?"))
        #expect(prompt.contains("Clicksy: Arun Kumar"))
        #expect(prompt.hasSuffix("Owner's question: how much does he owe?"))
        #expect(JarvisPrompt.question("hi", turns: []) == "hi")
    }

    @Test func showsJarvisErrorsAsOwnerCopy() {
        #expect(ErrorCopy(JarvisError.notReady(.appleIntelligenceOff)).message.contains("Apple Intelligence"))
        #expect(!ErrorCopy(JarvisError.tooLong).canRetry)
        #expect(ErrorCopy(JarvisError.failed("x")).canRetry)
    }
}

#if canImport(FoundationModels)
@Suite struct JarvisSchemaTests {
    @available(macOS 26, *)
    private func schemaText(_ parameters: JSONValue) throws -> String {
        try JarvisSchema.parameters(for: JarvisToolSpec(name: "draftMessage", description: "d", parameters: parameters)).debugDescription
    }

    @Test func mapsEnumsIntegersAndRequiredFields() throws {
        guard #available(macOS 26, *) else { return }
        let text = try schemaText(.object([
            "type": .string("object"), "required": .array([.string("purpose")]),
            "properties": .object([
                "purpose": .object(["type": .string("string"), "enum": .array([.string("payment_reminder"), .string("quote_followup")])]),
                "days": .object(["type": .string("integer"), "minimum": .number(1), "maximum": .number(90)]),
            ]),
        ]))
        #expect(text.contains("payment_reminder"))
        #expect(text.contains("quote_followup"))
        #expect(text.contains("days"))
    }

    @Test func acceptsAToolWithNoInputs() throws {
        guard #available(macOS 26, *) else { return }
        _ = try schemaText(.object(["type": .string("object"), "properties": .object([:])]))
    }

    @Test func turnsModelArgumentsIntoToolInput() throws {
        guard #available(macOS 26, *) else { return }
        let content = try GeneratedContent(json: #"{"date":"2026-12-20","days":7,"from":null}"#)
        let input = JarvisSchema.input(from: content)
        #expect(input["date"] == .string("2026-12-20"))
        #expect(input["days"]?.paise == 7)
        #expect(input["from"] == nil)
    }
}
#endif
