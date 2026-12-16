import Foundation
import Testing
@testable import ClicksyKit

private let kolkata: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Asia/Kolkata")!
    return calendar
}()

private func at(_ day: Int, _ hour: Int, _ minute: Int) -> Date {
    kolkata.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))!
}

@Suite struct BriefingScheduleTests {
    let schedule = BriefingSchedule(hour: 9, minute: 0)

    @Test func isDueAtNineAndNotBefore() {
        #expect(!schedule.isDue(now: at(16, 8, 59), lastRun: at(15, 9, 0), calendar: kolkata))
        #expect(schedule.isDue(now: at(16, 9, 0), lastRun: at(15, 9, 0), calendar: kolkata))
    }

    @Test func runsOnceADay() {
        #expect(!schedule.isDue(now: at(16, 14, 0), lastRun: at(16, 9, 0), calendar: kolkata))
        #expect(schedule.isDue(now: at(17, 9, 1), lastRun: at(16, 9, 0), calendar: kolkata))
    }

    @Test func catchesUpWhenTheMacWakesAfterTheTime() {
        #expect(schedule.isDue(now: at(16, 11, 30), lastRun: at(15, 9, 0), calendar: kolkata))
    }

    @Test func theNineOClockBriefingListsExactlyTheFixtureItems() {
        #expect(schedule.isDue(now: at(16, 9, 0), lastRun: nil, calendar: kolkata))
        let display = BriefingPresenter.present(briefingFixture)
        let listed = display.sections.filter { $0.note == nil }.map(\.title)
        #expect(listed == ["Upcoming shoots", "Payments due in 7 days", "Overdue payments"])
        #expect(display.sections.flatMap(\.lines) == [
            "16 Dec 2026 · Wedding · Anita Rao",
            "17 Dec 2026 · Reception · Rahul Verma",
            "Anita Rao · Event day · ₹50,000 · due 18 Dec 2026",
            "Rahul Verma · ₹1,60,000 overdue",
        ])
    }
}

private let hasher = IDHasher(key: .init(size: .bits256))

@Suite struct ReminderPlannerTests {
    @Test func coversEveryRuleThatHasItemsInTheFixture() {
        let reminders = ReminderPlanner.reminders(fromBriefing: briefingFixture)
        #expect(reminders.map(\.kind) == [.shootTomorrow, .paymentOverdue])
        #expect(reminders[0].title == "Shoot tomorrow: Rahul Verma")
        #expect(reminders[1].title == "Payment overdue: Rahul Verma")
        #expect(reminders[1].body == "₹1,60,000 overdue. Ask Clicksy to draft a reminder")
    }

    @Test func remindsAboutTomorrowsShootsOnlyAcrossAMonthEnd() {
        let shoot = { (date: String) in JSONValue.object(["clientName": .string("Client \(date)"), "date": .string(date)]) }
        let result = JSONValue.object(["date": .string("2026-12-31"), "upcomingShoots": .array([shoot("2026-12-31"), shoot("2027-01-01")])])
        #expect(ReminderPlanner.reminders(fromBriefing: result).map(\.title) == ["Shoot tomorrow: Client 2027-01-01"])
    }

    @Test func remindsAboutAlbumsWaitingForApproval() {
        let result = JSONValue.object(["approvalWaits": .object([
            "overdue": .array([.object(["clientName": .string("Meera Iyer"), "bookingRef": .string("B-090"), "waitingDays": .number(21)])]),
            "unknownSince": .array([]),
        ])])
        let reminders = ReminderPlanner.reminders(fromPendingDeliveries: result)
        #expect(reminders.map(\.title) == ["Approval pending: Meera Iyer"])
        #expect(reminders.first?.body == "Album waiting for approval for 21 days")
    }

    @Test func remindsAboutShootsWithNoCrewInTheNextSevenDaysOnly() {
        let noCrew = { (date: String) in
            JSONValue.object(["kind": .string("no_crew"), "date": .string(date), "event": .object(["clientName": .string("Client \(date)")])])
        }
        let result = JSONValue.object(["from": .string("2026-12-16"), "clashes": .array([noCrew("2026-12-17"), noCrew("2026-12-22"), noCrew("2026-12-23")])])
        #expect(ReminderPlanner.reminders(fromClashes: result).map(\.title) == ["No crew: Client 2026-12-17", "No crew: Client 2026-12-22"])
    }

