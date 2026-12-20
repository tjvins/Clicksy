import Foundation
import Testing
@testable import phOSKit

nonisolated(unsafe) let suggestionJSON: [String: Any] = [
    "spreadsheets": [[
        "spreadsheetId": "sheet-1", "title": "Studio 2026", "tabCount": 2,
        "tabs": [
            [
                "tab": "Payments", "headerRow": 2, "headers": ["Client", "Amount Paid", "Date"],
                "structureHash": String(repeating: "a", count: 64),
                "candidates": [[
                    "entity": "Payment", "missingRequired": [],
                    "suggestions": [
                        ["field": "clientName", "header": "Client", "confidence": "high"],
                        ["field": "amount", "header": "Amount Paid", "confidence": "high"],
                    ],
                    "fields": [
                        ["field": "clientName", "required": true, "type": "text"],
                        ["field": "amount", "required": true, "type": "money"],
                        ["field": "date", "required": false, "type": "date"],
                    ],
                ]],
            ],
            ["tab": "Notes", "headerRow": NSNull(), "headers": [], "structureHash": NSNull(), "candidates": []],
        ],
    ]],
]

@Suite(.serialized) struct ToolsClientTests {
    @Test func sendsIdentityAndDriveTokensAndDecodesTheAnswer() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in
            (200, json(["answer": "Priya owes ₹1,60,000", "cards": [["tool": "getPendingPayments", "result": ["kind": "ok", "totalOutstanding": 16_000_000],
                        "source": [["spreadsheetId": "sheet-1", "tab": "Payments"]], "warnings": []]],
                        "sources": [["spreadsheetId": "sheet-1", "tab": "Payments"]], "syncedAt": "2026-12-16T03:30:00.123Z"]))
        }
        let client = ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)

        let reply = try await client.ask(question: "Who owes money?", turns: [AskTurn(role: .user, text: "hi")])

        let request = try #require(network.requests.first)
        #expect(request.url?.absoluteString == "https://tools.example.test/v1/ask")
        let bearer = try #require(request.value(forHTTPHeaderField: "Authorization"))
        #expect(bearer.hasPrefix("Bearer "))
        #expect(emailFromIDToken(String(bearer.dropFirst(7))) == "owner@studio.test")
        #expect(request.value(forHTTPHeaderField: "X-Google-Access-Token") == "access-1")
        #expect(reply.cards.first?.result["totalOutstanding"]?.paise == 16_000_000)
        #expect(abs(reply.syncedAt.timeIntervalSince1970 - 1_797_391_800.123) < 0.001)
    }

    @Test func turnsTheServiceErrorShapeIntoACodeWithItsCorrelationId() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in
            (409, json(["error": ["code": "MAPPING_MISSING", "message": "Finish setup", "correlationId": "c-1"]]))
        }
        let client = ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)

        await #expect(throws: ToolsError.service(status: 409, code: "MAPPING_MISSING", message: "Finish setup", correlationId: "c-1")) {
            try await client.runTool("getPendingPayments")
        }
        #expect(ToolsError.service(status: 409, code: "MAPPING_MISSING", message: "", correlationId: nil).needsMappingReview)
    }

    @Test func reportsASlowServiceAsSlowNotOffline() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (-2, Data()) }
        let client = ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)

        await #expect(throws: ToolsError.service(status: 504, code: "TIMED_OUT", message: "phOS took too long to answer. Try again in a minute", correlationId: nil)) {
            try await client.runTool("getDailyBriefing")
        }
    }

    @Test func reportsOfflineWhenTheNetworkIsDown() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (-1, Data()) }
        let client = ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)

        await #expect(throws: ToolsError.offline) { try await client.runTool("getDailyBriefing") }
    }

    @Test func refusesWithoutAConnection() async throws {
        let network = StubNetwork { _, _ in (200, Data()) }
        let account = GoogleAccount(keychain: makeKeychain(), client: GoogleTokenClient(config: testConfig, session: network.session))
        let client = ToolsClient(baseURL: testConfig.toolsURL, account: account, session: network.session)

        await #expect(throws: ToolsError.notConnected) { try await client.runTool("getDailyBriefing") }
        #expect(network.requests.isEmpty)
    }
}

