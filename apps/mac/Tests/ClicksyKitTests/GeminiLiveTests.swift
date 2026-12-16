import Foundation
import Testing
@testable import ClicksyKit

private func decode(_ text: String) throws -> JSONValue {
    try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
}

private let reply = ToolResponse(
    tool: "getPendingPayments", result: .object(["totalOutstanding": .number(22_000_000)]),
    source: [SheetSource(spreadsheetId: "sheet-1", tab: "Payments")], syncedAt: Date(timeIntervalSince1970: 1_797_391_800),
    warnings: ["1 row(s) in Payments could not be read"], modelResult: "<sheet-data-abc>{\"totalOutstanding\":\"₹2,20,000\"}</sheet-data-abc>")

@Suite struct LiveProtocolTests {
    @Test func opensTheConstrainedEndpointWithTheTokenOnly() throws {
        let url = LiveProtocol.url(token: "auth_tokens/a b")
        #expect(url.scheme == "wss")
        #expect(url.path.hasSuffix("BidiGenerateContentConstrained"))
        let query = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        #expect(query == [URLQueryItem(name: "access_token", value: "auth_tokens/a b")])
    }

    @Test func setupNamesOnlyTheModel() throws {
        let setup = try decode(LiveProtocol.setup(model: "gemini-live"))
        #expect(setup == .object(["setup": .object(["model": .string("models/gemini-live")])]))
    }

    @Test func sendsMicrophoneAudioAsBase64PCMAt16kHz() throws {
        let message = try decode(LiveProtocol.audio(Data([1, 0, 255, 127])))
        #expect(message["realtimeInput"]?["audio"]?["mimeType"]?.string == "audio/pcm;rate=16000")
        #expect(message["realtimeInput"]?["audio"]?["data"]?.string == Data([1, 0, 255, 127]).base64EncodedString())
    }

    @Test func readsTranscriptsAudioAndTurnEndFromOneMessage() {
        let audio = Data([0, 1, 2, 3]).base64EncodedString()
        let events = LiveProtocol.parse("""
        {"serverContent":{"inputTranscription":{"text":"who owes"},"outputTranscription":{"text":"Two lakh"},
         "modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"\(audio)"}}]},"turnComplete":true}}
        """)
        #expect(events == [.ownerWords("who owes"), .clicksyWords("Two lakh"), .audio(Data([0, 1, 2, 3])), .turnComplete])
    }

    @Test func readsToolCallsInterruptionsSetupAndGoAway() {
        #expect(LiveProtocol.parse(#"{"setupComplete":{}}"#) == [.setupComplete])
        #expect(LiveProtocol.parse(#"{"serverContent":{"interrupted":true}}"#) == [.interrupted])
        #expect(LiveProtocol.parse(#"{"goAway":{"timeLeft":"10s"}}"#) == [.goingAway])
        #expect(LiveProtocol.parse(#"{"toolCall":{"functionCalls":[{"id":"c1","name":"searchClient","args":{"query":"Priya"}},{"id":"c2","name":"getTodaySchedule"}]}}"#)
            == [.toolCalls([LiveToolCall(id: "c1", name: "searchClient", args: ["query": .string("Priya")]),
                            LiveToolCall(id: "c2", name: "getTodaySchedule", args: [:])])])
    }

    @Test func onlyPlainToolNamesMayBeCalled() {
        #expect(LiveToolCall(id: "1", name: "getPendingPayments", args: [:]).hasSafeName)
        #expect(!LiveToolCall(id: "1", name: "x/../../ask", args: [:]).hasSafeName)
        #expect(!LiveToolCall(id: "1", name: "get%2Fask", args: [:]).hasSafeName)
        #expect(!LiveToolCall(id: "1", name: "", args: [:]).hasSafeName)
    }

    @Test func ignoresMessagesItCannotRead() {
        #expect(LiveProtocol.parse("not json").isEmpty)
        #expect(LiveProtocol.parse(#"{"usageMetadata":{}}"#).isEmpty)
    }

    @Test func givesTheModelTheFencedRupeeViewNeverThePaise() throws {
        let message = try decode(LiveProtocol.toolResponse(id: "c1", name: "getPendingPayments", response: LiveProtocol.modelResponse(for: reply)))
        let response = try #require(message["toolResponse"]?["functionResponses"]?.array?.first)
        #expect(response["id"]?.string == "c1")
        #expect(response["response"]?["result"]?.string == reply.modelResult)
        #expect(response["response"]?["warnings"] == .array([.string("1 row(s) in Payments could not be read")]))
        let text = LiveProtocol.toolResponse(id: "c1", name: "getPendingPayments", response: LiveProtocol.modelResponse(for: reply))
        #expect(!text.contains("22000000"))
    }

    @Test func tellsTheModelAToolFailedInsteadOfGuessing() {
        let withoutModelView = ToolResponse(tool: "x", result: .null, source: [], syncedAt: Date(), warnings: [])
        #expect(LiveProtocol.modelResponse(for: withoutModelView)["error"] != nil)
        #expect(LiveProtocol.modelResponse(for: ToolsError.offline)["error"]?.string?.contains("do not guess") == true)
    }

    @Test func asksTheModelToFixArgumentsTheServiceRefused() {
        let refusal = ToolsError.service(status: 400, code: "INVALID_INPUT", message: "filters.0.value: Too small", correlationId: "c1")
        let text = LiveProtocol.modelResponse(for: refusal)["error"]?.string ?? ""
        #expect(text.contains("filters.0.value: Too small"))
        #expect(text.contains("call the tool again"))
        #expect(!text.contains("do not guess"))
    }
}

