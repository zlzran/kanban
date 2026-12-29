import Foundation
import UserNotifications

// Keep the existing main profile identifiers so upgrades retain pending notifications.
private let profile = ProcessInfo.processInfo.environment["YISHAN_REMINDER_PROFILE"] ?? ""
private let profileSuffix = profile.isEmpty ? "" : "." + profile
private let reminderPrefix = "yishankanban" + profileSuffix + ".reminder."
private let reminderCategory = "YISHANKANBAN_CARD_REMINDER"
private let responseQueueKey = "YishanKanbanReminderResponseQueue" + profileSuffix
private let registeredIDsKey = "YishanKanbanRegisteredReminderIDs" + profileSuffix
private let responseQueueLock = NSLock()

struct ScheduledReminder: Codable {
    let members: [[String: String]]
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
    let completeTitle: String?
    let openTitle: String?
}

private struct ReminderStatus: Encodable {
    let supported: Bool
    let authorization: String
    let canDeliver: Bool
}

private struct ReminderAction: Codable {
    let triggerAt: String?
    let action: String
    let reminderId: String
    let cardId: String
}

// Only timing and occurrence identity survive a restart. Never persist the notification text.
struct ReminderRegistration: Codable {
    let id: String
    let triggerAt: String?
    let fireAt: String?
}

struct RegisteredResult: Codable {
    let registrations: [ReminderRegistration]

    static func save(_ reminders: [ScheduledReminder], accepted: Set<String>,
                     defaults: UserDefaults = .standard) -> RegisteredResult {
        let rows = reminders.flatMap { request in
            request.members.compactMap { member -> ReminderRegistration? in
                guard let id = member["id"], accepted.contains(id),
                      let triggerAt = member["triggerAt"] else { return nil }
                return ReminderRegistration(id: id, triggerAt: triggerAt, fireAt: request.triggerAt)
            }
        }
        let result = RegisteredResult(registrations: rows)
        if let data = try? JSONEncoder().encode(result) { defaults.set(data, forKey: registeredIDsKey) }
        return result
    }

    static func load(defaults: UserDefaults = .standard) -> RegisteredResult {
        if let data = defaults.data(forKey: registeredIDsKey),
           let result = try? JSONDecoder().decode(Self.self, from: data) { return result }
        let legacy = defaults.stringArray(forKey: registeredIDsKey) ?? []
        return RegisteredResult(registrations: legacy.map { ReminderRegistration(id: $0, triggerAt: nil, fireAt: nil) })
    }
}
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
        guard response.notification.request.identifier.hasPrefix(reminderPrefix),
              let reminderId = content.userInfo["reminderId"] as? String,
              let cardId = content.userInfo["cardId"] as? String else {
            completionHandler(); return
        }
        guard response.actionIdentifier != UNNotificationDismissActionIdentifier else { completionHandler(); return }
        let members = content.userInfo["members"] as? [[String: String]]
        let trigger = members?.first?["triggerAt"] ?? content.userInfo["triggerAt"] as? String ?? ""
        let action = cardId.isEmpty ? "center" :
            response.actionIdentifier == "YISHANKANBAN_COMPLETE" ? "complete" :
            response.actionIdentifier == "YISHANKANBAN_SNOOZE_10" ? "snooze_10" : "open"
        responseQueueLock.lock()
        defer { responseQueueLock.unlock() }
        var values = UserDefaults.standard.array(forKey: responseQueueKey) as? [[String: String]] ?? []
        values.append(["triggerAt": trigger, "action": action, "reminderId": reminderId, "cardId": cardId])
        UserDefaults.standard.set(values, forKey: responseQueueKey)
        responseReady?()
        completionHandler()
    }
}

private var responseReady: (@convention(c) () -> Void)?
private let reminderDelegate = ReminderNotificationDelegate()

