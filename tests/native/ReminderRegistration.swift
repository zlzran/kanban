import Foundation

// Run via scripts/test-reminder-registration.sh. No live notification requests or workspace access.
@main
struct RegistrationCheck {
    static func main() throws {
        let suite = CommandLine.arguments[1]
        precondition(suite.hasPrefix("test.reminder."))
        let defaults = UserDefaults(suiteName: suite)!
        if CommandLine.arguments[2] == "write" {
            let request = ScheduledReminder(members: [
                ["id": "a", "triggerAt": "2026-01-01T22:00:00.000Z"],
                ["id": "b", "triggerAt": "2026-01-02T06:00:00.000Z"]
            ], id: "summary.a", cardId: "", title: "private", body: "private", triggerAt: "2026-01-02T08:00:00.000Z")
            let failed = ScheduledReminder(members: [["id": "c", "triggerAt": request.triggerAt]],
                id: "c", cardId: "private", title: "private", body: "private", triggerAt: request.triggerAt)
            _ = RegisteredResult.save([request, failed], accepted: ["a", "b"], defaults: defaults)
            precondition(defaults.synchronize())
        } else if CommandLine.arguments[2] == "isolated" {
            precondition(RegisteredResult.load(defaults: defaults).registrations.isEmpty)
            _ = RegisteredResult.save([], accepted: [], defaults: defaults)
            precondition(defaults.synchronize())
        } else {
            defer { defaults.removePersistentDomain(forName: suite) }
            let result = RegisteredResult.load(defaults: defaults)
            let rows = result.registrations
            precondition(rows.map(\.id) == ["a", "b"])
            precondition(rows[0].triggerAt == "2026-01-01T22:00:00.000Z")
            precondition(rows[1].triggerAt == "2026-01-02T06:00:00.000Z")
            precondition(rows.allSatisfy { $0.fireAt == "2026-01-02T08:00:00.000Z" })
            let encoded = try JSONEncoder().encode(result)
            precondition(!String(decoding: encoded, as: UTF8.self).contains("private"))
            _ = RegisteredResult.save([], accepted: [], defaults: defaults)
            precondition(RegisteredResult.load(defaults: defaults).registrations.isEmpty)
            print("Native reminder restart check passed")
        }
    }
}
