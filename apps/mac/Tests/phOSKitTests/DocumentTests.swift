import Foundation
import Testing
@testable import phOSKit

nonisolated(unsafe) private let paymentChange: [String: Any] = [
    "tool": "addPayment", "args": ["fields": ["clientName": "Meera Iyer", "amount": "20000"]],
    "proposal": [
        "kind": "proposal", "id": "0b6c3a52-6f0e-4d5e-9a51-3f7a3c1d2e4f", "action": "create", "entity": "Payment",
        "spreadsheet": "s1", "tab": "Payments", "tabName": "Payments", "row": NSNull(),
        "cells": [["header": "Amount Paid", "column": "C", "before": NSNull(), "after": "₹20,000", "value": 20000]],
        "summary": "New payment for Meera Iyer in Payments", "warnings": [],
    ],
]

private func writeFile(_ name: String, bytes: Int) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "phos-drop-\(UUID().uuidString)-\(name)")
    try Data(repeating: 0x41, count: bytes).write(to: url)
    return url
}

private func problem(of urls: [URL]) -> DocumentDrop.Problem? {
    if case .failure(let problem) = DocumentDrop.load(urls) { return problem }
    return nil
}

@Suite struct DocumentDropTests {
    @Test func loadsOnePhotoOrPDF() throws {
        let url = try writeFile("invite.JPG", bytes: 2_000)
        guard case .success(let file) = DocumentDrop.load([url]) else { Issue.record("expected the file"); return }
        #expect(file.data.count == 2_000)
        #expect(file.name.hasSuffix("invite.JPG"))
    }

    @Test func refusesAnUnsupportedFileWithItsName() throws {
        let url = try writeFile("quote.xlsx", bytes: 10)
        guard case .failure(let problem) = DocumentDrop.load([url]) else { Issue.record("expected a refusal"); return }
        #expect(problem.message.contains("photos, screenshots and PDFs only"))
        #expect(problem.message.contains("quote.xlsx"))
    }

    @Test func refusesAFileOverTenMegabytesBeforeSendingIt() throws {
        let url = try writeFile("scan.pdf", bytes: DocumentDrop.maxBytes + 1)
        #expect(problem(of: [url]) == .tooLarge(name: url.lastPathComponent))
    }

    @Test func refusesSeveralFilesOrNone() throws {
        let one = try writeFile("a.png", bytes: 10)
        let two = try writeFile("b.png", bytes: 10)
        #expect(problem(of: [one, two]) == .several)
        #expect(problem(of: []) == .several)
    }

    @Test func saysAnEmptyOrMissingFileCannotBeOpened() throws {
        let empty = try writeFile("blank.png", bytes: 0)
        #expect(problem(of: [empty]) == .unreadable(name: empty.lastPathComponent))
        let missing = FileManager.default.temporaryDirectory.appending(path: "phos-missing-\(UUID().uuidString).png")
        #expect(problem(of: [missing]) == .unreadable(name: missing.lastPathComponent))
    }
}

@Suite struct DocumentReadingTests {
    @Test func writesTheAnswerFromTheReadingWithDatesAndQuestions() throws {
        let reading = try JSONDecoder().decode(DocumentReading.self, from: json([
            "kind": "booking", "changes": [paymentChange, paymentChange],
            "questions": ["What time is the Sangeet? The document shows \"evening\""], "schedule": ["14 Feb 2027 is free"],
        ]))
        #expect(reading.changes.count == 2)
        #expect(reading.answer == "This looks like an invitation. phOS found 2 changes to review, one at a time.\n14 Feb 2027 is free\nWhat time is the Sangeet? The document shows \"evening\"")
    }

    @Test func saysNothingWasAddedForADocumentOfNoKnownKind() throws {
        let reading = try JSONDecoder().decode(DocumentReading.self, from: json(["kind": "unknown", "changes": [], "questions": [], "schedule": []]))
        #expect(reading.answer.contains("phOS added nothing"))
    }
}

@Suite(.serialized) struct DocumentClientTests {
    @Test func sendsTheFileAsItIsAndDecodesTheProposals() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, json(["kind": "payment", "changes": [paymentChange], "questions": [], "schedule": []])) }
        let client = ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)
        let file = Data([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
        let reading = try await client.readDocument(file)
        let request = try #require(network.requests.last)
        #expect(request.url?.absoluteString == "https://tools.example.test/v1/documents/read")
        #expect(request.httpBody == file)
        #expect(request.value(forHTTPHeaderField: "Content-Type") == nil)
        #expect(reading.changes.first?.proposal.summary == "New payment for Meera Iyer in Payments")
    }

    @Test func offlineIsReportedAsOffline() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (-1, Data()) }
        let client = ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)
        await #expect(throws: ToolsError.offline) { try await client.readDocument(Data([1])) }
    }
}
