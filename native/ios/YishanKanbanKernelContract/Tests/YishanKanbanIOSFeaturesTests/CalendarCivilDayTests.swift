@testable import YishanKanbanIOSFeatures
import Foundation
import XCTest

final class CalendarCivilDayTests: XCTestCase {
  func testCalendarDayKeyTracksZoneChanges() throws {
    let instant = try XCTUnwrap(ISO8601DateFormatter().date(from: "2028-03-01T01:00:00Z"))
    let west = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
    let east = try XCTUnwrap(TimeZone(identifier: "Asia/Shanghai"))
    XCTAssertEqual(WorkspaceTime.dayKey(instant, zone: west), "2028-02-29")
    XCTAssertEqual(WorkspaceTime.dayKey(instant, zone: east), "2028-03-01")
    XCTAssertEqual(WorkspaceTime.dayKey(instant, zone: west), "2028-02-29")
  }

  func testLateEveningAfterGreenlandTimeChangeStaysInWeek() throws {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Nuuk"))
    let late = try XCTUnwrap(cal.date(from: DateComponents(year: 2024, month: 3, day: 31, hour: 23, minute: 59)))
    let week = try XCTUnwrap(PlanningListMode.week.range(anchor: late, monday: true, calendar: cal))
    XCTAssertEqual(HabitDay(week.start, zone: cal.timeZone).id, "2024-03-25")
    XCTAssertEqual(HabitDay(week.end, zone: cal.timeZone).id, "2024-04-01")
    XCTAssertTrue(week.contains(late))
  }

  func testPartialHourGapsKeepFirstLegalSlotAvailable() throws {
    for (zone, year, month, day, slot) in [("America/Caracas", 2016, 5, 1, 6), ("Antarctica/Casey", 2020, 10, 4, 7)] {
      var cal = Calendar(identifier: .gregorian)
      cal.timeZone = try XCTUnwrap(TimeZone(identifier: zone))
      let noon = try XCTUnwrap(cal.date(from: DateComponents(year: year, month: month, day: day, hour: 12)))
      let valid = try XCTUnwrap(CalendarPlanning.slot(day: noon, index: slot, calendar: cal))
      XCTAssertEqual(CalendarMove.target(day: noon, y: CGFloat(slot) * CalendarPlanning.hourHeight / 2, resize: false, calendar: cal), valid)
      XCTAssertNil(CalendarPlanning.slot(day: noon, index: slot - 1, calendar: cal))
    }
  }

  func testSantiagoMidnightGapDoesNotShiftLaterDays() throws {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Santiago"))
    let date = try XCTUnwrap(cal.date(from: DateComponents(year: 2024, month: 9, day: 8, hour: 12)))
    let today = cal.startOfDay(for: date)
    XCTAssertEqual(cal.component(.hour, from: today), 1)
    let tomorrow = try XCTUnwrap(cal.date(from: DateComponents(year: 2024, month: 9, day: 9)))
    let range = try XCTUnwrap(PlanningListMode.today.range(anchor: date, calendar: cal))
    XCTAssertEqual(range.start, today)
    XCTAssertEqual(range.end, tomorrow)
    let report = try XCTUnwrap(FocusReport.range(days: 1, from: date, through: date, now: date, calendar: cal))
    XCTAssertEqual(report.end, tomorrow)
    let query = try XCTUnwrap(TaskReportQuery(interval: DateInterval(start: today, end: tomorrow),
      projects: [], scope: "", clock: date, calendar: cal))
    XCTAssertEqual(query.boundaries, [today, tomorrow])
    XCTAssertEqual(query.comparisons.map { cal.component(.hour, from: $0) }, [0, 1, 0, 0])
    let week = PlanningListMode.week.displayDays(anchor: date, monday: false, weekdays: false, calendar: cal)
    XCTAssertEqual(week.map { cal.component(.hour, from: $0) }, [1,0,0,0,0,0,0])
  }
}