@Suite(.serialized) struct DriveAppDataTests {
    @Test func createsTheFileInTheAppDataFolderOnFirstWrite() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { request, _ in
            request.httpMethod == "GET" ? (200, json(["files": []])) : (200, json(["id": "new"]))
        }
        let drive = DriveAppData(account: account, session: network.session)

        try await drive.write(mappingFileName, data: Data("{}".utf8))

        let create = try #require(network.requests.last)
        #expect(create.httpMethod == "POST")
        #expect(create.url?.absoluteString.contains("uploadType=multipart") == true)
        #expect(String(decoding: create.httpBody ?? Data(), as: UTF8.self).contains("\"appDataFolder\""))
        let list = try #require(network.requests.first?.url)
        #expect(URLComponents(url: list, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "spaces" }?.value == "appDataFolder")
    }

    @Test func updatesTheExistingFileInPlace() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { request, _ in
            request.httpMethod == "GET" ? (200, json(["files": [["id": "f1"]]])) : (200, json(["id": "f1"]))
        }
        let drive = DriveAppData(account: account, session: network.session)

        try await drive.write(settingsFileName, data: Data("{}".utf8))

        #expect(network.requests.last?.httpMethod == "PATCH")
        #expect(network.requests.last?.url?.path == "/upload/drive/v3/files/f1")
    }

    @Test func readsNothingWhenTheFileDoesNotExist() async throws {
        let account = try await connectedAccount()
        let network = StubNetwork { _, _ in (200, json(["files": []])) }
        #expect(try await DriveAppData(account: account, session: network.session).read(mappingFileName) == nil)
    }
}

@Suite struct MappingReviewTests {
    let response = try! JSONDecoder().decode(MappingSuggestionResponse.self, from: json(suggestionJSON))

    @Test func startsEachTabOnItsBestCandidateAndSkipsTabsWithoutHeaders() {
        let tabs = MappingReview.tabs(from: response)
        #expect(tabs.map(\.entity) == ["Payment", nil])
        #expect(tabs[0].columns == ["clientName": "Client", "amount": "Amount Paid"])
    }

    @Test func buildsAProfileTheWorkerSchemaAccepts() throws {
        var tabs = MappingReview.tabs(from: response)
        tabs[0].setColumn("Date", for: "date")
        let profile = try JSONSerialization.jsonObject(with: MappingReview.profile(from: tabs, timezone: "Asia/Kolkata")) as? [String: Any]
        #expect(profile?["version"] as? Int == 1)
        #expect(profile?["timezone"] as? String == "Asia/Kolkata")
        let sheets = profile?["sheets"] as? [[String: Any]]
        #expect(sheets?.count == 1)
        #expect(sheets?.first?["entity"] as? String == "Payment")
        #expect(sheets?.first?["headerRow"] as? Int == 2)
        #expect(sheets?.first?["dateFormat"] as? String == "DD/MM/YYYY")
        #expect(sheets?.first?["currency"] as? String == "INR")
        #expect((sheets?.first?["columns"] as? [String: String])?["date"] == "Date")
    }

