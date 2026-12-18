import Foundation
import Testing
@testable import phOSKit

nonisolated(unsafe) private let proposalJSON: [String: Any] = [
    "kind": "proposal", "id": "0b6c3a52-6f0e-4d5e-9a51-3f7a3c1d2e4f", "action": "create", "entity": "Payment",
    "spreadsheet": "s1", "tab": "Payments", "tabName": "Studio 2026 › Payments", "row": NSNull(),
    "cells": [["header": "Client Name", "column": "A", "before": NSNull(), "after": "Meera Iyer", "value": "'Meera Iyer"],
              ["header": "Amount Paid", "column": "C", "before": NSNull(), "after": "₹20,000", "value": 20000]],
    "summary": "New payment for Meera Iyer in Payments", "warnings": [],
]

nonisolated(unsafe) private let changeJSON: [String: Any] = ["tool": "addPayment", "args": ["fields": ["clientName": "Meera Iyer", "amount": "20000"]], "proposal": proposalJSON]

private func makeChange() throws -> ProposedChange {
    try JSONDecoder().decode(ProposedChange.self, from: json(changeJSON))
}

/// Records every apply call; the reply is set per test
private actor ApplyLog {
    var calls: [ProposedChange] = []

    func record(_ change: ProposedChange) { calls.append(change) }
}

@MainActor
private func makeConfirmation(_ log: ApplyLog, result: ApplyResult = .saved(row: 6, link: nil, warnings: [], notConfirmed: []),
                              error: ToolsError? = nil, isAllowed: Bool = true) -> ChangeConfirmation {
    ChangeConfirmation(apply: { change in
        await log.record(change)
        if let error { throw error }
        return result
    }, authorize: { isAllowed })
}

@Suite @MainActor struct ChangeConfirmationTests {
    @Test func sendsNothingUntilConfirm() async throws {
        let log = ApplyLog()
        let confirmation = makeConfirmation(log)
        confirmation.show(try makeChange(), under: UUID())
        #expect(await log.calls.isEmpty)
        #expect(confirmation.state == .review(notice: nil))
    }

    @Test func tellsHowAConfirmEndedOnlyAfterTheCardShowsIt() async throws {
        let log = ApplyLog()
        let confirmation = makeConfirmation(log)
        var seen: [ChangeConfirmation.State] = []
        confirmation.onSaved = { _ in seen.append(confirmation.state) }
        confirmation.onResult = { seen.append($0) }
        confirmation.show(try makeChange(), under: UUID())
        await confirmation.confirm()
        #expect(seen == [.applying, .saved(row: 6, link: nil, warnings: [])])
    }

    @Test func confirmTappedTwiceSendsOneApply() async throws {
        let log = ApplyLog()
        let confirmation = makeConfirmation(log)
        confirmation.show(try makeChange(), under: UUID())
        async let first: Void = confirmation.confirm()
        async let second: Void = confirmation.confirm()
        _ = await (first, second)
        await confirmation.confirm()
        #expect(await log.calls.count == 1)
        #expect(confirmation.state == .saved(row: 6, link: nil, warnings: []))
    }

    @Test func discardDropsTheProposalAndConfirmThenSendsNothing() async throws {
        let log = ApplyLog()
        let confirmation = makeConfirmation(log)
        confirmation.show(try makeChange(), under: UUID())
        confirmation.discard()
        await confirmation.confirm()
        #expect(confirmation.change == nil)
        #expect(await log.calls.isEmpty)
    }

    @Test func savedRefreshesTheCopyOfThatSpreadsheet() async throws {
        let confirmation = makeConfirmation(ApplyLog())
        var refreshed: [String] = []
        confirmation.onSaved = { refreshed.append($0) }
        confirmation.show(try makeChange(), under: UUID())
        await confirmation.confirm()
        #expect(refreshed == ["s1"])
    }

