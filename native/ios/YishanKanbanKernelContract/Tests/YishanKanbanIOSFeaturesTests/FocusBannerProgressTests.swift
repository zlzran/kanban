@testable import YishanKanbanIOSFeatures
import YishanKanbanKernelContract
import XCTest

final class FocusBannerProgressTests: XCTestCase {
  private func session(running: Bool = true, elapsed: Double? = nil) -> IOSFocusState {
    IOSFocusState(cardId: "task", targetType: "card", startedAt: 1000, endsAt: 5000,
      remainingMs: 3000, durationMs: 4000, running: running, elapsedMs: elapsed)
  }

  private func date(_ seconds: Double) -> Date { Date(timeIntervalSince1970: seconds) }

  func testCountdownTracksElapsedFractionAndClampsClockChanges() {
    XCTAssertEqual(session().countdownFraction(at: date(0)), 0)
    XCTAssertEqual(session().countdownFraction(at: date(2)), 0.25)
    XCTAssertEqual(session().countdownFraction(at: date(9)), 1)
    XCTAssertEqual(session(running: false).countdownFraction(at: date(9)), 0.25)
  }

  func testSettlementFreezesElapsedAndKeepsOriginalSessionOnResume() {
    let live = session(elapsed: 59_000)
    let paused = live.toggled(at: 2000)
    XCTAssertEqual(paused.creditedElapsed(at: date(99)), 60_000)
    XCTAssertEqual(paused.toggled(at: 99000).creditedElapsed(at: date(100)), 61_000)
    XCTAssertEqual(session().toggled(at: 2000).creditedElapsed(at: date(9)), 1000)
    XCTAssertLessThan(session(elapsed: 58_999).creditedElapsed(at: date(2)), 60_000)
  }

  func testHistorySummaryDoesNotCountImportedTimeAsSessions() throws {
    let data = Data(#"{"minutes":80,"legacyMinutes":50,"sessions":2,"activeDays":1}"#.utf8)
    let summary = try JSONDecoder().decode(KernelClient.FocusHistorySummary.self, from: data)
    XCTAssertEqual(summary.average, 15)
  }

  func testStopwatchAlternatesAndFreezes() {
    let timer = session(elapsed: 0)
    XCTAssertNil(timer.countdownFraction(at: date(2)))
    XCTAssertEqual(timer.sweepOffset(at: date(1), reduceMotion: false), 0)
    XCTAssertEqual(timer.sweepOffset(at: date(3.4), reduceMotion: false), 0.7584, accuracy: 0.0001)
    XCTAssertEqual(timer.sweepOffset(at: date(5.8), reduceMotion: false), 0, accuracy: 0.0001)
    XCTAssertEqual(timer.sweepOffset(at: date(1), reduceMotion: true), 0.38)
    let paused = session(running: false, elapsed: 1200)
    XCTAssertEqual(paused.sweepOffset(at: date(10), reduceMotion: false),
      session(elapsed: 1200).sweepOffset(at: date(1), reduceMotion: false))
  }
}
