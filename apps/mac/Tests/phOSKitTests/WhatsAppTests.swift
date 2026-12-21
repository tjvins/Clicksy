import Foundation
import Testing
@testable import phOSKit

private let sundar = EventDayMessage.Recipient(name: "Sundar Raj", number: "919876543210")

private func message(_ key: String, _ kind: EventDayMessage.Kind, recipient: EventDayMessage.Recipient? = sundar, problem: String? = nil, sendAt: String? = nil) -> EventDayMessage {
    EventDayMessage(key: key, kind: kind, crewName: "Sundar", clientName: "Sharma", recipient: recipient, problem: problem, sendAt: sendAt, text: "Hi")
}

@Suite struct EventDayScheduleTests {
    let reminder = message("r", .reminder)
    let checkIn = message("c", .checkIn, sendAt: "07:30")

    private func decide(_ messages: [EventDayMessage], at minutes: Int, sent: Set<String> = [], reminders: Bool = true, checkIns: Bool = true) -> EventDaySchedule.Decision {
        EventDaySchedule.decide(messages, minutesNow: minutes, reminderMinutes: 6 * 60, sentKeys: sent, remindersOn: reminders, checkInsOn: checkIns)
    }

    @Test func sendsTheReminderAtTheChosenTimeAndNotBefore() {
        #expect(decide([reminder], at: 5 * 60 + 59).due.isEmpty)
        #expect(decide([reminder], at: 6 * 60).due == [reminder])
    }

    @Test func sendsTheCheckInAtTheCallTime() {
        #expect(decide([checkIn], at: 7 * 60 + 29).due.isEmpty)
        #expect(decide([checkIn], at: 7 * 60 + 30).due == [checkIn])
    }

    @Test func neverSendsAMessageTwice() {
        #expect(decide([reminder, checkIn], at: 8 * 60, sent: ["r", "c"]) == EventDaySchedule.Decision())
    }

    @Test func listsACheckInTheMacWasOffForInsteadOfSendingItLate() {
        let decision = decide([checkIn], at: 9 * 60 + 31)
        #expect(decision.due.isEmpty)
        #expect(decision.missed == [checkIn])
    }

    @Test func listsAMessageWithNoNumberForTheOwner() {
        let noPhone = message("n", .reminder, recipient: nil, problem: "no_phone")
        #expect(decide([noPhone], at: 6 * 60).cannotSend == [noPhone])
    }

    @Test func sendsNothingWhileSwitchedOff() {
        #expect(decide([reminder, checkIn], at: 8 * 60, reminders: false, checkIns: false) == EventDaySchedule.Decision())
        #expect(decide([reminder, checkIn], at: 8 * 60, reminders: false).due == [checkIn])
    }

    @Test func skipsACheckInWithNoCallTime() {
        #expect(decide([message("x", .checkIn, sendAt: nil)], at: 23 * 60) == EventDaySchedule.Decision())
    }

    @Test func readsClockTimes() {
        #expect(EventDaySchedule.minutes(of: "07:30") == 450)
        #expect(EventDaySchedule.minutes(of: "24:00") == nil)
    }
}

@Suite struct WhatsAppPacerTests {
    let start = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func keepsTwentySecondsBetweenMessages() {
        var pacer = WhatsAppPacer()
        #expect(pacer.canSend(now: start, today: "2026-12-19"))
        pacer.recordSend(now: start, today: "2026-12-19")
        #expect(!pacer.canSend(now: start.addingTimeInterval(19), today: "2026-12-19"))
        #expect(pacer.canSend(now: start.addingTimeInterval(20), today: "2026-12-19"))
    }

    @Test func stopsAtTheDailyCapAndStartsAgainTheNextDay() {
        var pacer = WhatsAppPacer()
        for index in 0..<WhatsAppPacer.dailyCap { pacer.recordSend(now: start.addingTimeInterval(Double(index) * 60), today: "2026-12-19") }
        let later = start.addingTimeInterval(86_400)
        #expect(!pacer.canSend(now: later, today: "2026-12-19"))
        #expect(pacer.canSend(now: later, today: "2026-12-20"))
    }
}

@Suite struct SentLedgerTests {
    @Test func remembersSentMessagesForTheDayOnly() {
        var ledger = SentLedger()
        ledger.record("2026-12-19|sharma|09:00|sundar|reminder", today: "2026-12-19")
        #expect(ledger.contains("2026-12-19|sharma|09:00|sundar|reminder", today: "2026-12-19"))
        #expect(!ledger.contains("2026-12-19|sharma|09:00|sundar|reminder", today: "2026-12-20"))
    }

