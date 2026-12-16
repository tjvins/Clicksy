import Foundation

/// The morning briefing time (PRD 3.8). Runs once a day: at the chosen time, or as soon as the Mac is awake after it
public struct BriefingSchedule: Codable, Sendable, Equatable {
    public var hour: Int
    public var minute: Int

    public init(hour: Int = 9, minute: Int = 0) {
        self.hour = hour
        self.minute = minute
    }

    /// Today's briefing time in the given calendar's time zone
    public func time(on day: Date, calendar: Calendar) -> Date {
        calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day) ?? day
    }

    /// Due when today's time has passed and no briefing ran since it
    public func isDue(now: Date, lastRun: Date?, calendar: Calendar) -> Bool {
        let todays = time(on: now, calendar: calendar)
        guard now >= todays else { return false }
        guard let lastRun else { return true }
        return lastRun < todays
    }
}
