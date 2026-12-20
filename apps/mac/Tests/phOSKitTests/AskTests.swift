import Foundation
import Testing
@testable import phOSKit

@Suite struct RupeesTests {
    @Test(arguments: [
        (0, "₹0"), (100, "₹1"), (99_900, "₹999"), (100_000, "₹1,000"), (34_500_000, "₹3,45,000"),
        (1_234_567_800, "₹1,23,45,678"), (16_000_050, "₹1,60,000.50"), (-500_000, "-₹5,000"),
    ])
    func formatsPaiseInTheIndianSystem(paise: Int, expected: String) {
        #expect(Rupees.format(paise: paise) == expected)
    }
}

private func card(_ tool: String, _ result: JSONValue, tab: String = "Payments", warnings: [String] = []) -> AnswerCard {
    AnswerCard(tool: tool, result: result, source: [SheetSource(spreadsheetId: "s1", tab: tab)], warnings: warnings)
}

@Suite struct QueryCardTests {
    let grouped: JSONValue = .object([
        "kind": .string("ok"), "tab": .string("Shoot & Job Tracking"), "matchedCount": .number(5), "groupBy": .string("Photo Editing Status"),
        "groups": .array([
            .object(["value": .string("Completed"), "count": .number(2)]),
            .object(["value": .string("In progress"), "count": .number(2)]),
            .object(["value": .string("Review"), "count": .number(1)]),
        ]),
    ])

    @Test func showsCountsPerStatusInTheOwnersOwnWords() {
        let display = CardPresenter.present(card("queryRows", grouped, tab: "Sheet1"))
        #expect(display.title == "Shoot & Job Tracking")
        #expect(display.figures == [CardDisplay.Figure(label: "Rows", value: "5")])
        #expect(display.items == ["Completed: 2", "In progress: 2", "Review: 1"])
        #expect(AnswerSentence.make(for: card("queryRows", grouped)) == "Rows: 5. Completed: 2. In progress: 2. Review: 1.")
    }

    @Test func listsRowsByTheirFirstCellsAndNamesAMissingTotal() {
        let row: JSONValue = .object(["row": .number(2), "cells": .array([
            .object(["column": .string("Customer Name"), "value": .string("Arun Nair")]),
            .object(["column": .string("Expected Delivery"), "value": .string("2026-12-18")]),
        ])])
        let result: JSONValue = .object(["kind": .string("ok"), "tab": .string("Jobs"), "matchedCount": .number(1), "rows": .array([row]),
                                         "sumColumn": .string("Album Value"), "sum": .null])
        let display = CardPresenter.present(card("queryRows", result))
        #expect(display.items == ["Arun Nair · 18 Dec 2026"])
        #expect(display.figures.last == CardDisplay.Figure(label: "Total Album Value", value: "No amounts"))
    }

    @Test func explainsAColumnThatIsNotInTheTab() {
        let result: JSONValue = .object(["kind": .string("unknown_column"), "tab": .string("Jobs"), "column": .string("Stage")])
        #expect(AnswerSentence.make(for: card("queryRows", result)) == "Jobs has no column named Stage.")
    }
}

@Suite struct CardPresenterTests {
    @Test func saysSoWhenAWeekHasNoShoots() {
        let display = CardPresenter.present(card("getUpcomingBookings", .object(["kind": .string("ok"), "from": .string("2026-12-16"), "events": .array([])])))
        #expect(display.message == "No shoots in this period")
    }

    @Test func namesTheSpreadsheetNotItsSheet1Tab() {
        let source = SheetSource(spreadsheetId: "s1", tab: "Sheet1", name: "Booking Register")
        let display = CardPresenter.present(AnswerCard(tool: "getUpcomingBookings", result: .object(["kind": .string("ok"), "events": .array([])]), source: [source], warnings: []))
        #expect(display.sourceTabs == ["Booking Register"])
    }

    @Test func showsMoneyFiguresAndOneLinePerRecord() {
        let display = CardPresenter.present(card("getOverduePayments", .object([
            "kind": .string("ok"), "totalOverdue": .number(16_000_000),
            "bookings": .array([.object(["clientName": .string("Rahul Verma"), "overdue": .number(16_000_000)])]),
        ])))
        #expect(display.title == "Overdue payments")
        #expect(display.figures == [.init(label: "Total overdue", value: "₹1,60,000")])
        #expect(display.items == ["Rahul Verma · Overdue ₹1,60,000"])
        #expect(display.sourceTabs == ["Payments"])
    }