    @Test func remindsAboutDeliveriesNearTheirDate() {
        let result = JSONValue.object(["deliveriesAtRisk": .array([.object([
            "clientName": .string("Meera Iyer"), "bookingRef": .string("B-090"), "promisedDate": .string("2026-12-19"), "isLate": .bool(false),
        ])])])
        #expect(ReminderPlanner.reminders(fromBriefing: result).map(\.title) == ["Delivery due: Meera Iyer"])
    }

    @Test func announcesOnlyBookingsConfirmedSinceTheFirstLook() {
        func upcoming(_ keys: [String]) -> JSONValue {
            .object(["events": .array(keys.map { .object(["bookingKey": .string($0), "clientName": .string("Client \($0)"),
                                                          "bookingStatus": .string("confirmed"), "date": .string("2026-12-20")]) })])
        }
        var watch = BookingWatch()
        #expect(ReminderPlanner.newBookings(fromUpcoming: upcoming(["B1", "B2"]), seen: &watch, hasher: hasher).isEmpty)
        let fresh = ReminderPlanner.newBookings(fromUpcoming: upcoming(["B1", "B2", "B3"]), seen: &watch, hasher: hasher)
        #expect(fresh.map(\.title) == ["New booking: Client B3"])
        #expect(ReminderPlanner.newBookings(fromUpcoming: upcoming(["B1", "B2", "B3"]), seen: &watch, hasher: hasher).isEmpty)
    }

    @Test func tellsARepeatClientsSecondBookingApartWithoutARef() {
        func event(_ date: String, _ type: String) -> JSONValue {
            .object(["clientName": .string("Priya"), "bookingStatus": .string("confirmed"), "date": .string(date), "type": .string(type)])
        }
        var watch = BookingWatch()
        _ = ReminderPlanner.newBookings(fromUpcoming: .object(["events": .array([event("2026-12-20", "Wedding")])]), seen: &watch, hasher: hasher)
        let fresh = ReminderPlanner.newBookings(fromUpcoming: .object(["events": .array([event("2026-12-20", "Wedding"), event("2027-01-05", "Engagement")])]),
                                                seen: &watch, hasher: hasher)
        #expect(fresh.map(\.body) == ["Engagement · 5 Jan 2027"])
    }

    @Test func ignoresTentativeBookings() {
        var watch = BookingWatch()
        _ = ReminderPlanner.newBookings(fromUpcoming: .object(["events": .array([])]), seen: &watch, hasher: hasher)
        let tentative = JSONValue.object(["events": .array([.object(["bookingKey": .string("B9"), "bookingStatus": .string("tentative")])])])
        #expect(ReminderPlanner.newBookings(fromUpcoming: tentative, seen: &watch, hasher: hasher).isEmpty)
    }
}

@Suite struct ReminderLedgerTests {
    let overdue = ReminderPlanner.reminders(fromBriefing: briefingFixture).filter { $0.kind == .paymentOverdue }

    /// One sync: list what is unshown, post it, record it
    private func sync(_ ledger: inout ReminderLedger, _ today: String) -> Int {
        let fresh = ledger.unshown(overdue, today: today, hasher: hasher)
        fresh.forEach { ledger.markShown($0, today: today, hasher: hasher) }
        return fresh.count
    }

    @Test func showsTheSameOverduePaymentOncePerDayNotOnEverySync() {
        var ledger = ReminderLedger()
        #expect(sync(&ledger, "2026-12-16") == 1)
        #expect(sync(&ledger, "2026-12-16") == 0)
        #expect(sync(&ledger, "2026-12-16") == 0)
        #expect(sync(&ledger, "2026-12-17") == 1)
    }

    @Test func triesAgainWhenTheNotificationWasNotPosted() {
        var ledger = ReminderLedger()
        #expect(ledger.unshown(overdue, today: "2026-12-16", hasher: hasher).count == 1)
        #expect(ledger.unshown(overdue, today: "2026-12-16", hasher: hasher).count == 1)
    }

    @Test func keepsNoClientNamesInPlainText() throws {
        var ledger = ReminderLedger()
        _ = sync(&ledger, "2026-12-16")
        let stored = String(decoding: try JSONEncoder().encode(ledger), as: UTF8.self)
        #expect(!stored.contains("Rahul"))
    }

    @Test func usesTheMacsCalendarDay() {
        #expect(calendarDay(at(16, 23, 59), calendar: kolkata) == "2026-12-16")
    }
}