@Suite struct LiveTurnTests {
    @Test func joinsTranscriptChunksAndKeepsTheToolCards() throws {
        var turn = LiveTurn()
        _ = turn.heardOwner("Who owes")
        _ = turn.heardOwner(" me money?")
        turn.add(reply, toTurn: turn.number)
        turn.heardClicksy("Two lakh twenty thousand ")
        turn.heardClicksy("rupees is pending.")
        let finished = turn.finish()
        let exchange = try #require(finished)
        #expect(exchange.question == "Who owes me money?")
        #expect(exchange.answer == "Two lakh twenty thousand rupees is pending.")
        #expect(exchange.cards == [reply.card])
        #expect(exchange.syncedAt == reply.syncedAt)
    }

    @Test func startsEmptyAfterFinishingAndSkipsSilentTurns() {
        var turn = LiveTurn()
        _ = turn.heardOwner("hello")
        _ = turn.finish()
        #expect(turn.question.isEmpty)
        _ = turn.heardOwner("  ")
        let silent = turn.finish()
        #expect(silent == nil)
    }

    @Test func ownerWordsAfterTheReplyStartedBeginANewTurn() throws {
        var turn = LiveTurn()
        _ = turn.heardOwner("Pending payments?")
        turn.heardClicksy("Two lakh")
        let answered = turn.heardOwner("wait, tomorrow")
        #expect(answered?.question == "Pending payments?")
        #expect(answered?.answer == "Two lakh")
        #expect(turn.question == "wait, tomorrow")
        #expect(turn.interrupted() == nil)
        #expect(turn.question == "wait, tomorrow")
    }

    // Gemini can end its turn the moment it calls a tool; the card and the reply that follow belong to the same question
    @Test func aTurnEndWhileToolsRunWaitsForTheReplyAfterThem() throws {
        var turn = LiveTurn()
        _ = turn.heardOwner("Pending payments?")
        turn.toolCallsStarted(1)
        #expect(turn.isWaitingForTools)
        #expect(!turn.endsOnTurnComplete)
        turn.add(reply, toTurn: turn.number)
        turn.toolCallAnswered()
        #expect(turn.isWaitingForTools)
        turn.heardClicksy("Two lakh is pending.")
        #expect(!turn.isWaitingForTools)
        #expect(turn.endsOnTurnComplete)
        let finished = turn.finish()
        let exchange = try #require(finished)
        #expect(exchange.question == "Pending payments?")
        #expect(exchange.cards == [reply.card])
        #expect(exchange.answer == "Two lakh is pending.")
    }

    @Test func clicksyAudioAfterTheToolsAlsoEndsTheWait() {
        var turn = LiveTurn()
        turn.toolCallsStarted(2)
        turn.toolCallAnswered()
        turn.clicksySpoke()
        #expect(turn.isWaitingForTools)
        turn.toolCallAnswered()
        turn.clicksySpoke()
        #expect(!turn.isWaitingForTools)
    }

    @Test func aToolResultFromAnEndedTurnIsNotShownUnderTheNextOne() {
        var turn = LiveTurn()
        let first = turn.number
        _ = turn.heardOwner("Pending payments?")
        _ = turn.finish()
        turn.add(reply, toTurn: first)
        _ = turn.heardOwner("Tomorrow?")
        turn.heardClicksy("Nothing booked")
        #expect(turn.finish()?.cards == [])
    }
}

@Suite(.serialized) struct LiveClientTests {
    @Test func fetchesALiveGrantFromTheToolsService() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in
            (200, json(["token": "auth_tokens/t1", "model": "gemini-live", "expiresAt": "2026-12-16T03:40:00.000Z", "nonce": "0123456789abcdef0123456789abcdef"]))
        }
        let client = ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)
        let grant = try await client.liveToken()
        #expect(grant.token == "auth_tokens/t1")
        #expect(grant.nonce == "0123456789abcdef0123456789abcdef")
        #expect(network.requests.first?.url?.absoluteString == "https://tools.example.test/v1/live/token")
        #expect(network.requests.first?.value(forHTTPHeaderField: "X-Google-Access-Token") == "access-1")
    }

    @Test func marksToolCallsFromALiveSessionAndReadsTheModelView() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in
            (200, json(["tool": "getPendingPayments", "result": ["totalOutstanding": 22_000_000], "source": [], "warnings": [],
                        "syncedAt": "2026-12-16T03:30:00.000Z", "modelResult": "<sheet-data-n>x</sheet-data-n>"]))
        }
        let client = ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)
        let response = try await client.runTool("getPendingPayments", input: [:], liveNonce: "n")
        #expect(network.requests.first?.value(forHTTPHeaderField: "X-Clicksy-Live-Nonce") == "n")
        #expect(response.modelResult == "<sheet-data-n>x</sheet-data-n>")
        _ = try await client.runTool("getPendingPayments")
        #expect(network.requests.last?.value(forHTTPHeaderField: "X-Clicksy-Live-Nonce") == nil)
    }
}
