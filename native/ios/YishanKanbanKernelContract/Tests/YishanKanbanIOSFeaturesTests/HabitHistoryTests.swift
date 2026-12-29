@testable import YishanKanbanIOSFeatures
import YishanKanbanKernelContract
import XCTest

private actor HabitHistoryTransport: KernelTransport {
  let habit: HabitWithStats
  private(set) var record: HabitCheckin
  private(set) var writes = 0

  init(_ habit: HabitWithStats, record: HabitCheckin) {
    self.habit = habit
    self.record = record
  }

  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func replace(_ record: HabitCheckin) { self.record = record }

  func call(operation: String, request: Data) async throws -> Data {
    let input = try XCTUnwrap(JSONSerialization.jsonObject(with: request) as? [String: Any])
    if operation == "app-state.patch" {
      XCTAssertEqual(input["key"] as? String, "schedule_settings")
      let patch = try XCTUnwrap(input["patch"] as? [String: Bool])
      XCTAssertNotNil(patch["allowFutureHabitCheckins"])
      return try response(["applied": true])
    }
    XCTAssertEqual(input["habitId"] as? String, habit.id)
    if operation == "habits.list" {
      XCTAssertEqual(input["start"] as? String, record.date)
      XCTAssertEqual(input["end"] as? String, record.date)
      return try response(HabitPage(habits: [habit], checkins: [record]))
    }
    XCTAssertEqual(operation, "habits.checkin")
    XCTAssertEqual(input["date"] as? String, record.date)
    let expected = try XCTUnwrap(input["expected"] as? [String: Any])
    guard expected["value"] as? Double == record.value, expected["note"] as? String == record.note,
          expected["target"] as? Double == record.targetAtCheckin else {
      throw CocoaError(.fileWriteUnknown)
    }
    let value = try XCTUnwrap(input["value"] as? Double)
    let note = try XCTUnwrap(input["note"] as? String)
    writes += 1
    record = HabitCheckin(habitId: habit.id, date: record.date, value: value,
      targetAtCheckin: 10, completed: value >= 10, note: note, completedAt: nil,
      updatedAt: "", recordVersion: record.recordVersion + 1, syncRevision: 0)
    return try response(HabitCheckinMutationResult(checkin: record, event: nil))
  }

  private func response<T: Encodable>(_ value: T) throws -> Data {
    let payload = try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    return try JSONSerialization.data(withJSONObject: ["ok": true, "data": payload])
  }
}

final class HabitHistoryTests: XCTestCase {
  func testHabitDragTracksFingerAndReboundsAtModeEdges() {
    XCTAssertEqual(HabitListMode.allCases, [.today, .week, .month])
    for mode in HabitListMode.allCases {
      for dx: CGFloat in [-90, 90] {
        let step = dx < 0 ? 1 : -1
        let edge = mode.adjacent(step) == nil
        let offset = PagePanMotion.offset(dx: dx, width: 390, atEdge: edge)
        if edge { XCTAssertLessThan(abs(offset), abs(dx)) }
        else { XCTAssertEqual(offset, dx) }
      }
    }
    let short = PagePanMotion.release(dx: -24, dy: 0, velocity: 0)
    let flick = PagePanMotion.release(dx: -24, dy: 0, velocity: -800)
    let reversed = PagePanMotion.release(dx: -90, dy: 0, velocity: 400)
    XCTAssertNil(HabitDay.weekStep(release: short))
    XCTAssertEqual(HabitDay.weekStep(release: flick), 1)
    XCTAssertNil(HabitDay.weekStep(release: reversed))
  }

  func testHabitSwipeModesRespectEdgesAndRestoreMonth() throws {
    XCTAssertNil(HabitListMode.today.adjacent(-1))
    XCTAssertEqual(HabitListMode.today.adjacent(1), .week)
    XCTAssertEqual(HabitListMode.week.adjacent(1), .month)
    XCTAssertNil(HabitListMode.month.adjacent(1))
    XCTAssertEqual(HabitListMode.month.adjacent(-1), .week)
    XCTAssertEqual(HabitListMode.week.adjacent(-1), .today)
    var display = HabitDisplayPreferences()
    XCTAssertEqual(display.mode, .today)
    display.weekly = true
    XCTAssertEqual(display.mode, .week)
    display.mode = .month
    let data = try JSONEncoder().encode(display)
    XCTAssertEqual(try JSONDecoder().decode(HabitDisplayPreferences.self, from: data).mode, .month)
  }