    @Test func sendsTheProposalBackExactlyAsShown() async throws {
        let log = ApplyLog()
        let confirmation = makeConfirmation(log)
        let change = try makeChange()
        confirmation.show(change, under: UUID())
        await confirmation.confirm()
        let sent = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(await log.calls[0]))
        #expect(sent == (try JSONDecoder().decode(JSONValue.self, from: json(changeJSON))))
        #expect(sent["proposal"]?["row"] == .null)
    }

    @Test func touchIDRefusedSendsNothingAndKeepsTheCard() async throws {
        let log = ApplyLog()
        let confirmation = makeConfirmation(log, isAllowed: false)
        confirmation.show(try makeChange(), under: UUID())
        await confirmation.confirm()
        #expect(await log.calls.isEmpty)
        #expect(confirmation.state == .review(notice: nil))
    }

    @Test func offlineSaysNothingWasSavedAndLetsTheOwnerTryAgain() async throws {
        let confirmation = makeConfirmation(ApplyLog(), error: .offline)
        confirmation.show(try makeChange(), under: UUID())
        await confirmation.confirm()
        #expect(confirmation.state == .review(notice: ChangeConfirmation.offlineNotice))
    }

    @Test func rowChangedShowsTheFreshProposalToConfirmAgain() async throws {
        var fresh = proposalJSON
        fresh["id"] = "1b6c3a52-6f0e-4d5e-9a51-3f7a3c1d2e4f"
        fresh["summary"] = "Fresh"
        let plan = try JSONDecoder().decode(JSONValue.self, from: json(fresh))
        let confirmation = makeConfirmation(ApplyLog(), result: .rowChanged(.proposal(plan)))
        var refreshed = 0
        confirmation.onSaved = { _ in refreshed += 1 }
        confirmation.show(try makeChange(), under: UUID())
        await confirmation.confirm()
        #expect(confirmation.state == .review(notice: ChangeConfirmation.rowChangedNotice))
        #expect(confirmation.change?.proposal.summary == "Fresh")
        #expect(confirmation.change?.tool == "addPayment")
        #expect(refreshed == 0)
    }
}

@Suite struct ChangeReplyTests {
    @Test func titlesSayWhatChangesInPlainWords() throws {
        #expect(try makeChange().proposal.title == "Record a payment")
        var cancel = proposalJSON
        cancel["action"] = "cancel"
        cancel["entity"] = "Booking"
        #expect(try JSONDecoder().decode(Proposal.self, from: json(cancel)).title == "Cancel booking")
        var enquiry = proposalJSON
        enquiry["entity"] = "Enquiry"
        #expect(try JSONDecoder().decode(Proposal.self, from: json(enquiry)).title == "Add an enquiry")
        var row = proposalJSON
        row["action"] = "update"
        row["entity"] = NSNull()
        #expect(try JSONDecoder().decode(Proposal.self, from: json(row)).title == "Change a row")
    }

    @Test func readsEveryApplyOutcome() throws {
        let saved = try ApplyResult(JSONDecoder().decode(JSONValue.self, from: json([
            "outcome": "WRITE_NOT_CONFIRMED", "row": 6, "link": "https://docs.google.com/spreadsheets/d/s1/edit#gid=0&range=A6",
            "warnings": [], "sheetHolds": [["header": "Amount Paid", "holds": "20000"]], "proposal": proposalJSON,
        ])))
        #expect(saved == .saved(row: 6, link: URL(string: "https://docs.google.com/spreadsheets/d/s1/edit#gid=0&range=A6"), warnings: [], notConfirmed: ["Amount Paid shows 20000"]))
        #expect(try ApplyResult(JSONDecoder().decode(JSONValue.self, from: json(["outcome": "ALREADY_APPLIED", "firstResult": "SAVED", "change": "x"]))) == .alreadySaved)
        let refused = try ApplyResult(JSONDecoder().decode(JSONValue.self, from: json([
            "outcome": "ROW_CHANGED", "plan": ["kind": "ambiguous", "query": "Sana", "message": "2 bookings match", "matches": [["row": 4, "label": "Sana Khan, 5 Mar"], ["row": 5, "label": "Sana Khan, 9 Mar"]]],
        ])))
        guard case .rowChanged(.refusal(let refusal)) = refused else { Issue.record("expected a refusal"); return }
        #expect(refusal.choices == ["Sana Khan, 5 Mar", "Sana Khan, 9 Mar"])
    }

