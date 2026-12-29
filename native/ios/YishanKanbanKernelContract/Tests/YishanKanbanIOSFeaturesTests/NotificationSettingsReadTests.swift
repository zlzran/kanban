import Testing
@testable import YishanKanbanIOSFeatures

@Test func notificationSettingsFirstReplyWins() async {
  let value = await NotificationSettingsRead.read { reply in
    reply(2)
    reply(1)
  }
  #expect(value == 2)
}

@Test func notificationSettingsMissingAndLateRepliesDoNotBlockNextRead() async {
  var delayed: (@Sendable (Int) -> Void)?
  let value = await NotificationSettingsRead.read(timeout: .milliseconds(20)) { delayed = $0 }
  #expect(value == nil)
  delayed?(2)
  let next = await NotificationSettingsRead.read { $0(1) }
  #expect(next == 1)
}

@Test func notificationSettingsCancellationEndsPendingRead() async {
  let (started, signal) = AsyncStream<Void>.makeStream()
  let task = Task {
    await NotificationSettingsRead.read(timeout: .seconds(30)) { _ in signal.finish() }
  }
  for await _ in started {}
  task.cancel()
  let value = await task.value
  #expect(value == nil)
}