  func testMonthStepFromEndOfJanuaryIncludesLeapDay() throws {
    let start = HabitDay(try XCTUnwrap(WorkspaceTime.parse("2024-01-31T12:00")))
    let feb = start.movingMonth(1)
    let days = HabitDay.period(feb.date, monthly: true, monday: false)
    XCTAssertEqual(days.first?.id, "2024-02-01")
    XCTAssertEqual(days.last?.id, "2024-02-29")
    XCTAssertEqual(days.count, 29)
    XCTAssertEqual(feb.movingMonth(1).id, "2024-03-01")
    XCTAssertEqual(start.movingMonth(-1).id, "2023-12-01")
  }


  func testNumberControlsOnlyFollowExplicitSelection() {
    let day = HabitDay(Date())
    var selection: HabitNumberSelection?
    selection = HabitNumberSelection.toggle(selection, habitId: "a", day: day)
    XCTAssertEqual(selection?.habitId, "a")
    selection = HabitNumberSelection.toggle(selection, habitId: "b", day: day)
    XCTAssertEqual(selection?.habitId, "b")
    let other = day.movingWeek(-1)
    selection = HabitNumberSelection.toggle(selection, habitId: "b", day: other)
    XCTAssertEqual(selection?.day, other)
    XCTAssertNil(HabitNumberSelection.toggle(selection, habitId: "b", day: other))
  }


  func testInlineInputRejectsInvalidNumbersAndPreservesPrecision() {
    for invalid in ["", " ", "-1", "NaN", "inf", "2.3.5", "1e999"] {
      XCTAssertNil(HabitEntryInput.parse(invalid))
    }
    for value in [0.0, 1, 0.25, 10.123456789] {
      XCTAssertEqual(HabitEntryInput.parse(HabitEntryInput.text(value)), value)
    }
    XCTAssertEqual(HabitEntryInput.parse(" 2,5 ", locale: Locale(identifier: "fr_FR")), 2.5)
  }


  func testWeekSwipeDirectionThresholdAndCivilDates() throws {
    func step(_ dx: CGFloat, _ dy: CGFloat, _ velocity: CGFloat) -> Int? {
      HabitDay.weekStep(release: PagePanMotion.release(dx: dx, dy: dy, velocity: velocity))
    }
    XCTAssertEqual(step(-65, 5, 0), 1)
    XCTAssertEqual(step(65, 5, 0), -1)
    XCTAssertNil(step(-16, 0, 0))
    XCTAssertNil(step(-65, 80, -800))
    XCTAssertNil(step(-65, 0, 400))
    let zone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
    let date = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-03-08T12:00:00Z"))
    let start = HabitDay(date, zone: zone)
    let next = start.movingWeek(1, zone: zone)
    XCTAssertEqual(next.id, "2026-03-15")
    XCTAssertEqual(next.movingWeek(-1, zone: zone), start)
  }