    @Test func refusesToConfirmWithAnUnmappedRequiredField() {
        var tabs = MappingReview.tabs(from: response)
        tabs[0].setColumn(nil, for: "amount")
        #expect(tabs[0].unmappedRequired == ["amount"])
        #expect(throws: MappingReviewError.unmappedRequired(tab: "Studio 2026", fields: ["amount"])) {
            try MappingReview.profile(from: tabs, timezone: "Asia/Kolkata")
        }
    }

    @Test func namesTheOtherTabsPastTheLimitInsteadOfDroppingThemSilently() {
        let other = MappingReview.tabs(from: response)[0]
        var many = (0..<21).map { _ in
            var tab = other
            tab.choose(entity: nil)
            return tab
        }
        #expect(MappingReview.otherTabsNote(many)?.hasPrefix("phOS reads up to 20 tabs set to Other. Not read: Studio 2026") == true)
        many.removeLast()
        #expect(MappingReview.otherTabsNote(many) == nil)
    }

    @Test func refusesToConfirmWhenNoTabHasHeaders() {
        let tabs = MappingReview.tabs(from: response).filter { $0.headerRow == nil }
        #expect(throws: MappingReviewError.nothingSelected) { try MappingReview.profile(from: tabs, timezone: "Asia/Kolkata") }
    }

    @Test func savesATabWithHeadersButNoRecordKindAsAnOtherTabReadAsWritten() throws {
        var tabs = MappingReview.tabs(from: response)
        tabs[0].choose(entity: nil)
        let profile = try JSONSerialization.jsonObject(with: MappingReview.profile(from: tabs, timezone: "Asia/Kolkata")) as? [String: Any]
        #expect((profile?["sheets"] as? [Any])?.isEmpty == true)
        let others = profile?["otherTabs"] as? [[String: Any]]
        #expect(others?.count == 1)
        #expect(others?.first?["headerRow"] as? Int == 2)
        #expect(others?.first?["dateFormat"] as? String == "DD/MM/YYYY")
        #expect(others?.first?["spreadsheetTitle"] as? String == "Studio 2026")
    }

    @Test func savesTheRecognisedSetupWithNoReview() throws {
        let setup = try MappingReview.automaticProfile(from: response, timezone: "Asia/Kolkata")
        #expect(setup.tabsNotRead.isEmpty)
        let profile = try JSONSerialization.jsonObject(with: setup.profile) as? [String: Any]
        let sheets = profile?["sheets"] as? [[String: Any]]
        #expect(sheets?.first?["entity"] as? String == "Payment")
        #expect((sheets?.first?["columns"] as? [String: String]) == ["clientName": "Client", "amount": "Amount Paid"])
    }

    @Test func readsATabMissingARequiredColumnAsWrittenInsteadOfBlockingSetup() throws {
        var json = suggestionJSON
        var sheets = json["spreadsheets"] as! [[String: Any]]
        var tabs = sheets[0]["tabs"] as! [[String: Any]]
        var payments = tabs[0]
        var candidate = (payments["candidates"] as! [[String: Any]])[0]
        candidate["suggestions"] = [["field": "clientName", "header": "Client", "confidence": "high"]]
        payments["candidates"] = [candidate]
        payments["recommended"] = ["entity": "Payment", "statusWords": []]
        tabs[0] = payments
        sheets[0]["tabs"] = tabs
        json["spreadsheets"] = sheets
        let incomplete = try JSONDecoder().decode(MappingSuggestionResponse.self, from: phOSKitTests.json(json))

        let profile = try JSONSerialization.jsonObject(with: MappingReview.automaticProfile(from: incomplete, timezone: "Asia/Kolkata").profile) as? [String: Any]

        #expect((profile?["sheets"] as? [Any])?.isEmpty == true)
        let others = profile?["otherTabs"] as? [[String: Any]]
        #expect(others?.map { $0["tab"] as? String } == ["Payments"])
    }
}

@Suite struct StudioFolderTests {
    let bookings = PickedFile(id: "sheetBookings01", name: "Bookings")
    let payments = PickedFile(id: "sheetPayments01", name: "Payments")

    @Test func setsUpAgainWhenASheetIsAddedToTheFolder() {
        let settings = StudioSettings(folder: PickedFile(id: "folder01", name: "Studio"), pickedFiles: [bookings], mappingConfirmedAt: Date())
        #expect(settings.needsSetup(for: [payments, bookings]))
    }

    @Test func setsUpAgainWhenASheetIsRemovedFromTheFolder() {
        let settings = StudioSettings(folder: PickedFile(id: "folder01", name: "Studio"), pickedFiles: [bookings, payments], mappingConfirmedAt: Date())
        #expect(settings.needsSetup(for: [bookings]))
    }

    @Test func keepsTheSetupWhenTheFolderIsUnchangedInAnotherOrder() {
        let settings = StudioSettings(folder: PickedFile(id: "folder01", name: "Studio"), pickedFiles: [bookings, payments], mappingConfirmedAt: Date())
        #expect(!settings.needsSetup(for: [payments, bookings]))
    }

    @Test func setsUpWhenTheLastSetupNeverFinished() {
        let settings = StudioSettings(folder: PickedFile(id: "folder01", name: "Studio"), pickedFiles: [bookings])
        #expect(settings.needsSetup(for: [bookings]))
    }