    @Test func askReplyCarriesTheChangeToConfirm() throws {
        let reply = try JSONDecoder().decode(AskResponse.self, from: json([
            "answer": "New payment for Meera Iyer in Payments. Tap Confirm to save.", "cards": [], "sources": [],
            "syncedAt": "2026-12-16T03:30:00.000Z", "change": changeJSON,
        ]))
        #expect(reply.change?.tool == "addPayment")
        #expect(reply.change?.proposal.cells.map(\.after) == ["Meera Iyer", "₹20,000"])
    }

    @Test func liveTurnKeepsTheLatestPlanOfTheTurn() throws {
        var turn = LiveTurn()
        let plan = try JSONDecoder().decode(JSONValue.self, from: json(proposalJSON))
        turn.heardOwner("Record 20,000 from Meera")
        try turn.add(.proposal(plan), tool: "addPayment", args: .object([:]), toTurn: turn.number)
        #expect(turn.hasChange(inTurn: turn.number))
        let exchange = turn.finish()
        #expect(exchange?.change?.proposal.summary == "New payment for Meera Iyer in Payments")
        #expect(exchange?.refusal == nil)
    }
}

@Suite struct ChangeFailureTests {
    @Test func aProposalThatCannotBeReadIsAnErrorNotAMissingCard() {
        var turn = LiveTurn()
        turn.heardOwner("Record 20,000 from Meera")
        #expect(throws: (any Error).self) {
            try turn.add(.proposal(.object(["kind": .string("proposal")])), tool: "addPayment", args: .object([:]), toTurn: turn.number)
        }
        #expect(!turn.hasChange(inTurn: turn.number))
    }

    @Test func opensOnlyGoogleSheetsLinks() {
        #expect(sheetLink("https://docs.google.com/spreadsheets/d/s1/edit#gid=0&range=A4") != nil)
        #expect(sheetLink("javascript:alert(1)") == nil)
        #expect(sheetLink("https://evil.example/spreadsheets/d/s1") == nil)
    }

    @Test @MainActor func aTimeoutNeverSaysNothingWasSaved() async throws {
        let timedOut = ToolsError.service(status: 504, code: "TIMED_OUT", message: "phOS took too long to answer. Try again in a minute", correlationId: nil)
        let confirmation = makeConfirmation(ApplyLog(), error: timedOut)
        confirmation.show(try makeChange(), under: UUID())
        await confirmation.confirm()
        #expect(confirmation.state == .review(notice: ChangeConfirmation.unknownNotice))
    }
}

@Suite(.serialized) struct ChangeClientTests {
    @Test func proposesWithTheLiveNonceAndAppliesTheChangeAsShown() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { request, _ in
            if request.url?.path().hasSuffix("propose") == true { return (200, json(["plan": proposalJSON, "args": ["who": "Meera"], "modelResult": "<sheet-data-n>x</sheet-data-n>"])) }
            return (200, json(["outcome": "SAVED", "row": 6, "link": "https://docs.google.com/spreadsheets/d/s1/edit", "warnings": [], "proposal": proposalJSON]))
        }
        let client = ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)
        let proposed = try await client.proposeChange("addPayment", args: .object([:]), liveNonce: "n")
        #expect(network.requests.first?.value(forHTTPHeaderField: "X-Clicksy-Live-Nonce") == "n")
        #expect(proposed.modelResult == "<sheet-data-n>x</sheet-data-n>")
        #expect(proposed.args == .object(["who": .string("Meera")]))
        let result = try await client.applyChange(try makeChange())
        #expect(network.requests.last?.url?.absoluteString == "https://tools.example.test/v1/changes/apply")
        guard case .saved(let row, _, _, _) = result else { Issue.record("expected saved"); return }
        #expect(row == 6)
    }
}