  func testWeekModeIsLocalAndPreservesPreviousDisplaySettings() throws {
    let data = Data(#"{"status":"all","order":["b","a"],"projects":["p"],"focusedProjects":[]}"#.utf8)
    var display = try JSONDecoder().decode(HabitDisplayPreferences.self, from: data)
    XCTAssertNil(display.weekly)
    display.weekly = true
    let saved = try JSONEncoder().encode(display)
    XCTAssertEqual(try JSONDecoder().decode(HabitDisplayPreferences.self, from: saved), display)
    XCTAssertEqual(display.order, ["b", "a"])
    XCTAssertEqual(display.projects, ["p"])
  }


  private var countHabit: HabitWithStats {
    HabitWithStats(id: "h", title: "Read", kind: "count", targetValue: 20,
      unit: "pages", color: "#008577", weekdays: [4], monthDays: [], startDate: "2024-01-01",
      endDate: nil, projectId: nil, archivedAt: nil, deletedAt: nil, createdAt: "", updatedAt: "",
      recordVersion: 2, syncRevision: 1, currentStreak: 0, longestStreak: 0, completionRate30: 0,
      statisticsPlannedDays: 0, statisticsCompletedDays: 0, statisticsCompletionRate: 0,
      statisticsTotalValue: 0, statisticsAverageValue: 0)
  }

  @MainActor func testFutureHabitPolicyGuardsWrites() async throws {
    let habit = countHabit
    let today = HabitDay(Date())
    let day = try XCTUnwrap(HabitDay.period(today.movingWeek(1).date, monthly: false, monday: true).first { $0.scheduled(habit) })
    let record = HabitCheckin(habitId: habit.id, date: day.id, value: 0, targetAtCheckin: 10,
      completed: false, note: "", completedAt: nil, updatedAt: "", recordVersion: 1, syncRevision: 0)
    let transport = HabitHistoryTransport(habit, record: record)
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let blocked = await model.setHabitCheckin(habit, day: day, value: 1, note: "", previous: record)
    XCTAssertFalse(blocked)
    await model.setFutureHabitCheckins(true)
    let allowed = await model.setHabitCheckin(habit, day: day, value: 1, note: "", previous: record)
    XCTAssertTrue(allowed)
    await model.setFutureHabitCheckins(false)
    let saved = await transport.record
    let cleared = await model.setHabitCheckin(habit, day: day, value: 0, note: "", previous: saved)
    XCTAssertFalse(cleared)
    let writes = await transport.writes
    XCTAssertEqual(writes, 1)
  }

  @MainActor func testCountDecrementPreservesNoteAndTargetAndCanUndo() async throws {
    let habit = countHabit
    let day = HabitDay(try XCTUnwrap(WorkspaceTime.parse("2024-02-29T12:00")))
    let original = HabitCheckin(habitId: habit.id, date: day.id, value: 1, targetAtCheckin: 10,
      completed: false, note: "keep", completedAt: nil, updatedAt: "", recordVersion: 1, syncRevision: 0)
    let transport = HabitHistoryTransport(habit, record: original)
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let saved = await model.setHabitCheckin(habit, day: day, value: HabitEntryInput.decrement(original.value),
      note: original.note, previous: original)
    XCTAssertTrue(saved)
    XCTAssertEqual(model.habitListRevision, 1)
    XCTAssertEqual(model.cardListRevision, 0)
    let updated = await transport.record
    XCTAssertEqual(updated.value, 0)
    XCTAssertEqual(updated.note, original.note)
    XCTAssertEqual(updated.targetAtCheckin, 10)
    XCTAssertEqual(HabitEntryInput.decrement(updated.value), 0)
    XCTAssertEqual(HabitEntryInput.decrement(4), 3)
    await model.undo()
    XCTAssertEqual(model.habitListRevision, 2)
    XCTAssertEqual(model.cardListRevision, 0)
    let restored = await transport.record
    XCTAssertEqual(restored.value, 1)
  }

  @MainActor func testCorrectionUndoRedoAndRemoteConflict() async throws {
    let habit = countHabit
    let day = HabitDay(try XCTUnwrap(WorkspaceTime.parse("2024-02-29T12:00")))
    func record(_ note: String) -> HabitCheckin {
      HabitCheckin(habitId: habit.id, date: day.id, value: 4, targetAtCheckin: 10,
        completed: false, note: note, completedAt: nil, updatedAt: "", recordVersion: 1, syncRevision: 0)
    }
    let original = record("first")
    let transport = HabitHistoryTransport(habit, record: original)
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let saved = await model.setHabitCheckin(habit, day: day, value: 12, note: "edited", previous: original)
    XCTAssertTrue(saved)
    XCTAssertEqual(model.checkinHistoryDate(for: habit.id, redo: false), day.id)
    XCTAssertNil(model.checkinHistoryDate(for: "other", redo: false))
    await model.undo()
    let undone = await transport.record
    XCTAssertEqual(undone.value, 4)
    XCTAssertEqual(undone.note, "first")
    XCTAssertEqual(model.checkinHistoryDate(for: habit.id, redo: true), day.id)
    await model.redo()
    let redone = await transport.record
    XCTAssertEqual(redone.value, 12)
    XCTAssertTrue(redone.completed)
    XCTAssertEqual(redone.note, "edited")
    await transport.replace(record("Mac"))
    await model.undo()
    let actual = await transport.record
    XCTAssertEqual(actual.note, "Mac")
    XCTAssertTrue(model.canUndo)
    XCTAssertFalse(model.canRedo)
    let writes = await transport.writes
    XCTAssertEqual(writes, 3)
    model.resetWorkspaceScopedCaches()
    XCTAssertNil(model.checkinHistoryDate(for: habit.id, redo: false))
  }
}