    @Test func namesMissingDataInsteadOfShowingZero() {
        let display = CardPresenter.present(card("getPendingPayments", .object(["kind": .string("no_records")])))
        #expect(display.message == "No records found in your Payments sheet")
        #expect(display.figures.isEmpty)
    }

    @Test func turnsAmbiguityIntoChoicesThatTellNamesApart() {
        let display = CardPresenter.present(card("searchClient", .object([
            "kind": .string("ambiguous"), "query": .string("Priya"),
            "matches": .array([
                .object(["name": .string("Priya Sharma"), "phone": .string("98450 11111")]),
                .object(["name": .string("Priya Sharma"), "phone": .string("98450 22222")]),
            ]),
        ]), tab: "Clients"))
        #expect(display.choices == ["Priya Sharma (98450 11111)", "Priya Sharma (98450 22222)"])
        #expect(display.items.isEmpty)
    }

    @Test func flagsATabThatNeedsRemapping() {
        let display = CardPresenter.present(card("getPendingPayments", .object([
            "kind": .string("needs_remap"), "tabs": .array([.object(["tab": .string("Payments")])]),
        ])))
        #expect(display.needsRemap)
        #expect(display.message == "The columns in Payments changed. phOS is reading it again, so ask again in a minute")
    }

    @Test func showsADraftAsWritten() {
        let display = CardPresenter.present(card("draftMessage", .object(["kind": .string("draft"), "text": .string("Dear Priya, ₹20,000 is due")])))
        #expect(display.draft == "Dear Priya, ₹20,000 is due")
    }

    @Test func capsLongListsAndCountsTheRest() {
        let rows = (1...9).map { JSONValue.object(["clientName": .string("Client \($0)"), "date": .string("2026-12-1\($0 % 10)")]) }
        let display = CardPresenter.present(card("getUpcomingBookings", .object(["kind": .string("ok"), "events": .array(rows)])))
        #expect(display.items.count == 6)
        #expect(display.moreCount == 3)
        #expect(display.items.first == "Client 1 · 11 Dec 2026")
    }
}

@Suite struct ConversationTests {
    @Test func sendsAtMostTenRecentTurnsWithinTheLengthLimit() {
        var conversation = Conversation()
        for index in 1...12 { conversation.append(.init(role: index % 2 == 1 ? .user : .assistant, text: "turn \(index)")) }
        conversation.append(.init(role: .assistant, text: String(repeating: "x", count: 5000)))
        let turns = conversation.turns
        #expect(turns.count == 10)
        #expect(turns.first?.text == "turn 4")
        #expect(turns.last?.text.count == 4000)
    }
}

@Suite struct RetryTests {
    @Test func dropsOnlyAnUnansweredTrailingQuestion() {
        var conversation = Conversation()
        conversation.append(.init(role: .user, text: "Who owes?"))
        conversation.append(.init(role: .assistant, text: "Rahul"))
        conversation.dropUnanswered("Who owes?")
        #expect(conversation.entries.count == 2)
        conversation.append(.init(role: .user, text: "And tomorrow?"))
        conversation.dropUnanswered("And tomorrow?")
        #expect(conversation.entries.map(\.text) == ["Who owes?", "Rahul"])
    }
}

@Suite(.serialized) struct EncryptedCacheTests {
    private func makeCache() -> (EncryptedCache<CachedState>, URL, KeychainStore) {
        let file = FileManager.default.temporaryDirectory.appending(path: "phos-cache-\(UUID().uuidString).bin")
        let keychain = makeKeychain()
        return (EncryptedCache<CachedState>(file: file, keychain: keychain), file, keychain)
    }

    private let sample = CachedState(briefing: ToolResponse(tool: "getDailyBriefing", result: .object(["overdue": .string("Rahul Verma owes ₹1,60,000")]),
                                                            source: [], syncedAt: Date(timeIntervalSince1970: 1_797_391_800), warnings: []))