@_cdecl("yishankanban_reminder_notification_initialize")
public func initializeReminderNotifications(_ callback: @escaping @convention(c) () -> Void) {
    responseReady = callback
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
        return encoded(RegisteredResult(registrations: []))
    }
    let center = UNUserNotificationCenter.current()
    let snooze = UNNotificationAction(identifier: "YISHANKANBAN_SNOOZE_10",
        title: request.snoozeTitle ?? "Snooze 10 minutes", options: [])
    let open = UNNotificationAction(identifier: "YISHANKANBAN_OPEN", title: request.openTitle ?? "Open", options: [.foreground])
    let complete = UNNotificationAction(identifier: "YISHANKANBAN_COMPLETE",
        title: request.completeTitle ?? "Complete", options: [.foreground, .authenticationRequired])
    let categoriesSemaphore = DispatchSemaphore(value: 0)
    var categories = Set<UNNotificationCategory>()
    center.getNotificationCategories { existing in categories = existing; categoriesSemaphore.signal() }
    categoriesSemaphore.wait()
    categories = Set(categories.filter { $0.identifier != reminderCategory })
    categories.insert(UNNotificationCategory(identifier: reminderCategory,
        actions: [snooze, complete, open], intentIdentifiers: [], options: []))
    center.setNotificationCategories(categories)
    let reminders = Array((request.reminders ?? []).prefix(64))
    let pendingSemaphore = DispatchSemaphore(value: 0)
    var existing: [String: UNNotificationRequest] = [:]
    center.getPendingNotificationRequests { pending in
        for item in pending where item.identifier.hasPrefix(reminderPrefix) {
            existing[item.identifier] = item
        }
        pendingSemaphore.signal()
    }
    pendingSemaphore.wait()
    let desired = Set(reminders.map { reminderPrefix + $0.id })
    let obsolete = existing.keys.filter { !desired.contains($0) }
    if !obsolete.isEmpty { center.removePendingNotificationRequests(withIdentifiers: obsolete) }

    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let fallbackFormatter = ISO8601DateFormatter()
    let group = DispatchGroup()
    let lock = NSLock()
    var scheduledIds: [String] = []
    for reminder in reminders {
        guard let date = formatter.date(from: reminder.triggerAt) ?? fallbackFormatter.date(from: reminder.triggerAt) else { continue }
        let identifier = reminderPrefix + reminder.id
        if let old = existing[identifier],
           old.content.title == reminder.title, old.content.body == reminder.body,
           old.content.userInfo["members"] as? [[String: String]] == reminder.members,
           old.content.userInfo["cardId"] as? String == reminder.cardId,
           old.content.userInfo["triggerAt"] as? String == reminder.triggerAt,
           let next = (old.trigger as? UNCalendarNotificationTrigger)?.nextTriggerDate(),
           abs(next.timeIntervalSince(date)) < 1 {
            lock.lock()
            scheduledIds.append(contentsOf: reminder.members.compactMap { $0["id"] })
            lock.unlock()
            continue
        }
        let content = UNMutableNotificationContent()
        content.title = reminder.title
        content.body = reminder.body
        content.sound = .default
        content.categoryIdentifier = reminder.cardId.isEmpty ? "" : reminderCategory
        content.userInfo = ["members": reminder.members, "reminderId": reminder.id, "cardId": reminder.cardId, "triggerAt": reminder.triggerAt]
        let trigger: UNNotificationTrigger = date.timeIntervalSinceNow <= 1
            ? UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false)
            : UNCalendarNotificationTrigger(dateMatching: Calendar.current.dateComponents(
                [.year, .month, .day, .hour, .minute, .second], from: date), repeats: false)
        group.enter()
        center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: trigger)) { error in
            if error == nil { lock.lock(); scheduledIds.append(contentsOf: reminder.members.compactMap { $0["id"] }); lock.unlock() }
            group.leave()
        }
    }
    group.wait()
    return encoded(RegisteredResult.save(reminders, accepted: Set(scheduledIds)))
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
    if request.method == "delivered-reminders" {
        guard Bundle.main.bundleIdentifier != nil else { return encoded([[String: String]]()) }
        let semaphore = DispatchSemaphore(value: 0)
        var receipts = [[String: String]]()
        UNUserNotificationCenter.current().getDeliveredNotifications { notifications in
            for notification in notifications where notification.request.identifier.hasPrefix(reminderPrefix) {
                let info = notification.request.content.userInfo
                if let members = info["members"] as? [[String: String]] { receipts.append(contentsOf: members) }
                else if let id = info["reminderId"] as? String, let trigger = info["triggerAt"] as? String {
                    receipts.append(["id": id, "triggerAt": trigger])
                }
            }
            semaphore.signal()
        }
        semaphore.wait()
        return encoded(receipts)
    }
    if request.method == "registered-ids" {
        return encoded(RegisteredResult.load())
    }
    if request.method == "drain-responses" {
        responseQueueLock.lock()
        defer { responseQueueLock.unlock() }
        let rawActions = UserDefaults.standard.array(forKey: responseQueueKey) as? [[String: String]] ?? []
        UserDefaults.standard.removeObject(forKey: responseQueueKey)
        let actions = rawActions.compactMap { item -> ReminderAction? in
            guard let action = item["action"], let reminderId = item["reminderId"], let cardId = item["cardId"] else { return nil }
            return ReminderAction(triggerAt: item["triggerAt"], action: action, reminderId: reminderId, cardId: cardId)
        }
        return encoded(ActionsResult(actions: actions))
    }
    return strdup("{\"ok\":false,\"error\":\"unsupported_method\"}")
}
