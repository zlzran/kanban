import Foundation
import UserNotifications

private let reminderPrefix = "yishankanban.reminder."
private let reminderCategory = "YISHANKANBAN_CARD_REMINDER"
private let responseQueueKey = "YishanKanbanReminderResponseQueue"
private let registeredIDsKey = "YishanKanbanRegisteredReminderIDs"
private let responseQueueLock = NSLock()

private struct ScheduledReminder: Codable {
    let id: String
    let cardId: String
    let title: String
    let body: String
    let triggerAt: String
}

private struct ReminderRequest: Decodable {
    let method: String
    let reminders: [ScheduledReminder]?
    let snoozeTitle: String?
    let openTitle: String?
}

private struct ReminderStatus: Encodable {
    let supported: Bool
    let authorization: String
    let canDeliver: Bool
}

private struct ReminderAction: Codable {
    let action: String
    let reminderId: String
    let cardId: String
}

private struct ScheduleResult: Encodable { let scheduledIds: [String] }
private struct RegisteredResult: Encodable { let reminderIds: [String] }
private struct ActionsResult: Encodable { let actions: [ReminderAction] }
private struct BridgeResponse<T: Encodable>: Encodable { let ok: Bool; let result: T?; let error: String? }

private final class ReminderNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let content = response.notification.request.content
        guard let reminderId = content.userInfo["reminderId"] as? String,
              let cardId = content.userInfo["cardId"] as? String else {
            completionHandler(); return
        }
        let action = response.actionIdentifier == "YISHANKANBAN_SNOOZE_10" ? "snooze_10" : "open"
        responseQueueLock.lock()
        defer { responseQueueLock.unlock() }
        var values = UserDefaults.standard.array(forKey: responseQueueKey) as? [[String: String]] ?? []
        values.append(["action": action, "reminderId": reminderId, "cardId": cardId])
        UserDefaults.standard.set(values, forKey: responseQueueKey)
        completionHandler()
    }
}

private let reminderDelegate = ReminderNotificationDelegate()

@_cdecl("yishankanban_reminder_notification_initialize")
public func initializeReminderNotifications() {
    guard Bundle.main.bundleIdentifier != nil else { return }
    DispatchQueue.main.async { UNUserNotificationCenter.current().delegate = reminderDelegate }
}

private func authorizationName(_ status: UNAuthorizationStatus) -> String {
    switch status {
    case .notDetermined: return "not_determined"
    case .denied: return "denied"
    case .authorized: return "authorized"
    case .provisional: return "provisional"
    @unknown default: return "unknown"
    }
}

private func currentStatus() -> ReminderStatus {
    guard Bundle.main.bundleIdentifier != nil else {
        return ReminderStatus(supported: false, authorization: "unknown", canDeliver: false)
    }
    let semaphore = DispatchSemaphore(value: 0)
    var result = ReminderStatus(supported: true, authorization: "unknown", canDeliver: false)
    UNUserNotificationCenter.current().getNotificationSettings { settings in
        let name = authorizationName(settings.authorizationStatus)
        result = ReminderStatus(supported: true, authorization: name,
            canDeliver: settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional)
        semaphore.signal()
    }
    semaphore.wait()
    return result
}

private func encoded<T: Encodable>(_ result: T) -> UnsafeMutablePointer<CChar>? {
    let response = BridgeResponse(ok: true, result: result, error: nil)
    guard let data = try? JSONEncoder().encode(response), let value = String(data: data, encoding: .utf8) else { return nil }
    return strdup(value)
}