    // Caches written before S1 also held the conversation; loading one must bring back the briefing and no old questions
    @Test func loadsALegacyCacheWithoutItsConversation() throws {
        let legacy = Data(#"{"conversation":{"entries":[{"id":"7C1B2C1E-0000-4000-8000-000000000001","role":"user","text":"Who owes money?","cards":[]}]}}"#.utf8)
        let state = try JSONDecoder().decode(CachedState.self, from: legacy)
        #expect(state == CachedState())
        #expect(String(decoding: try JSONEncoder().encode(state), as: UTF8.self).contains("conversation") == false)
    }

    @Test func roundTripsAndStoresNoPlainText() throws {
        let (cache, file, _) = makeCache()
        defer { try? cache.wipe() }
        try cache.save(sample)
        #expect(try cache.load() == sample)
        let raw = try Data(contentsOf: file)
        #expect(raw.range(of: Data("Rahul".utf8)) == nil)
    }

    @Test func returnsNothingBeforeAnythingIsSaved() throws {
        let (cache, _, _) = makeCache()
        #expect(try cache.load() == nil)
    }

    @Test func removesATamperedFileAndReportsIt() throws {
        let (cache, file, _) = makeCache()
        defer { try? cache.wipe() }
        try cache.save(sample)
        var raw = try Data(contentsOf: file)
        raw[raw.count - 1] ^= 0xFF
        try raw.write(to: file)
        #expect(throws: CacheError.self) { try cache.load() }
        #expect(!FileManager.default.fileExists(atPath: file.path))
    }

    @Test func wipeRemovesTheFileAndItsKey() throws {
        let (cache, file, keychain) = makeCache()
        try cache.save(sample)
        try cache.wipe()
        #expect(!FileManager.default.fileExists(atPath: file.path))
        #expect(try keychain.data(for: "cache-key") == nil)
    }
}

@Suite struct ErrorCopyTests {
    @Test func offersRetryWhenTheServiceIsDown() {
        let copy = ErrorCopy(ToolsError.service(status: 503, code: "AI_UNAVAILABLE", message: "x", correlationId: "c-9"))
        #expect(copy.message == ErrorCopy.serviceDown)
        #expect(copy.canRetry)
        #expect(copy.correlationId == "c-9")
    }

    @Test func tellsTheOwnerPhOSIsReadingAgainWhenColumnsChanged() {
        let copy = ErrorCopy(ToolsError.service(status: 409, code: "MAPPING_INVALID", message: "x", correlationId: nil))
        #expect(copy.message.contains("reading your folder again"))
        #expect(copy.canRetry)
    }

    @Test func keepsTheWorkersOwnerFacingMessage() {
        let copy = ErrorCopy(ToolsError.service(status: 422, code: "TAB_TOO_LARGE", message: "The tab Payments has more than 10,000 rows", correlationId: nil))
        #expect(copy.message == "The tab Payments has more than 10,000 rows")
    }
}

@Suite struct BriefingPresenterTests {
    let display = BriefingPresenter.present(briefingFixture)

    private func section(_ title: String) -> BriefingDisplay.Section? { display.sections.first { $0.title == title } }

    @Test func listsTheShootsAndDuesInTheFixture() {
        #expect(display.date == "16 Dec 2026")
        #expect(section("Upcoming shoots")?.lines == ["16 Dec 2026 · Wedding · Anita Rao", "17 Dec 2026 · Reception · Rahul Verma"])
        #expect(section("Payments due in 7 days")?.total == "₹50,000")
        #expect(section("Payments due in 7 days")?.lines == ["Anita Rao · Event day · ₹50,000 · due 18 Dec 2026"])
        #expect(section("Overdue payments")?.lines == ["Rahul Verma · ₹1,60,000 overdue"])
        #expect(display.sections.map(\.title) == ["Upcoming shoots", "Payments due in 7 days", "Overdue payments", "Deliveries at risk"])
    }

    @Test func marksATentativeShoot() {
        let shoot = JSONValue.object(["clientName": .string("Priya Deshmukh"), "date": .string("2026-12-17"), "type": .string("Birthday"),
                                      "bookingStatus": .string("tentative")])
        #expect(BriefingPresenter.shootLine(shoot) == "17 Dec 2026 · Birthday · Priya Deshmukh · tentative")
    }

    @Test func leavesOutTheEventWhenAShootHasNone() {
        let shoot = JSONValue.object(["clientName": .string("TechNova Corp Event"), "date": .string("2026-12-18"), "type": .null])
        #expect(BriefingPresenter.shootLine(shoot) == "18 Dec 2026 · TechNova Corp Event")
    }

    @Test func tellsNothingDueApartFromNoRecords() {
        #expect(section("Deliveries at risk")?.note == "No deliveries at risk")
        let noSchedule = BriefingPresenter.present(.object(["date": .string("2026-12-16"), "upcomingShoots": .null]))
        #expect(noSchedule.sections.first?.note == "No schedule sheet mapped")
    }

    @Test func speaksOnlySectionsWithSomethingInThem() {
        #expect(display.spokenSummary.contains("Overdue payments: ₹1,60,000"))
        #expect(!display.spokenSummary.contains("Deliveries at risk"))
    }
}
