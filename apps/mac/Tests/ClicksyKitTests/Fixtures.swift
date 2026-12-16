import Foundation
@testable import ClicksyKit

/// A getDailyBriefing result for 16 Dec 2026, shaped exactly as studio-core's buildDailyBriefing returns it
let briefingFixture: JSONValue = .object([
    "kind": .string("ok"),
    "date": .string("2026-12-16"),
    "todayShoots": .array([
        .object(["clientName": .string("Anita Rao"), "bookingRef": .string("B-101"), "type": .string("Wedding"), "date": .string("2026-12-16"),
                 "start": .string("09:00"), "venue": .string("Leela Palace"), "crew": .array([.object(["crewName": .string("Karthik")])])]),
    ]),
    "tomorrowShoots": .array([
        .object(["clientName": .string("Rahul Verma"), "bookingRef": .string("B-102"), "type": .string("Reception"), "date": .string("2026-12-17"),
                 "start": .null, "venue": .null, "crew": .array([])]),
    ]),
    "paymentsDueNext7Days": .object([
        "totalDue": .number(5_000_000),
        "milestones": .array([.object(["clientName": .string("Anita Rao"), "bookingRef": .string("B-101"), "name": .string("Event day"),
                                       "amount": .number(5_000_000), "unpaid": .number(5_000_000), "dueDate": .string("2026-12-18")])]),
    ]),
    "overdue": .object([
        "totalOverdue": .number(16_000_000),
        "bookings": .array([.object(["clientName": .string("Rahul Verma"), "bookingRef": .string("B-102"), "overdue": .number(16_000_000)])]),
    ]),
    "approvalWaits": .object([
        "overdue": .array([.object(["clientName": .string("Meera Iyer"), "bookingRef": .string("B-090"), "waitingDays": .number(21)])]),
        "unknownSince": .array([]),
    ]),
    "deliveriesAtRisk": .array([]),
    "clashesNext7Days": .array([
        .object(["kind": .string("no_crew"), "date": .string("2026-12-17"),
                 "event": .object(["clientName": .string("Rahul Verma"), "bookingRef": .string("B-102")])]),
    ]),
    "quoteFollowUps": .null,
])