    @Test func keepsTheSheetsItReadsWhenAnOlderSheetIsEditedInAFullFolder() {
        let sheets = (0..<12).map { PickedFile(id: "sheetNumber\(String(format: "%03d", $0))", name: "Sheet \($0)") }
        // The last setup read sheets 0 to 9; sheet 11 was just edited, so Drive lists it first
        let settings = StudioSettings(folder: PickedFile(id: "folder01", name: "Studio"), pickedFiles: Array(sheets[0..<10]), mappingConfirmedAt: Date())
        let choice = settings.sheetsToRead(from: [sheets[11]] + sheets[0..<11])
        #expect(Set(choice.read) == Set(sheets[0..<10]))
        #expect(choice.skipped.map(\.id) == [sheets[11].id, sheets[10].id])
        #expect(!settings.needsSetup(for: choice.read))
    }

    @Test func fillsFreePlacesWithTheNewestSheets() {
        let sheets = (0..<12).map { PickedFile(id: "sheetNumber\(String(format: "%03d", $0))", name: "Sheet \($0)") }
        let choice = StudioSettings(folder: PickedFile(id: "folder01", name: "Studio")).sheetsToRead(from: sheets)
        #expect(choice.read == Array(sheets[0..<10]))
        #expect(choice.skipped.map(\.reason) == ["over_limit", "over_limit"])
    }

    @Test func setsUpAgainWhenADocumentIsAddedToTheFolder() {
        let settings = StudioSettings(folder: PickedFile(id: "folder01", name: "Studio"), pickedFiles: [bookings], mappingConfirmedAt: Date())
        #expect(settings.needsSetup(for: [bookings], documents: [FolderDocument(id: "docPackages0001", name: "Packages.docx", kind: "word")]))
        #expect(!settings.needsSetup(for: [bookings], documents: []))
    }

    @Test func savesTheFoldersDocumentsInTheProfile() throws {
        let response = try JSONDecoder().decode(MappingSuggestionResponse.self, from: phOSKitTests.json(suggestionJSON))
        let packages = FolderDocument(id: "docPackages0001", name: "Packages.docx", kind: "word")
        let setup = try MappingReview.automaticProfile(from: response, documents: [packages], timezone: "Asia/Kolkata")
        let profile = try JSONSerialization.jsonObject(with: setup.profile) as? [String: Any]
        #expect((profile?["documents"] as? [[String: String]]) == [["id": "docPackages0001", "name": "Packages.docx", "kind": "word"]])
    }

    @Test func setsUpAFolderThatHoldsOnlyDocuments() throws {
        let packages = FolderDocument(id: "docPackages0001", name: "Packages.docx", kind: "word")
        let profile = try JSONSerialization.jsonObject(with: MappingReview.automaticProfile(from: nil, documents: [packages], timezone: "Asia/Kolkata").profile) as? [String: Any]
        #expect((profile?["sheets"] as? [Any])?.isEmpty == true)
        #expect((profile?["documents"] as? [Any])?.count == 1)
    }

    @Test func swapsOnlyTheDocumentsInASavedProfile() throws {
        let response = try JSONDecoder().decode(MappingSuggestionResponse.self, from: phOSKitTests.json(suggestionJSON))
        let saved = try MappingReview.automaticProfile(from: response, documents: [FolderDocument(id: "docOld00000001", name: "Old.docx", kind: "word")], timezone: "Asia/Kolkata").profile
        let updated = try MappingReview.replacingDocuments(in: saved, with: [FolderDocument(id: "docNew00000001", name: "New.pdf", kind: "pdf")])
        let profile = try JSONSerialization.jsonObject(with: updated) as? [String: Any]
        #expect((profile?["documents"] as? [[String: String]]) == [["id": "docNew00000001", "name": "New.pdf", "kind": "pdf"]])
        #expect((profile?["sheets"] as? [[String: Any]])?.first?["entity"] as? String == "Payment")
    }

    @Test func decodesAListingFromAServiceWithoutDocuments() throws {
        let listing = try JSONDecoder().decode(FolderSheetsResponse.self, from: phOSKitTests.json([
            "folder": ["id": "folder01", "name": "Studio"], "sheets": [["id": "sheetBookings01", "name": "Bookings"]], "skipped": [],
        ]))
        #expect(listing.documents.isEmpty)
    }