    @Test func storesNoNamesOnThisMac() throws {
        var ledger = SentLedger()
        ledger.record("2026-12-19|sharma|09:00|sundar|reminder", today: "2026-12-19")
        let stored = String(decoding: try JSONEncoder().encode(ledger), as: UTF8.self)
        #expect(!stored.contains("sundar"))
        #expect(!stored.contains("sharma"))
    }
}

@Suite struct CrewMessageCardTests {
    private func card(_ result: JSONValue) -> CardDisplay {
        CardPresenter.present(AnswerCard(tool: "draftCrewMessage", result: result, source: [SheetSource(spreadsheetId: "s", tab: "Team")], warnings: []))
    }

    @Test func showsTheMessageWithItsRecipientForSend() {
        let display = card(.object([
            "kind": .string("crew_message"), "purpose": .string("assignment"),
            "recipient": .object(["name": .string("Sundar Raj"), "number": .string("919876543210")]),
            "text": .string("Hi Sundar, you are booked for the Sharma Wedding on Sat 19 Dec."),
        ]))
        #expect(display.title == "WhatsApp to crew")
        #expect(display.crewMessage == CrewMessageDraft(name: "Sundar Raj", number: "919876543210", text: "Hi Sundar, you are booked for the Sharma Wedding on Sat 19 Dec."))
    }

    @Test func asksForTheNumberWhenTheTeamListHasNone() {
        let display = card(.object(["kind": .string("no_phone"), "name": .string("Arjun Mehta")]))
        #expect(display.crewMessage == nil)
        #expect(display.message == "Arjun Mehta has no phone number on your team list. Tell me the number and I'll add it")
    }

    @Test func offersEachSameNamedPersonAsAChoice() {
        let display = card(.object(["kind": .string("ambiguous"), "query": .string("Priya"), "matches": .array([.string("Priya Nair"), .string("Priya Das")])]))
        #expect(display.choices == ["Priya Nair", "Priya Das"])
    }

    @Test func showsIndianNumbersTheWayOwnersWriteThem() {
        #expect(displayWhatsAppNumber("919876543210") == "+91 98765 43210")
        #expect(displayWhatsAppNumber("14155550123") == "+14155550123")
    }
}

@Suite struct WhatsAppConnectionTests {
    private let session = "3D21B54B-1640-4C3F-9A51-3F1F2C9D7A10"

    @Test func readsTheStudioNumberHoweverTheOwnerTypesIt() {
        #expect(normalizeWhatsAppNumber("+91 88388 96568") == "918838896568")
        #expect(normalizeWhatsAppNumber("8838896568") == "918838896568")
        #expect(normalizeWhatsAppNumber("088388 96568") == "918838896568")
        #expect(normalizeWhatsAppNumber("+1 (415) 555-0100") == "14155550100")
    }

    @Test func refusesWhatCannotBeAWhatsAppNumber() {
        #expect(normalizeWhatsAppNumber("12345") == nil)
        #expect(normalizeWhatsAppNumber("5838896568") == nil)
        #expect(normalizeWhatsAppNumber("91883889656a") == nil)
    }

    @Test func trimsPastedDetailsAndKeepsThem() throws {
        let made = try WhatsAppConnection.make(number: "88388 96568", session: "  \(session)\n", key: " openwa-studio-key ").get()
        #expect(made == WhatsAppConnection(number: "918838896568", session: session.lowercased(), key: "openwa-studio-key"))
        #expect(made.headers == ["X-WhatsApp-Session": session.lowercased(), "X-WhatsApp-Key": "openwa-studio-key"])
    }

    @Test func acceptsTheDemoConnectionWithoutAKey() throws {
        let made = try WhatsAppConnection.make(number: "8838896568", session: session, key: "  ").get()
        #expect(made.headers == ["X-WhatsApp-Session": session.lowercased()])
    }

    @Test func namesTheFieldToFix() {
        #expect(WhatsAppConnection.make(number: "123", session: session, key: "openwa-studio-key") == .failure(.number))
        #expect(WhatsAppConnection.make(number: "8838896568", session: "not-an-id", key: "openwa-studio-key") == .failure(.session))
        #expect(WhatsAppConnection.make(number: "8838896568", session: session, key: "short") == .failure(.key))
        #expect(WhatsAppConnection.make(number: "8838896568", session: session, key: "has a space") == .failure(.key))
    }
}
