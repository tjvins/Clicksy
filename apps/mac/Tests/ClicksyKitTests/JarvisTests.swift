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
        let runner = JarvisToolRunner(backend: .service(ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)),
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
        let runner = JarvisToolRunner(backend: .service(ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)),
                                      nonce: "n", allowed: ["getOverduePayments"])

        #expect(await runner.run("deleteEverything", input: [:]).hasPrefix("Error: no such tool"))
        #expect(await runner.run("../ask", input: [:]).hasPrefix("Error: no such tool"))
        #expect(network.requests.isEmpty)
    }

    @Test func countsOnlyToolsThatReachedTheSheetsAsRuns() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, toolReply("getUpcomingBookings")) }
        let runner = JarvisToolRunner(backend: .service(ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)),
                                      nonce: "n", allowed: ["getUpcomingBookings"])

        #expect(await runner.runs == 0)
        _ = await runner.run("madeUpTool", input: [:])
        #expect(await runner.runs == 0)
        _ = await runner.run("getUpcomingBookings", input: [:])
        #expect(await runner.runs == 1)
    }

    @Test func sendsAQuestionAboutTheOwnersOwnColumnsToGeminiBeforeTheOnDeviceModel() {
        let words = ["delivery", "editing", "expected", "photo"]
        #expect(JarvisRoute.needsGeneralTools("Give me status of photo editing", generalWords: words))
        #expect(JarvisRoute.needsGeneralTools("What are all the expected delivery date bookings and how many?", generalWords: words))
        #expect(JarvisRoute.needsGeneralTools("Which deliveries are late?", generalWords: words))
        #expect(!JarvisRoute.needsGeneralTools("Who owes me money?", generalWords: words))
        #expect(!JarvisRoute.needsGeneralTools("Shoots tomorrow", generalWords: words))
    }

    @Test func handsOnlyTheBareHandoffWordToGemini() {
        #expect(JarvisPrompt.isHandoff("HANDOFF"))
        #expect(JarvisPrompt.isHandoff(" Handoff.\n"))
        #expect(!JarvisPrompt.isHandoff("I can't hand off that request, HANDOFF"))
        #expect(!JarvisPrompt.isHandoff("Which Priya do you mean?"))
    }

    @Test func tellsTheOwnerNoSheetWasReadInsteadOfGuessing() {
        let copy = ErrorCopy(JarvisError.noSheetRead)
        #expect(copy.message.hasPrefix("I didn't check your sheets for that, so I won't guess"))
        #expect(!copy.canRetry)
    }

    @Test func stopsAfterTenToolRuns() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, toolReply("getTodaySchedule")) }
        let runner = JarvisToolRunner(backend: .service(ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)),
                                      nonce: "n", allowed: ["getTodaySchedule"])

        for _ in 0..<10 { _ = await runner.run("getTodaySchedule", input: [:]) }
        let eleventh = await runner.run("getTodaySchedule", input: [:])

        #expect(eleventh.hasPrefix("Error: tool limit reached"))
        #expect(network.requests.count == 10)
    }

    @Test func keepsOfflineAsTheErrorTheOwnerSees() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (-1, Data()) }
        let runner = JarvisToolRunner(backend: .service(ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)),
                                      nonce: "n", allowed: ["getTodaySchedule"])

        #expect(await runner.run("getTodaySchedule", input: [:]).hasPrefix("Error: the tool failed"))
        #expect(await runner.blockingError == .offline)
        #expect(await runner.cards.isEmpty)
    }

    @Test func decodesTheSessionFromTheWorker() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in
            (200, json(["instructions": "You are Clicksy", "nonce": String(repeating: "b", count: 32), "generalWords": ["editing"],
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

@Suite struct JarvisSinglePassTests {
    private func backend(_ kinds: [String]) -> JarvisBackend {
        let replies = LockedReplies(kinds)
        return JarvisBackend(session: { throw CancellationError() }, run: { tool, _, _ in
            ToolResponse(tool: tool, result: .object(["kind": .string(replies.next())]), source: [], syncedAt: Date(), warnings: [], modelResult: "fenced")
        }, isLocal: true)
    }

    @Test func keepsTheFirstCardThatAnswersTheQuestion() async {
        let runner = JarvisToolRunner(backend: backend(["not_found", "ok"]), nonce: "n", allowed: ["searchClient", "getEnquiries"], stopsAtFirstAnswer: true)
        _ = await runner.run("searchClient", input: [:])
        #expect(await runner.answer == nil)
        _ = await runner.run("getEnquiries", input: [:])
        #expect(await runner.answer?.tool == "getEnquiries")
    }

    @Test func letsTheModelGoOnAfterAClientLookup() async {
        let runner = JarvisToolRunner(backend: backend(["found"]), nonce: "n", allowed: ["searchClient"], stopsAtFirstAnswer: true)
        _ = await runner.run("searchClient", input: [:])
        #expect(await runner.answer == nil)
    }

    @Test func keepsNoAnswerInTheTwoTurnConversation() async {
        let runner = JarvisToolRunner(backend: backend(["ok"]), nonce: "n", allowed: ["getPendingPayments"])
        _ = await runner.run("getPendingPayments", input: [:])
        #expect(await runner.answer == nil)
    }

    @Test func showsAReplyWithNoToolCallOnlyWhenItIsAShortQuestion() {
        #expect(JarvisPrompt.isOwnerQuestion("Which Priya do you mean?"))
        // An "answer" dressed as a question would be a guess with no sheet read
        #expect(!JarvisPrompt.isOwnerQuestion("Priya owes ₹50,000."))
        #expect(!JarvisPrompt.isOwnerQuestion("Does Priya owe 50000?"))
        #expect(!JarvisPrompt.isOwnerQuestion(String(repeating: "a", count: 200) + "?"))
    }
}

final class LockedReplies: @unchecked Sendable {
    private let lock = NSLock()
    private var kinds: [String]
    init(_ kinds: [String]) { self.kinds = kinds }
    func next() -> String { lock.withLock { kinds.isEmpty ? "ok" : kinds.removeFirst() } }
}

@Suite struct CardSentenceTests {
    private func card(_ tool: String, _ result: JSONValue) -> AnswerCard {
        AnswerCard(tool: tool, result: result, source: [SheetSource(spreadsheetId: "s", tab: "Payments", name: "Payments 2026")], warnings: [])
    }

    @Test func readsFiguresAndItemsFromTheToolResultOnly() {
        let text = AnswerSentence.make(for: card("getPendingPayments", .object([
            "kind": .string("ok"), "totalOutstanding": .number(22_000_000),
            "bookings": .array([.object(["clientName": .string("Rahul Verma"), "balance": .number(16_000_000)]),
                                .object(["clientName": .string("Meera Iyer"), "balance": .number(6_000_000)])]),
        ])))
        #expect(text == "Total outstanding: ₹2,20,000. Rahul Verma, balance ₹1,60,000. Meera Iyer, balance ₹60,000.")
    }

    @Test func namesMissingBriefingSectionsInsteadOfSayingThereAreNone() {
        let text = AnswerSentence.make(for: card("getDailyBriefing", .object([
            "kind": .string("ok"), "date": .string("2026-03-01"), "upcomingShoots": .null, "paymentsDueNext7Days": .null,
            "overdue": .object(["totalOverdue": .number(0), "bookings": .array([])]), "deliveriesAtRisk": .null,
        ])))
        #expect(!text.contains("No shoots"))
        #expect(text.contains("Your sheets have no shoots, payment due dates, deliveries to check"))
    }

    @Test func saysMissingDataIsMissingNotZero() {
        #expect(AnswerSentence.make(for: card("getPendingPayments", .object(["kind": .string("no_records")]))) == "No records found in your Payments 2026 sheet.")
    }

    @Test func namesTheEnquiriesStillWaitingForAQuote() {
        let text = AnswerSentence.make(for: card("getEnquiries", .object([
            "kind": .string("ok"),
            "enquiries": .array([.object(["name": .string("Kavya"), "status": .string("quoted")])]),
            "withoutQuote": .array([.object(["name": .string("Anil"), "status": .string("new")])]),
        ])))
        #expect(text.hasSuffix("Waiting for a quote: Anil."))
    }

    @Test func givesADraftExactly() {
        #expect(AnswerSentence.make(for: card("draftMessage", .object(["kind": .string("draft"), "text": .string("Hi Meera, a gentle reminder")]))) == "Hi Meera, a gentle reminder")
    }

    @Test func listsTheChoicesWhenANameMatchesTwoClients() {
        let text = AnswerSentence.make(for: card("getClientDetails", .object([
            "kind": .string("ambiguous"),
            "matches": .array([.object(["name": .string("Priya Sharma"), "phone": .string("9876543210")]), .object(["name": .string("Priya Sharma"), "phone": .string("9123456789")])]),
        ])))
        // Ends on the question, so it is heard as asking the owner to choose
        #expect(text == "More than one match: Priya Sharma (9876543210), Priya Sharma (9123456789). Which one do you mean?")
    }
}