extension CalendarCivilDayTests {
  // The full sweep runs separately from the normal suite; it exercises the same
  // query construction as the phone without opening a workspace.
  func testReportPeriodsPartitionCalendarMonths() throws {
    let exhaustive = ProcessInfo.processInfo.environment["YISHAN_REPORT_CALENDARS"] == "all"
    let zones = exhaustive ? TimeZone.knownTimeZoneIdentifiers : ["America/Santiago", "Asia/Shanghai", "America/Nuuk"]
    for zone in zones {
      var cal = Calendar(identifier: .gregorian)
      cal.timeZone = try XCTUnwrap(TimeZone(identifier: zone))
      for year in (exhaustive ? 2015...2040 : 2024...2024) {
        for month in (exhaustive ? Array(1...12) : [4, 9]) {
          try autoreleasepool {
            let now = try XCTUnwrap(cal.date(from: DateComponents(year: year, month: month, day: 15, hour: 12)))
            let current = try XCTUnwrap(cal.dateInterval(of: .month, for: now))
            let prior = try XCTUnwrap(cal.dateInterval(of: .month, for: current.start.addingTimeInterval(-86400 * 10)))
            let context = "\(zone) \(year)-\(month)"
            let monthDays = HabitDay.period(now, monthly: true, monday: false, zone: cal.timeZone)
            let dayCount = try XCTUnwrap(cal.range(of: .day, in: .month, for: now)).count
            XCTAssertEqual(Set(monthDays.map(\.id)).count, dayCount, context)
            for period in [NaturalReportPeriod.thisMonth, .lastMonth, .thisWeek, .lastWeek] {
              var calendar = cal
              let monday = month.isMultiple(of: 2)
              calendar.firstWeekday = monday ? 2 : 1
              let interval = try XCTUnwrap(period.range(today: cal.startOfDay(for: now), monday: monday, calendar: cal))
              let expected = try XCTUnwrap(calendar.dateInterval(of: period.unit, for: now))
              // Sample the middle of the prior period. Foundation may return nil
              // for 23:59 on a week whose Sunday is missing a wall-clock hour.
              let sample: TimeInterval = period.unit == .month ? -86400 * 10 : -86400 * 3
              let previous = try XCTUnwrap(calendar.dateInterval(of: period.unit, for: expected.start.addingTimeInterval(sample)), context)
              let query = try XCTUnwrap(TaskReportQuery(interval: interval, projects: [], scope: "", clock: now, calendar: cal, period: period), context)
              if period == .lastMonth || period == .lastWeek {
                XCTAssertEqual(interval, previous, context)
              } else {
                XCTAssertEqual(interval.start, expected.start, context)
                XCTAssertEqual(interval.end, cal.dateInterval(of: .day, for: now)?.end, context)
                XCTAssertEqual(query.comparisons[2], previous.start, context)
              }
              if period == .lastMonth { XCTAssertEqual(interval, prior, context) }
              for (a,b) in zip(query.boundaries, query.boundaries.dropFirst()) {
                XCTAssertEqual(cal.dateInterval(of: .day, for: a)?.end, b, context)
              }
              for (b,a) in zip(query.comparisons.dropFirst(), query.comparisons.dropFirst(2)) {
                XCTAssertEqual(calendar.dateInterval(of: period.unit, for: b.addingTimeInterval(sample))?.start, a, context)
              }
            }
          }
        }
      }
      if exhaustive { print("Verified report periods in \(zone)") }
    }
  }

  // Set YISHAN_CALENDAR_ZONES=all for the extended, offline time-zone matrix.
  func testTimelineAndReportForOffsetTransitions() throws {
    let requested = ProcessInfo.processInfo.environment["YISHAN_CALENDAR_ZONES"]
    let names = requested == "all" ? TimeZone.knownTimeZoneIdentifiers :
      requested?.split(separator: ",").map(String.init) ?? ["America/Santiago", "Australia/Lord_Howe", "America/New_York", "America/Caracas", "Antarctica/Casey"]
    let firstYear = requested == nil ? 2024 : 2015
    let lastYear = requested == nil ? 2024 : 2040
    for name in names {
      var calendar = Calendar(identifier: .gregorian)
      calendar.timeZone = try XCTUnwrap(TimeZone(identifier: name))
      var cursor = try XCTUnwrap(calendar.date(from: DateComponents(year: firstYear, month: 1, day: 1)))
      let end = try XCTUnwrap(calendar.date(from: DateComponents(year: lastYear + 1, month: 1, day: 1)))
      try verifyDay(cursor, calendar: calendar)
      while let transition = calendar.timeZone.nextDaylightSavingTimeTransition(after: cursor), transition < end {
        try verifyDay(transition, calendar: calendar)
        cursor = transition.addingTimeInterval(1)
      }
      if requested != nil { print("Verified calendar transitions in \(name)") }
    }
  }

  private func verifyDay(_ date: Date, calendar cal: Calendar) throws {
    let span = try XCTUnwrap(cal.dateInterval(of: .day, for: date))
    let context = "\(cal.timeZone.identifier) \(span.start)"
    let report = try XCTUnwrap(FocusReport.range(days: 7, from: date, through: date, now: date, calendar: cal), context)
    XCTAssertEqual(report.end, span.end, context)
    let query = try XCTUnwrap(TaskReportQuery(interval: report, projects: [], scope: "", clock: date, calendar: cal), context)
    XCTAssertEqual(query.boundaries.count, 8, context)
    for day in query.boundaries + query.comparisons {
      XCTAssertEqual(cal.startOfDay(for: day), day, context)
    }
    // Walk actual instants instead of asking Calendar to resolve a nonexistent or repeated time.
    var slots: [Int: Date] = [:]
    var tick = span.start
    while tick < span.end {
      let parts = cal.dateComponents([.hour, .minute], from: tick)
      let minute = try XCTUnwrap(parts.minute)
      if minute % 30 == 0 {
        let index = try XCTUnwrap(parts.hour) * 2 + minute / 30
        if slots[index] == nil { slots[index] = tick }
      }
      tick.addTimeInterval(15 * 60)
    }
    for index in 0..<48 {
      let actual = CalendarPlanning.slot(day: date, index: index, calendar: cal)
      XCTAssertEqual(actual, slots[index], "\(context) slot \(index)")
    }
    for monday in [false, true] {
      let week = PlanningListMode.week.displayDays(anchor: date, monday: monday, weekdays: false, calendar: cal)
      let grid = PlanningListMode.month.displayDays(anchor: date, monday: monday, weekdays: false, calendar: cal)
      XCTAssertEqual(Set(week).count, 7, context)
      XCTAssertEqual(Set(grid).count, 42, context)
      XCTAssertTrue(week.contains(span.start), context)
      XCTAssertTrue(grid.contains(span.start), context)
      XCTAssertTrue(grid.allSatisfy { cal.startOfDay(for: $0) == $0 }, context)
    }
  }
}