private func replaceSchedule(_ request: ReminderRequest) -> UnsafeMutablePointer<CChar>? {
    guard Bundle.main.bundleIdentifier != nil else {
        return encoded(ScheduleResult(scheduledIds: []))
    }
    let center = UNUserNotificationCenter.current()
    let snooze = UNNotificationAction(identifier: "YISHANKANBAN_SNOOZE_10",
        title: request.snoozeTitle ?? "Snooze 10 minutes", options: [])
    let open = UNNotificationAction(identifier: "YISHANKANBAN_OPEN", title: request.openTitle ?? "Open", options: [.foreground])
    let categoriesSemaphore = DispatchSemaphore(value: 0)
    var categories = Set<UNNotificationCategory>()
    center.getNotificationCategories { existing in categories = existing; categoriesSemaphore.signal() }
    categoriesSemaphore.wait()
    categories = Set(categories.filter { $0.identifier != reminderCategory })
    categories.insert(UNNotificationCategory(identifier: reminderCategory,
        actions: [snooze, open], intentIdentifiers: [], options: []))
    center.setNotificationCategories(categories)
    let reminders = Array((request.reminders ?? []).prefix(64))
    let pendingSemaphore = DispatchSemaphore(value: 0)
    var oldIdentifiers: [String] = []
    center.getPendingNotificationRequests { pending in
        oldIdentifiers = pending.map(\.identifier).filter { $0.hasPrefix(reminderPrefix) }
        pendingSemaphore.signal()
    }
    pendingSemaphore.wait()
    center.removePendingNotificationRequests(withIdentifiers: oldIdentifiers)

    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let fallbackFormatter = ISO8601DateFormatter()
    let group = DispatchGroup()
    let lock = NSLock()
    var scheduledIds: [String] = []
    for reminder in reminders {
        guard let date = formatter.date(from: reminder.triggerAt) ?? fallbackFormatter.date(from: reminder.triggerAt) else { continue }
        let content = UNMutableNotificationContent()
        content.title = reminder.title
        content.body = reminder.body
        content.sound = .default
        content.categoryIdentifier = reminderCategory
        content.userInfo = ["reminderId": reminder.id, "cardId": reminder.cardId]
        let trigger: UNNotificationTrigger = date.timeIntervalSinceNow <= 1
            ? UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false)
            : UNCalendarNotificationTrigger(dateMatching: Calendar.current.dateComponents(
                [.year, .month, .day, .hour, .minute, .second], from: date), repeats: false)
        group.enter()
        center.add(UNNotificationRequest(identifier: reminderPrefix + reminder.id, content: content, trigger: trigger)) { error in
            if error == nil { lock.lock(); scheduledIds.append(reminder.id); lock.unlock() }
            group.leave()
        }
    }
    group.wait()
    UserDefaults.standard.set(scheduledIds, forKey: registeredIDsKey)
    return encoded(ScheduleResult(scheduledIds: scheduledIds))
}

@_cdecl("yishankanban_reminder_notification_request")
public func reminderNotificationRequest(_ raw: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>? {
    guard let raw, let data = String(cString: raw).data(using: .utf8),
          let request = try? JSONDecoder().decode(ReminderRequest.self, from: data) else {
        return strdup("{\"ok\":false,\"error\":\"invalid_request\"}")
    }
    if request.method == "request-permission" {
        guard Bundle.main.bundleIdentifier != nil else {
            return encoded(ReminderStatus(supported: false, authorization: "unknown", canDeliver: false))
        }
        let semaphore = DispatchSemaphore(value: 0)
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in semaphore.signal() }
        semaphore.wait()
        return encoded(currentStatus())
    }
    if request.method == "status" { return encoded(currentStatus()) }
    if request.method == "replace-schedule" { return replaceSchedule(request) }
    if request.method == "registered-ids" {
        return encoded(RegisteredResult(reminderIds: UserDefaults.standard.stringArray(forKey: registeredIDsKey) ?? []))
    }
    if request.method == "drain-responses" {
        responseQueueLock.lock()
        defer { responseQueueLock.unlock() }
        let rawActions = UserDefaults.standard.array(forKey: responseQueueKey) as? [[String: String]] ?? []
        UserDefaults.standard.removeObject(forKey: responseQueueKey)
        let actions = rawActions.compactMap { item -> ReminderAction? in
            guard let action = item["action"], let reminderId = item["reminderId"], let cardId = item["cardId"] else { return nil }
            return ReminderAction(action: action, reminderId: reminderId, cardId: cardId)
        }
        return encoded(ActionsResult(actions: actions))
    }
    return strdup("{\"ok\":false,\"error\":\"unsupported_method\"}")
}
