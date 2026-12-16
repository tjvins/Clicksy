import ClicksyKit
import Foundation
import Testing

// A real studio's registers (S1): Gemini recognised the bookings with the owner's own words, and the expenses as not used
nonisolated(unsafe) let recognisedJSON: [String: Any] = [
    "spreadsheets": [[
        "spreadsheetId": "bookings-1", "title": "Booking Register", "tabCount": 1,
        "tabs": [[
            "tab": "Sheet1", "headerRow": 1, "headers": ["Customer Name", "Booking Status", "Remarks"],
            "structureHash": String(repeating: "b", count: 64),
            "candidates": [
                [
                    "entity": "Booking", "missingRequired": [],
                    "suggestions": [
                        ["field": "clientName", "header": "Customer Name", "confidence": "high"],
                        ["field": "status", "header": "Booking Status", "confidence": "high"],
                    ],
                    "fields": [
                        ["field": "clientName", "required": true, "type": "text"],
                        ["field": "status", "required": false, "type": "status", "meanings": ["confirmed", "tentative", "cancelled", "completed"]],
                    ],
                ],
                [
                    "entity": "Event", "missingRequired": [],
                    "suggestions": [["field": "clientName", "header": "Customer Name", "confidence": "high"]],
                    "fields": [["field": "clientName", "required": true, "type": "text"]],
                ],
            ],
            "recommended": ["entity": "Booking", "statusWords": [
                ["field": "status", "word": "confirmed", "meaning": "confirmed"],
                ["field": "status", "word": "pending", "meaning": "tentative"],
            ]],
        ]],
    ], [
        "spreadsheetId": "expenses-1", "title": "Expense Register", "tabCount": 1,
        "tabs": [[
            "tab": "Sheet1", "headerRow": 1, "headers": ["Vendor Name", "Amount"], "structureHash": String(repeating: "c", count: 64),
            "candidates": [[
                "entity": "Payment", "missingRequired": [],
                "suggestions": [["field": "clientName", "header": "Vendor Name", "confidence": "medium"], ["field": "amount", "header": "Amount", "confidence": "high"]],
                "fields": [["field": "clientName", "required": true, "type": "text"], ["field": "amount", "required": true, "type": "money"]],
            ]],
            "recommended": ["entity": NSNull(), "statusWords": []],
        ]],
    ]],
]

@Suite struct SheetRecognitionTests {
    let tabs = MappingReview.tabs(from: try! JSONDecoder().decode(MappingSuggestionResponse.self, from: json(recognisedJSON)))

    @Test func preselectsWhatWasRecognisedWithTheOwnersWords() {
        #expect(tabs[0].entity == "Booking")
        #expect(tabs[0].statusWords == ["status": ["confirmed": "confirmed", "pending": "tentative"]])
    }

    @Test func leavesATabRecognisedAsNotUsedUnselected() {
        #expect(tabs[1].entity == nil)
    }

    @Test func savesTheOwnersWordsWithTheMapping() throws {
        var reviewed = tabs
        reviewed[0].setMeaning("cancelled", of: "pending", for: "status")
        let profile = try JSONSerialization.jsonObject(with: MappingReview.profile(from: reviewed, timezone: "Asia/Kolkata")) as? [String: Any]
        let sheets = profile?["sheets"] as? [[String: Any]]
        #expect(sheets?.count == 1)
        #expect(sheets?.first?["statusWords"] as? [String: [String: String]] == ["status": ["confirmed": "confirmed", "pending": "cancelled"]])
    }

    @Test func dropsAFieldsWordsWhenItMovesToAnotherColumn() {
        var reviewed = tabs
        reviewed[0].setColumn("Remarks", for: "status")
        #expect(reviewed[0].statusWords["status"] == nil)
    }

    @Test func choosingAnotherKindOfRecordClearsTheWords() {
        var reviewed = tabs
        reviewed[0].choose(entity: "Event")
        #expect(reviewed[0].statusWords.isEmpty)
        reviewed[0].choose(entity: "Booking")
        #expect(reviewed[0].statusWords["status"]?["pending"] == "tentative")
    }
}

@Suite struct HeaderMatchFallbackTests {
    @Test func startsAnExpensesTabUnusedWhenTheClientIsOnlyAPartialMatch() throws {
        var json = recognisedJSON
        var sheets = try #require(json["spreadsheets"] as? [[String: Any]])
        var expenses = sheets[1]
        var tab = try #require((expenses["tabs"] as? [[String: Any]])?.first)
        tab["recommended"] = nil
        expenses["tabs"] = [tab]
        sheets[1] = expenses
        json["spreadsheets"] = sheets
        json["recognition"] = "unavailable"
        let response = try JSONDecoder().decode(MappingSuggestionResponse.self, from: ClicksyKitTests.json(json))
        #expect(response.isRecognised == false)
        #expect(MappingReview.tabs(from: response)[1].entity == nil)
    }
}