    @Test func readsSettingsSavedBeforeFolders() throws {
        let saved = Data(#"{"version":1,"pickedFiles":[{"id":"sheetBookings01","name":"Bookings"}]}"#.utf8)
        let settings = try JSONDecoder().decode(StudioSettings.self, from: saved)
        #expect(settings.folder == nil)
        #expect(settings.pickedFiles == [bookings])
    }

    @Test func decodesTheFolderListing() throws {
        let listing = try JSONDecoder().decode(FolderSheetsResponse.self, from: phOSKitTests.json([
            "folder": ["id": "folder01", "name": "Studio"], "sheets": [["id": "sheetBookings01", "name": "Bookings"]],
            "documents": [["id": "docPackages0001", "name": "Packages.docx", "kind": "word"]],
            "skipped": [["id": "excelLedger01", "name": "Ledger.xlsx", "reason": "not_google_sheet"]],
        ]))
        #expect(listing.sheets == [bookings])
        #expect(listing.documents == [FolderDocument(id: "docPackages0001", name: "Packages.docx", kind: "word")])
        #expect(listing.skipped.first?.note == "Ledger.xlsx: open it in Google Sheets and save it as a Google Sheet so phOS can read it")
    }
}

@Suite struct SetupChecklistTests {
    @Test func ticksEachStepFromState() {
        let settings = StudioSettings(folder: PickedFile(id: "f", name: "Studio"), pickedFiles: [PickedFile(id: "a", name: "Bookings")], mappingConfirmedAt: Date())
        let checklist = SetupChecklist(connection: .connected(email: "o@s.test"), settings: settings, firstQuestionAsked: true, remapNeeded: false, localCopy: .on)
        #expect(checklist.isComplete)
    }

    @Test func countsEitherAnswerAboutTheLocalCopyAsDone() {
        let settings = StudioSettings(folder: PickedFile(id: "f", name: "Studio"), pickedFiles: [PickedFile(id: "a", name: "Bookings")], mappingConfirmedAt: Date())
        let declined = SetupChecklist(connection: .connected(email: ""), settings: settings, firstQuestionAsked: true, remapNeeded: false, localCopy: .off)
        let unasked = SetupChecklist(connection: .connected(email: ""), settings: settings, firstQuestionAsked: true, remapNeeded: false, localCopy: nil)
        #expect(declined.isComplete)
        #expect(unasked.status(of: .fastAnswers) == .pending)
        #expect(!unasked.isComplete)
    }

    @Test func startsAllPendingWhenNotConnected() {
        let checklist = SetupChecklist(connection: .notConnected, settings: StudioSettings(folder: PickedFile(id: "f", name: "Studio"), pickedFiles: [PickedFile(id: "a", name: "B")]),
                                       firstQuestionAsked: true, remapNeeded: false, localCopy: .on)
        #expect(SetupChecklist.Step.allCases.allSatisfy { checklist.status(of: $0) == .pending })
    }

    @Test func marksConfirmedFailedWhenASheetNeedsRemapping() {
        let settings = StudioSettings(folder: PickedFile(id: "f", name: "Studio"), pickedFiles: [PickedFile(id: "a", name: "B")], mappingConfirmedAt: Date())
        let checklist = SetupChecklist(connection: .connected(email: ""), settings: settings, firstQuestionAsked: false, remapNeeded: true, localCopy: nil)
        #expect(checklist.status(of: .confirmed) == .failed("A sheet changed. phOS is reading it again"))
    }
}

@Suite struct RemapDetectionTests {
    @Test func readsTabsFromANeedsRemapAnswer() {
        let result = JSONValue.object(["kind": .string("needs_remap"), "tabs": .array([.object(["tab": .string("Payments")])])])
        #expect(tabsNeedingRemap(in: result) == ["Payments"])
    }

    @Test func readsTabsFromTheDataQualityReport() {
        let result = JSONValue.object(["kind": .string("ok"), "needsRemap": .array([.object(["tab": .string("Bookings")])])])
        #expect(tabsNeedingRemap(in: result) == ["Bookings"])
    }

    @Test func findsNothingInAnOrdinaryAnswer() {
        #expect(tabsNeedingRemap(in: .object(["kind": .string("ok")])).isEmpty)
    }
}
