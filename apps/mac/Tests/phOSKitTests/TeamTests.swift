import Foundation
import Testing
@testable import phOSKit

@Suite("Team list (M22)")
struct TeamTests {
    @Test("reads getTeam with the phOS entry winning for a person on both lists")
    func readsMembers() {
        let result: JSONValue = .object(["kind": .string("ok"), "members": .array([
            .object(["name": .string("Sundar Raj"), "phone": .string("+919111111111"), "role": .null, "status": .null, "isKeptByPhos": .bool(true)]),
            .object(["name": .string("Ravi"), "phone": .string("+919333333333"), "role": .string("Drone"), "status": .string("inactive"), "isKeptByPhos": .bool(true)]),
            .object(["name": .string("sundar  raj"), "phone": .string("+919876543210"), "role": .null, "status": .null, "isKeptByPhos": .bool(false)]),
            .object(["name": .string("Arjun"), "phone": .null, "role": .null, "status": .null, "isKeptByPhos": .bool(false)]),
        ])])
        let members = TeamList.members(from: result)
        #expect(members.map(\.name) == ["Sundar Raj", "Ravi", "Arjun"])
        #expect(members[0].phone == "+919111111111" && members[0].isKeptByPhos)
        #expect(!members[1].isActive)
        #expect(members[2].phone == nil && !members[2].isKeptByPhos)
        let leftInOwnerSheet: JSONValue = .object(["members": .array([
            .object(["name": .string("Kavin"), "phone": .string("+919444444444"), "status": .null, "isKeptByPhos": .bool(true)]),
            .object(["name": .string("Kavin"), "phone": .null, "status": .string("inactive"), "isKeptByPhos": .bool(false)]),
        ])])
        let kavin = try! #require(TeamList.members(from: leftInOwnerSheet).first)
        #expect(!kavin.isActive && !kavin.isInactiveOnPhosList && kavin.phone == "+919444444444")
    }

    @Test("shows Indian numbers grouped and leaves others as stored")
    func showsPhones() {
        #expect(TeamList.showPhone("+919876543210") == "+91 98765 43210")
        #expect(TeamList.showPhone("+14155550100") == "+14155550100")
    }

    @Test("marks inactive with cancelRecord on the phOS Team sheet and back with the Status field")
    func statusChanges() {
        let off = TeamList.statusChange(name: "Ravi", isActive: false)
        #expect(off.tool == "cancelRecord")
        #expect(off.args["sheet"]?.string == "phOS Team" && off.args["entity"]?.string == "TeamMember")
        let on = TeamList.statusChange(name: "Ravi", isActive: true)
        #expect(on.tool == "updateRecord" && on.args["fields"]?["status"]?.string == "Active")
    }

    @Test("carries the phOS Team sheet into a new setup, once")
    func keepsTeamOnResetup() throws {
        let team: [String: Any] = ["spreadsheetId": "team1", "tab": "Sheet1", "entity": "TeamMember", "keptByPhos": true]
        let old = try JSONSerialization.data(withJSONObject: ["version": 1, "sheets": [["spreadsheetId": "old", "entity": "Booking"], team], "timezone": "Asia/Kolkata"])
        let new = try JSONSerialization.data(withJSONObject: ["version": 1, "sheets": [["spreadsheetId": "new", "entity": "Booking"]], "timezone": "Asia/Kolkata"])
        let merged = try MappingReview.keepingPhosTeam(from: old, in: new)
        let sheets = try #require((try JSONSerialization.jsonObject(with: merged) as? [String: Any])?["sheets"] as? [[String: Any]])
        #expect(sheets.compactMap { $0["spreadsheetId"] as? String } == ["new", "team1"])
        #expect(try MappingReview.keepingPhosTeam(from: merged, in: merged) == merged)
        #expect(try MappingReview.keepingPhosTeam(from: nil, in: new) == new)
        let moved = try JSONSerialization.data(withJSONObject: ["version": 1, "sheets": [["spreadsheetId": "team1", "entity": "TeamMember"]], "timezone": "Asia/Kolkata"])
        let once = try #require((try JSONSerialization.jsonObject(with: try MappingReview.keepingPhosTeam(from: old, in: moved)) as? [String: Any])?["sheets"] as? [[String: Any]])
        #expect(once.count == 1 && once.first?["keptByPhos"] as? Bool == true)
    }

    @Test("asks for the number on a crew card that has none, remembering the shoot asked about")
    func missingNumberCard() {
        let result: JSONValue = .object(["kind": .string("no_phone"), "name": .string("Arjun Mehta"),
                                         "asked": .object(["clientName": .string("Sharma"), "date": .null])])
        let display = CardPresenter.present(AnswerCard(tool: "draftCrewMessage", result: result, source: [], warnings: []))
        #expect(display.missingNumber == MissingCrewNumber(name: "Arjun Mehta", clientName: "Sharma", date: nil))
        #expect(display.missingNumber?.draftInput == ["crewName": .string("Arjun Mehta"), "clientName": .string("Sharma")])
        let inactive = CardPresenter.present(AnswerCard(tool: "draftCrewMessage", result: .object(["kind": .string("inactive"), "name": .string("Ravi")]), source: [], warnings: []))
        #expect(inactive.missingNumber == nil)
        #expect(inactive.message?.contains("inactive") == true)
    }
}
