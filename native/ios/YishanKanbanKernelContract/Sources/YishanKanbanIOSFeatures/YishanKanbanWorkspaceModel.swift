#if canImport(YishanKanbanKernelContract)
import YishanKanbanKernelContract
#endif
import Foundation
import CryptoKit
#if os(iOS)
import UserNotifications
#endif

// A notification daemon that never replies must not hold up workspace sync.
// A task group would still wait for its unresponsive child when leaving scope.
enum NotificationSettingsRead {
  static func read(timeout: Duration = .seconds(2),
                   request: (@escaping @Sendable (Int) -> Void) -> Void) async -> Int? {
    guard !Task.isCancelled else { return nil }
    let (stream, result) = AsyncStream<Int>.makeStream(bufferingPolicy: .bufferingOldest(1))
    let timer = Task {
      do { try await Task.sleep(for: timeout) } catch { return }
      result.finish()
    }
    defer { timer.cancel(); result.finish() }
    request { value in
      result.yield(value)
      result.finish()
    }
    var iterator = stream.makeAsyncIterator()
    let value = await iterator.next()
    return Task.isCancelled ? nil : value
  }

#if os(iOS)
  static func authorization(_ center: UNUserNotificationCenter) async -> UNAuthorizationStatus? {
    let raw = await read { reply in
      center.getNotificationSettings { reply($0.authorizationStatus.rawValue) }
    }
    return raw.flatMap(UNAuthorizationStatus.init(rawValue:))
  }
#endif
}

struct NoteImportFiles: Sendable {
  struct Source: Sendable {
    let path, title, text: String
  }
  struct Image: Sendable {
    let data: Data
    let ext, name: String
    var uri: String { "yishankanban-attachment://image/" + name }
  }
  var notes: [Source] = []
  var images: [String: Image] = [:]
  var loose = true

  static func read(_ urls: [URL]) throws -> Self {
    let access = urls.filter { $0.startAccessingSecurityScopedResource() }
    defer { for url in access { url.stopAccessingSecurityScopedResource() } }
    let keys: Set<URLResourceKey> = [.isSymbolicLinkKey, .isDirectoryKey, .isRegularFileKey, .fileSizeKey]
    var result = Self()
    var remaining = 100 * 1024 * 1024
    func visit(_ url: URL, _ path: String, _ depth: Int) throws {
      try Task.checkCancellation()
      guard depth <= 32 else { throw URLError(.badURL) }
      let info = try url.resourceValues(forKeys: keys)
      guard info.isSymbolicLink != true else { throw URLError(.noPermissionsToReadFile) }
      if info.isDirectory == true {
        result.loose = false
        let children = try FileManager.default.contentsOfDirectory(at: url, includingPropertiesForKeys: Array(keys),
                                                                    options: [.skipsHiddenFiles])
        for child in children.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
          try visit(child, path.isEmpty ? child.lastPathComponent : path + "/" + child.lastPathComponent, depth + 1)
        }
        return
      }
      let ext = url.pathExtension.lowercased()
      let markdown = ["md", "markdown"].contains(ext)
      guard markdown || ["png","jpg","jpeg","webp","avif","gif"].contains(ext) else { return }
      guard info.isRegularFile == true, let size = info.fileSize, size <= min(remaining, 20 * 1024 * 1024) else {
        throw URLError(.dataLengthExceedsMaximum)
      }
      let bytes = try Data(contentsOf: url)
      guard bytes.count == size else { throw URLError(.cannotDecodeContentData) }
      remaining -= size
      if markdown {
        guard result.notes.count < 500, let text = String(data: bytes, encoding: .utf8) else {
          throw URLError(.cannotDecodeContentData)
        }
        result.notes.append(Source(path: path, title: url.deletingPathExtension().lastPathComponent,
          text: text.hasPrefix("\u{feff}") ? String(text.dropFirst()) : text))
      } else {
        let suffix = ext == "jpeg" ? "jpg" : ext
        let name = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() + "." + suffix
        guard result.images[path] == nil else { throw URLError(.badURL) }
        result.images[path] = Image(data: bytes, ext: suffix, name: name)
      }
    }
    for url in urls {
      let folder = try url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true
      if folder && urls.count != 1 { throw URLError(.badURL) }
      try visit(url, folder ? "" : url.lastPathComponent, 0)
    }
    guard !result.notes.isEmpty else { throw URLError(.zeroByteResource) }
    return result
  }

  static func scopedNotes(_ cards: [BoardCard], board: String?, parent: String?) -> [BoardCard] {
    let parents = Dictionary(cards.map { ($0.id, $0.parentId) }, uniquingKeysWith: { first, _ in first })
    return cards.filter { card in
      guard card.cardType == .note, board == nil || board == card.boardId else { return false }
      guard let parent else { return true }
      var current: String? = card.id
      var visited = Set<String>()
      while let id = current, visited.insert(id).inserted {
        if id == parent { return true }
        current = parents[id] ?? nil
      }
      return false
    }
  }
}

enum LunarLabel {
  static func months(_ dates: [Date], locale: Locale, zone: TimeZone = .current) -> String {
    var names: [String] = []
    for date in dates {
      let full = text(date, full: true, locale: locale, zone: zone)
      guard let end = full.firstIndex(of: "月") else { continue }
      let month = String(full[...end])
      if !names.contains(month) { names.append(month) }
    }
    return names.isEmpty ? "" : "农历" + names.joined(separator: " · ")
  }

  static func accessible(_ date: Date, locale: Locale, zone: TimeZone = .current) -> String {
    let name = text(date, full: true, locale: locale, zone: zone)
    return name.isEmpty ? "" : "农历" + name
  }

  static func text(_ date: Date, full: Bool, locale: Locale, zone: TimeZone = .current) -> String {
    guard locale.language.languageCode?.identifier == "zh" else { return "" }
    var calendar = Calendar(identifier: .chinese)
    calendar.timeZone = zone
    let parts = calendar.dateComponents([.month, .day], from: date)
    guard let month = parts.month, let day = parts.day, (1...12).contains(month), (1...30).contains(day) else { return "" }
    let months = ["正","二","三","四","五","六","七","八","九","十","十一","腊"]
    let digits = ["一","二","三","四","五","六","七","八","九","十"]
    let name = (parts.isLeapMonth == true ? "闰" : "") + months[month - 1] + "月"
    let value = day == 30 ? "三十" : day == 20 ? "二十" :
      (day <= 10 ? "初" : day < 20 ? "十" : "廿") + digits[(day - 1) % 10]
    return full ? name + value : day == 1 ? name : value
  }
}

public enum WorkspaceAdmission: Equatable {
  case allow, confirmReplacement, deny

  public static func decide(known: [String], target: String, isPro: Bool, importing: Bool) -> Self {
    let existing = Set(known)
    if isPro || existing.count < 2 || existing.contains(target) { return .allow }
    return importing && existing.count == 2 ? .confirmReplacement : .deny
  }
}

enum SearchDisplay {
  static func isInbox(_ name: String) -> Bool {
    let key = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return key == "__yishankanban_inbox__" || key.hasPrefix("__yishankanban_project_inbox__:")
  }

  static func title(_ name: String, boardID: String? = nil) -> String {
    if isInbox(name) || boardID.map(isInbox) == true { return String(localized: "收件箱") }
    return name
  }

  static func path(_ value: String) -> String {
    value.components(separatedBy: " / ").map { part in
      part.components(separatedBy: " > ").map { title($0) }.joined(separator: " > ")
    }.joined(separator: " / ")
  }
}

extension SearchResult {
  var displayTitle: String { SearchDisplay.title(title, boardID: type == "board" ? id : nil) }
}

struct SearchMatches {
  private let expression: NSRegularExpression?

  init(_ query: String) {
    var terms: [String] = []
    for (index, piece) in query.components(separatedBy: "\"").enumerated() {
      if index.isMultiple(of: 2) {
        terms += piece.split(whereSeparator: \.isWhitespace).map(String.init)
      } else if !piece.isEmpty { terms.append(piece) }
    }
    let pattern = terms.prefix(32).sorted { $0.count > $1.count }
      .map { NSRegularExpression.escapedPattern(for: $0) }.joined(separator: "|")
    expression = pattern.isEmpty ? nil : try? NSRegularExpression(pattern: pattern, options: .caseInsensitive)
  }

  func first(_ text: String) -> Range<String.Index>? {
    guard let match = expression?.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
    return Range(match.range, in: text)
  }

  func preview(_ content: String, blocks: [String] = []) -> String {
    var text = content
    var hit = first(content)
    if hit == nil {
      for block in blocks {
        if let match = first(block) { text = block; hit = match; break }
      }
    }
    let start = hit.flatMap { text.index($0.lowerBound, offsetBy: -10, limitedBy: text.startIndex) } ?? text.startIndex
    let sample = text[start...].prefix(max(160, (hit.map { text[$0].count } ?? 0) + 20))
    return (start == text.startIndex ? "" : "…") + sample.replacingOccurrences(of: "[\\r\\n\\t]", with: " ", options: .regularExpression)
  }

  func ranges(_ text: String) -> [Range<String.Index>] {
    expression?.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { Range($0.range, in: text) } ?? []
  }
}

extension KanbanShell {
  var displayTitle: String { SearchDisplay.title(title, boardID: id) }
}

public struct IOSRepeatPolicy: Equatable, Sendable {
  public enum Missed: String, Codable, Sendable { case all, latest, skip }
  private struct Payload: Codable {
    let date: String?
    let count: Int?
    let missed: Missed?
  }
  var date: String?
  var countText = ""
  private(set) var supported = true

  public init(raw: String? = nil) {
    guard let raw else { return }
    let data = Data(raw.utf8)
    guard let fields = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          Set(fields.keys).isSubset(of: ["date", "count", "missed"]),
          !fields.values.contains(where: { $0 is NSNull }),
          let payload = try? JSONDecoder().decode(Payload.self, from: data) else {
      supported = false
      return
    }
    date = payload.date
    countText = payload.count.map(String.init) ?? ""
    supported = valid
  }

  static func day(_ value: Date, zone: TimeZone = .current) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.timeZone = zone
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter.string(from: value)
  }

  var valid: Bool {
    guard supported else { return false }
    if let date {
      guard let local = WorkspaceTime.parse(date + "T12:00"), Self.day(local) == date else { return false }
    }
    return countText.isEmpty || (Int(countText).map { (1...10000).contains($0) } ?? false)
  }

  func encoded() throws -> String? {
    guard valid else { throw CocoaError(.coderInvalidValue) }
    guard date != nil || !countText.isEmpty else { return nil }
    let payload = Payload(date: date, count: Int(countText), missed: nil)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    return String(decoding: try encoder.encode(payload), as: UTF8.self)
  }
}

enum SearchTool: String, Identifiable {
  case project = "项目", lifecycle = "数据范围", status = "卡片状态", date = "时间"
  case board = "看板", folder = "目录", tag = "标签", more = "更多筛选"
  var id: String { rawValue }
}

struct MobileSearchOptions: Equatable {
  var projects = Set<String>(), types = Set<String>(), statuses = Set<String>()
  var lifecycle: Set<String> = ["active"]
  var important = false, merge = false, notes = false
  var board = "", folder = "", tag = ""
  var scope = "", order = "relevance", dateField = "updated", range = 0
  var tagIds = Set<String>()
  var from = Date(timeIntervalSince1970: 0), through = Date(timeIntervalSince1970: 0)
  var dates: (String?, String?) {
    guard range != 0 else { return (nil,nil) }
    let cal = Calendar.current, today = cal.startOfDay(for: Date())
    let start = range == -2 ? cal.startOfDay(for: from) : cal.date(byAdding: .day, value: range == -1 ? -1 : 1-range, to: today)!
    let end = cal.date(byAdding: .day, value: range == -1 ? 0 : 1, to: range == -2 ? cal.startOfDay(for: through) : today)!
    let format = ISO8601DateFormatter()
    return (format.string(from:start),format.string(from:end))
  }
}

extension MobileSearchOptions {
  mutating func selectScope(_ key: String) {
    guard selectedScope != key else { return }
    var next = MobileSearchOptions(projects: projects, lifecycle: lifecycle, notes: key == "note")
    next.scope = next.notes ? "" : key
    next.order = order
    next.range = range
    next.dateField = dateField
    next.from = from
    next.through = through
    self = next
  }
  var selectedScope: String { notes ? "note" : scope }
  var quickTools: [SearchTool] {
    switch selectedScope {
    case "note": return [.project,.board,.folder,.tag]
    case "task": return [.project,.status,.tag,.date]
    case "project": return [.lifecycle,.date]
    default: return [.project,.lifecycle,.date]
    }
  }
  mutating func reset(_ key: SearchTool) {
    switch key {
    case .project: projects = []
    case .lifecycle: lifecycle = ["active"]
    case .date:
      range = 0; dateField = "updated"
      from = Date(timeIntervalSince1970: 0); through = from
    case .board: board = ""
    case .folder: folder = ""
    case .tag: tag = ""; tagIds = []
    case .status: statuses = []
    case .more: self = MobileSearchOptions(notes: notes, scope: scope)
    }
    if key == .project || key == .lifecycle { board = ""; tag = "" }
    if key == .project || key == .lifecycle || key == .board { folder = "" }
  }
}

enum IOSAppSection: String, Hashable {
  case now, inbox, projects, planning, search
  case important, habits, tags, statistics, settings

  static let selectionKey = "yishankanban.ios.selected-section"

  static func initialSelection(in defaults: UserDefaults = .standard) -> Self {
    defaults.string(forKey: selectionKey).flatMap(Self.init(rawValue:)) ?? .projects
  }

  func remember(in defaults: UserDefaults = .standard) {
    defaults.set(rawValue, forKey: Self.selectionKey)
  }

  static let moreItems: [Self] = [.habits, .tags, .statistics, .settings]

  var bottomIcon: String {
    switch self {
    case .projects: return "Nav-boards"
    case .planning: return "Nav-overdue"
    default: return "Nav-" + rawValue
    }
  }

  var bottomSection: Self { self == .important ? .now : self }

  var moreTitle: String? {
    switch self {
    case .now: return String(localized: "今天")
    case .inbox: return String(localized: "收件箱")
    case .projects: return String(localized: "项目")
    case .planning: return String(localized: "日历")
    case .habits: return String(localized: "习惯")
    case .tags: return "Tag"
    case .statistics: return String(localized: "统计")
    case .settings: return String(localized: "设置")
    default: return nil
    }
  }

  func moreDestination(pinned: Self?) -> Self? {
    guard let pinned, pinned.moreTitle != nil, pinned != bottomSection else { return nil }
    return pinned
  }
}

// Device-local navigation only. A single ordered list keeps hidden destinations
// in their chosen positions when they are pinned again.
struct IOSBottomLayout: Equatable {
  typealias Item = IOSAppSection
  static let primary: [Item] = [.now, .inbox, .projects, .planning]
  static let items = primary + Item.moreItems
  private(set) var order = items
  private(set) var pinned = Set(items)

  init(saved: String = "") {
    guard let parts = try? JSONDecoder().decode([[String]].self, from: Data(saved.utf8)),
          parts.count == 2 else { return }
    var seen = Set<Item>()
    let known = parts[0].compactMap(Item.init(rawValue:)).filter { Self.items.contains($0) && seen.insert($0).inserted }
    guard !known.isEmpty else { return }
    order = known + Self.items.filter { !seen.contains($0) }
    pinned = Set(parts[1].compactMap(Item.init(rawValue:))).intersection(Self.items)
    if pinned.isEmpty { pinned = [.settings] }
  }

  var saved: String {
    let parts = [order.map(\.rawValue), visible.map(\.rawValue)]
    guard let data = try? JSONEncoder().encode(parts) else { return "" }
    return String(decoding: data, as: UTF8.self)
  }
  var visible: [Item] { order.filter { pinned.contains($0) } }
  func remembered(_ item: Item?) -> Item {
    if let item, visible.dropFirst(4).contains(item) { return item }
    return visible.last ?? .settings
  }

  func bar(_ item: Item?) -> [Item] {
    let slot = remembered(item)
    return Array(visible.filter { $0 != slot }.prefix(4)) + [slot]
  }

  func overflow(_ item: Item?) -> [Item] {
    let shown = Set(bar(item))
    return visible.filter { !shown.contains($0) }
  }

  mutating func toggle(_ item: Item) {
    guard order.contains(item), pinned.count > 1 || !pinned.contains(item) else { return }
    pinned.formSymmetricDifference([item])
  }

  mutating func move(_ indices: IndexSet, to destination: Int) {
    guard (0...order.count).contains(destination), indices.allSatisfy(order.indices.contains) else { return }
    let moved = indices.map { order[$0] }
    for index in indices.reversed() { order.remove(at: index) }
    order.insert(contentsOf: moved, at: destination - indices.count(in: 0..<destination))
  }
}

func pendingBatchText(_ text: String, created: Int) -> String {
  guard created > 0 else { return text }
  var remaining = created
  return text.components(separatedBy: .newlines).filter { line in
    guard remaining > 0, !parseBatchCardEntries(line).isEmpty else { return true }
    remaining -= 1
    return false
  }.joined(separator: "\n")
}

func parseBatchCardEntries(_ text: String) -> [(title: String, content: String)] {
  text.components(separatedBy: .newlines).compactMap { line in
    let value = line.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return nil }
    let pieces = value.split(maxSplits: 1, omittingEmptySubsequences: false, whereSeparator: { $0 == "|" || $0 == "｜" })
    let title = String(pieces[0]).trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty else { return nil }
    let content = pieces.count > 1
      ? String(pieces[1]).trimmingCharacters(in: .whitespacesAndNewlines) : ""
    return (title: title, content: content)
  }
}

struct SidebarPlacement {
  let lift: CGFloat
  let panelHeight: CGFloat

  init(height: CGFloat, saved: Double, translation: CGFloat, expanded: Bool, actions: Int) {
    // Reserve the bottom navigation, handle, and an eight-point top margin.
    let travel = max(0, height - 64 - 42 - 8)
    panelHeight = min(CGFloat(actions * 42 + 10), max(0, travel - 6))
    let limit = expanded ? max(0, travel - panelHeight - 6) : travel
    let start = min(limit, max(0, CGFloat(saved)))
    lift = min(limit, max(0, start - translation))
  }
}

struct NoteHistoryTarget: Identifiable, Equatable {
  let projectId: String
  let noteId: String
  var blockId: String? = nil
  var id: String { "\(projectId):\(noteId):\(blockId ?? "")" }

  static func resolve(_ location: ReferenceLocation, expectedNote: String? = nil) -> Self? {
    guard location.navigable, let project = location.projectId, !project.isEmpty,
          location.targetType == "note" || location.targetType == "note_block",
          expectedNote == nil || location.cardId == expectedNote else { return nil }
    if location.targetType == "note_block" {
      guard location.blockId == location.targetId, !location.targetId.isEmpty else { return nil }
    }
    return Self(projectId: project, noteId: location.cardId, blockId: location.blockId)
  }
}

enum IOSNoteEncoding {
  static func payload(_ value: [String: JSONValue]) -> String? {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    return try? encoder.encode(value).base64EncodedString()
  }
}

extension IOSFocusState {
  static let limit = 60
  var sessions: [Self] { [self] + (pausedSessions ?? []) }
  func sessionForCompletedCard(_ id: String) -> Self? {
    sessions.first { $0.targetKey == "card:" + id }
  }

  func isActiveCardFocus(_ id: String) -> Bool {
    sessions.contains { $0.targetKey == "card:" + id && ($0.running || $0.isUntimed) }
  }

  var isUntimed: Bool { untimed == true }
  static func addingUntimed(_ id: String, to head: Self?, at now: Double) -> Self? {
    let items = head?.sessions ?? []
    guard items.count < limit, !items.contains(where: { $0.targetKey == "card:" + id }) else { return head }
    let marker = Self(cardId: id, targetType: "card", startedAt: now, endsAt: now,
      remainingMs: 0, durationMs: 0, running: false, untimed: true, sessionId: UUID().uuidString.lowercased())
    guard let head else { return marker }
    return head.attaching([marker] + (head.pausedSessions ?? []))
  }

  func countdownFraction(at date: Date) -> Double? {
    guard elapsedMs == nil else { return nil }
    return min(1, max(0, 1 - clockMs(at: date) / max(1, durationMs)))
  }

  // Use accumulated session time so pausing and resuming preserve the sweep position.
  func sweepOffset(at date: Date, reduceMotion: Bool) -> Double {
    if reduceMotion { return 0.38 }
    let phase = clockMs(at: date).truncatingRemainder(dividingBy: 4800) / 2400
    return 0.24 * 3.16 * (1 - cos(.pi * phase)) / 2
  }

  var targetKey: String { targetType + ":" + cardId }

  func creditedElapsed(at date: Date) -> Double {
    elapsedMs == nil ? max(0, durationMs - clockMs(at: date)) : max(0, clockMs(at: date))
  }


  func attaching(_ waiting: [IOSFocusState]) -> Self {
    Self(cardId: cardId, targetType: targetType, startedAt: startedAt, endsAt: endsAt,
      remainingMs: remainingMs, durationMs: durationMs, running: running,
      elapsedMs: elapsedMs, pausedSessions: waiting, untimed: untimed, sessionId: sessionId)
  }

  var nextPaused: Self? {
    guard let queue = pausedSessions, let first = queue.first else { return nil }
    return first.attaching(Array(queue.dropFirst()))
  }

  func toggled(at now: Double) -> Self {
    if isUntimed { return self }
    let left = running ? max(0, endsAt - now) : remainingMs
    return Self(cardId: cardId, targetType: targetType, startedAt: elapsedMs == nil ? startedAt : now,
      endsAt: elapsedMs != nil || running ? endsAt : now + left,
      remainingMs: elapsedMs == nil ? left : 0, durationMs: durationMs, running: !running,
      elapsedMs: elapsedMs.map { $0 + (running ? max(0, now - startedAt) : 0) }, pausedSessions: pausedSessions, sessionId: sessionId)
  }

  func switching(to target: Self, at now: Double) -> Self? {
    if running && elapsedMs == nil && endsAt <= now { return nil }
    if targetKey == target.targetKey { return running ? self : toggled(at: now) }
    var waiting = pausedSessions ?? []
    let next: Self
    if let index = waiting.firstIndex(where: { $0.targetKey == target.targetKey }) {
      guard !waiting[index].isUntimed else { return nil }
      next = waiting.remove(at: index).toggled(at: now)
    } else {
      guard waiting.count < Self.limit - 1 else { return nil }
      next = target
    }
    waiting.insert((running ? toggled(at: now) : self).attaching([]), at: 0)
    return next.attaching(waiting)
  }
}

enum LocalDelivery {
  static func reminderID(workspace: String, id: String) -> String {
    "yishankanban.reminder.\(workspace.utf8.count).\(workspace).\(id)"
  }

  static func deadline(_ state: IOSFocusState?) -> Date? {
    guard let state, state.running, state.elapsedMs == nil, state.endsAt.isFinite else { return nil }
    return Date(timeIntervalSince1970: state.endsAt / 1000)
  }

  static func completionTime(_ state: IOSFocusState, now: Date) -> Date {
    min(deadline(state) ?? now, now)
  }
}

public struct LocalReminderPolicy: Equatable {
  static let hideKey = "yishankanban.ios.notifications.hideTitle"
  static let groupKey = "yishankanban.ios.notifications.group"
  static let quietKey = "yishankanban.ios.notifications.quiet"
  static let startKey = "yishankanban.ios.notifications.start"
  static let endKey = "yishankanban.ios.notifications.end"
  let hideTitle: Bool
  let group: Bool
  let quiet: Bool
  let start: Int
  let end: Int

  public init(defaults: UserDefaults = .standard) {
    hideTitle = defaults.bool(forKey: Self.hideKey)
    group = defaults.bool(forKey: Self.groupKey)
    quiet = defaults.bool(forKey: Self.quietKey)
    start = defaults.object(forKey: Self.startKey) as? Int ?? 1320
    end = defaults.object(forKey: Self.endKey) as? Int ?? 480
  }

  func delivery(_ original: Date, calendar: Calendar = .current) -> Date {
    guard quiet, start != end, (0..<1440).contains(start), (0..<1440).contains(end) else { return original }
    let minute = calendar.component(.hour, from: original) * 60 + calendar.component(.minute, from: original)
    let inside = start < end ? (start..<end).contains(minute) : (minute >= start || minute < end)
    guard inside else { return original }
    let target = DateComponents(hour: end / 60, minute: end % 60, second: 0)
    let first = calendar.nextDate(after: original, matching: target, matchingPolicy: .nextTimePreservingSmallerComponents)
    // The first pass of a repeated wall time may already have elapsed.
    if minute < end, let first, !calendar.isDate(first, inSameDayAs: original),
       let second = calendar.nextDate(after: original, matching: target, matchingPolicy: .nextTimePreservingSmallerComponents,
                                      repeatedTimePolicy: .last), second < first {
      return second
    }
    return first ?? original
  }

  func awaitingQuietEnd(_ original: Date, now: Date, calendar: Calendar = .current) -> Bool {
    original <= now && delivery(original, calendar: calendar) > now
  }

  func title(_ title: String) -> String { hideTitle ? "任务提醒" : title }

  func thread(for original: Date, workspace: String) -> String {
    let fire = delivery(original)
    return group || fire != original ? "reminders.\(workspace).\(Int(fire.timeIntervalSince1970))" : ""
  }

#if os(iOS)
  public func request(id: String, content: UNMutableNotificationContent, date: Date) -> UNNotificationRequest {
    let originalTitle = content.userInfo["title"] as? String ?? content.title
    content.title = title(originalTitle)
    content.threadIdentifier = thread(for: date, workspace: content.userInfo["workspaceId"] as? String ?? "")
    let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, delivery(date).timeIntervalSinceNow), repeats: false)
    return UNNotificationRequest(identifier: id, content: content, trigger: trigger)
  }
#endif
}

enum FocusDuration {
  static let choices = Array(stride(from: 10, through: 120, by: 5))
  static let presets = [20, 40, 60, 120]
  static func minutes(_ value: Double?) -> Int {
    guard let value, value.isFinite, value != 0 else { return 60 }
    return Int(min(120, max(10, value)))
  }
}

enum WorkspaceTime {
  // The timeline reads both endpoints for thousands of previews. Reuse the
  // parsers on this thread only; never share mutable formatter state or inputs.
  private final class Parsers {
    let absolute = ISO8601DateFormatter()
    let fractional = ISO8601DateFormatter()
    var floating: [String: DateFormatter] = [:]

    init() {
      fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    }

    static var current: Parsers {
      let dictionary = Thread.current.threadDictionary
      let key = "com.seanran.yishankanban.workspaceTime.parsers"
      if let existing = dictionary[key] as? Parsers { return existing }
      let parsers = Parsers()
      dictionary[key] = parsers
      return parsers
    }

    func local(_ format: String, zone: TimeZone) -> DateFormatter {
      if let cached = floating[format], cached.timeZone == zone { return cached }
      let formatter = DateFormatter()
      formatter.locale = Locale(identifier: "en_US_POSIX")
      formatter.calendar = Calendar(identifier: .gregorian)
      formatter.timeZone = zone
      formatter.isLenient = false
      formatter.dateFormat = format
      floating[format] = formatter
      return formatter
    }
  }

  static func dayKey(_ date: Date, zone: TimeZone = .current) -> String {
    Parsers.current.local("yyyy-MM-dd", zone: zone).string(from: date)
  }

  static func parse(_ value: String, zone: TimeZone = .current) -> Date? {
    let parsers = Parsers.current
    if value.hasSuffix("Z") || value.dropFirst(10).contains(where: { $0 == "+" || $0 == "-" }) {
      return (value.contains(".") ? parsers.fractional : parsers.absolute).date(from: value)
    }
    let format = value.count == 16 ? "yyyy-MM-dd'T'HH:mm" :
      (value.contains(".") ? "yyyy-MM-dd'T'HH:mm:ss.SSS" : "yyyy-MM-dd'T'HH:mm:ss")
    guard let parsed = parsers.local(format, zone: zone).date(from: value) else { return nil }
    // A floating slot denotes the first pass. The later pass has a UTC trigger.
    let offset = zone.secondsFromGMT(for: parsed)
    let previous = zone.secondsFromGMT(for: parsed.addingTimeInterval(-86400))
    if previous > offset {
      let earlier = parsed.addingTimeInterval(TimeInterval(offset - previous))
      if zone.secondsFromGMT(for: earlier) == previous { return earlier }
    }
    return parsed
  }

  static func encode(_ date: Date, original: String?, zone: TimeZone = .current) -> String {
    if let original {
      if let parsed = parse(original, zone: zone), abs(parsed.timeIntervalSince(date)) < 0.0001 { return original }
      if !original.hasSuffix("Z") && !original.dropFirst(10).contains(where: { $0 == "+" || $0 == "-" }) {
        let value = Parsers.current.local("yyyy-MM-dd'T'HH:mm:ss", zone: zone).string(from: date)
        if let parsed = parse(value, zone: zone), abs(parsed.timeIntervalSince(date)) < 1 { return value }
      }
    }
    return Parsers.current.absolute.string(from: date)
  }
}

extension BoardCard {
  var planningStart: String? { availableAt ?? (repeatInstance ? triggerAt : nil) }
}

enum IOSCardNavigationDestination: Equatable {
  case card
  case note(projectId: String, noteId: String)

  static func resolve(card: BoardCard, projectId: String?) -> Self {
    guard card.cardType == .note, let projectId, !projectId.isEmpty else { return .card }
    return .note(projectId: projectId, noteId: card.id)
  }
}

enum IOSCardReferencePolicy {
  static func showsReadOnlySection(referenceCount: Int, backlinkCount: Int) -> Bool {
    referenceCount > 0 || backlinkCount > 0
  }
}

struct IOSTaskPanelDraft: Equatable {
  let title: String
  let content: String
  let flagged: Bool
  let tags: Set<String>

  var normalizedTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }

  func differs(from card: BoardCard) -> Bool {
    normalizedTitle != card.title.trimmingCharacters(in: .whitespacesAndNewlines)
      || content != card.content || flagged != card.flagged || tags != Set(card.tagIds)
  }
}

enum IOSCardSwipe {
  static func horizontal(x: CGFloat, y: CGFloat) -> Bool {
    x > 0 && x > abs(y) * 1.35
  }

  static func shouldClose(x: CGFloat, y: CGFloat, projected: CGFloat, width: CGFloat) -> Bool {
    guard width > 0, horizontal(x: x, y: y) else { return false }
    return x >= width * 0.30 || (x >= 36 && projected >= width * 0.55)
  }
}

@MainActor final class IOSInlineSelection: ObservableObject {
  @Published private(set) var expanded: String?
  func toggle(_ id: String) { expanded = expanded == id ? nil : id }
  func clear() { if expanded != nil { expanded = nil } }
}

enum IOSCardActionPolicy {
  static func usesTaskPanel(_ card: BoardCard) -> Bool {
    card.cardType == .task && !card.isDirectory && !card.repeatEnabled
      && card.status != .deleted && (card.lifecycleStatus ?? .normal) == .normal
  }

  static func showsInlineActions(_ card: BoardCard) -> Bool {
    usesTaskPanel(card) || (card.cardType == .recurrenceRule && card.status != .deleted
      && (card.lifecycleStatus ?? .normal) == .normal)
  }

  static func ruleID(_ card: BoardCard) -> String? {
    guard card.repeatInstance || card.generatedByRuleId != nil,
          let id = card.generatedByRuleId ?? card.parentId, id != card.id else { return nil }
    return id
  }

  // A filtered or partly loaded page must never be presented as total progress.
  static func completedChildren(_ rows: [BoardCard], total: Int64?) -> Int? {
    guard let total, total > 0, rows.count == total else { return nil }
    return rows.filter { $0.status == .done }.count
  }

  static func canAddChild(_ card: BoardCard) -> Bool {
    (card.lifecycleStatus ?? .normal) == .normal && card.status != .deleted &&
      card.status != .done && card.executionStatus != .done &&
      (card.cardType == .task || card.cardType == .directory) && !card.repeatInstance
      && card.generatedByRuleId == nil && !card.repeatEnabled
  }

  static func canAssign(_ card: BoardCard) -> Bool {
    card.parentId == nil && movable(card) && (card.lifecycleStatus ?? .normal) == .normal && card.status != .deleted &&
      (card.boardId == "__yishankanban_inbox__" || card.boardId.hasPrefix("__yishankanban_project_inbox__:"))
  }

  static func movable(_ card: BoardCard) -> Bool {
    (card.cardType == .task || card.cardType == .directory)
      && !card.repeatEnabled && !card.repeatInstance && card.generatedByRuleId == nil
  }

  static func insertionSort(around target: BoardCard, siblings: [BoardCard],
                            after: Bool, hasMore: Bool) -> Double? {
    guard let index = siblings.firstIndex(where: { $0.id == target.id }) else { return nil }
    let adjacent = index + (after ? 1 : -1)
    let value = target.sort
    guard siblings.indices.contains(adjacent) else {
      if after && hasMore { return nil }
      let result = value + (after ? 1 : -1)
      return result.isFinite && result != value ? result : nil
    }
    let neighbor = siblings[adjacent]
    guard neighbor.parentId == target.parentId, neighbor.boardId == target.boardId else { return nil }
    let lower = after ? value : neighbor.sort
    let upper = after ? neighbor.sort : value
    let result = lower / 2 + upper / 2
    return lower < result && result < upper ? result : nil
  }

  static func canToggleImportance(_ card: BoardCard) -> Bool {
    card.cardType != .directory && !card.isDirectory && card.cardType != .recurrenceRule
  }

  static func canStartFocus(_ card: BoardCard) -> Bool {
    card.cardType == .task && !card.isDirectory && card.lifecycleStatus == .normal
      && (card.status == .staged || card.status == .inProgress)
  }
}

struct PlanningTimeRange {
  let start: Date?
  let end: Date?
  let crossDay: Bool
  let allDay: Bool

  init(start value: String?, end due: String?, calendar: Calendar = .current) {
    start = value.flatMap { WorkspaceTime.parse($0, zone: calendar.timeZone) }
    end = due.flatMap { WorkspaceTime.parse($0, zone: calendar.timeZone) }
    if let start, let end {
      crossDay = !calendar.isDate(start, inSameDayAs: end)
    } else { crossDay = false }
    allDay = Self.isAllDay(start: value, end: due)
  }

  // Calendar renders cross-day ranges as a single deadline. Schedule keeps both dates.
  var calendarStart: Date? { crossDay ? nil : start }

  static func isAllDay(start: String?, end: String?) -> Bool {
    guard let start, let end, start.count >= 16 else { return false }
    return ["T00:00", "T00:00:00", "T00:00:00.000"].contains(String(start.dropFirst(10)))
      && end == String(start.prefix(10)) + "T23:59:59.999"
  }

  static func fullDay(_ day: Date, zone: TimeZone = .current) -> (start: String, end: String) {
    let date = IOSRepeatPolicy.day(day, zone: zone)
    return (date + "T00:00", date + "T23:59:59.999")
  }
}

struct CalendarMove: Equatable {
  let start: String?
  let due: String?

  enum Destination {
    case day(Date), allDay(Date), time(Date), deadline(Date)
  }

  static func eligible(_ card: BoardCard) -> Bool {
    card.cardType == .task && card.lifecycleStatus == .normal && !card.repeatEnabled &&
      !card.repeatInstance && card.generatedByRuleId == nil && !card.isDirectory
  }

  static func target(day: Date, y: CGFloat, resize: Bool, calendar: Calendar = .current) -> Date? {
    guard y.isFinite, y >= 0, y < CalendarPlanning.hourHeight * 24 else { return nil }
    let minutes = y * 60 / CalendarPlanning.hourHeight
    let tick = resize ? Int((minutes / 15).rounded()) * 15 : Int(minutes / 30) * 30
    return calendar.wallTime(on: day, hour: tick / 60, minute: tick % 60)
  }

  static func plan(_ card: BoardCard, to destination: Destination, calendar: Calendar = .current) -> Self? {
    guard eligible(card) else { return nil }
    let zone = calendar.timeZone
    func stamp(_ date: Date) -> String {
      let formatter = DateFormatter()
      formatter.locale = Locale(identifier: "en_US_POSIX")
      formatter.calendar = Calendar(identifier: .gregorian)
      formatter.timeZone = zone
      formatter.dateFormat = "yyyy-MM-dd'T'HH:mm"
      let local = formatter.string(from: date)
      if WorkspaceTime.parse(local, zone: zone) == date { return local }
      let iso = ISO8601DateFormatter()
      iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
      return iso.string(from: date)
    }
    func full(_ day: Date) -> Self {
      let times = PlanningTimeRange.fullDay(day, zone: zone)
      return Self(start: times.start, due: times.end)
    }
    let range = PlanningTimeRange(start: card.availableAt, end: card.dueAt, calendar: calendar)
    guard (card.availableAt == nil || range.start != nil), (card.dueAt == nil || range.end != nil) else { return nil }
    let target: Date
    switch destination {
    case .allDay(let day): return full(day)
    case .deadline(let date):
      guard let start = range.start, date > start, calendar.isDate(start, inSameDayAs: date), !range.allDay else { return nil }
      return Self(start: card.availableAt, due: stamp(date))
    case .day(let day):
      if range.allDay { return full(day) }
      guard let anchor = range.crossDay ? range.end : (range.start ?? range.end) else { return nil }
      let parts = calendar.dateComponents([.hour, .minute, .second], from: anchor)
      guard let date = calendar.wallTime(on: day, hour: parts.hour ?? 0, minute: parts.minute ?? 0,
        second: parts.second ?? 0) else { return nil }
      target = date
    case .time(let date): target = date
    }
    if range.start == nil && range.end != nil { return Self(start: nil, due: stamp(target)) }
    if range.start != nil && range.end == nil { return Self(start: stamp(target), due: nil) }
    var duration: TimeInterval = 1800
    if !range.allDay, let start = range.start, let end = range.end { duration = end.timeIntervalSince(start) }
    guard duration >= 0 else { return nil }
    let start = range.crossDay ? target.addingTimeInterval(-duration) : target
    return Self(start: stamp(start), due: stamp(start.addingTimeInterval(duration)))
  }
}

extension Calendar {
  // A strict next-date search can miss the first legal slot after a partial-hour gap.
  // Build the requested civil time directly and reject normalized nonexistent times.
  func wallTime(on day: Date, hour: Int, minute: Int, second: Int = 0) -> Date? {
    var parts = dateComponents([.era, .year, .month, .day], from: day)
    parts.hour = hour
    parts.minute = minute
    parts.second = second
    guard let result = date(from: parts), isDate(day, inSameDayAs: result) else { return nil }
    let actual = dateComponents([.hour, .minute, .second], from: result)
    guard actual.hour == hour, actual.minute == minute, actual.second == second else { return nil }
    return result
  }

  // Midnight can be skipped. Do not carry the first valid hour into later days.
  func civilBoundary(_ component: Component = .day, adding value: Int, to date: Date) -> Date? {
    self.date(byAdding: component, value: value, to: date).map { startOfDay(for: $0) }
  }

  func civilWeek(containing day: Date) -> DateInterval? {
    let index = (component(.weekday, from: day) - firstWeekday + 7) % 7
    guard let first = civilBoundary(adding: -index, to: startOfDay(for: day)),
          let end = civilBoundary(adding: 7, to: first), end > first else { return nil }
    return DateInterval(start: first, end: end)
  }
}

struct CalendarTimelinePosition: Hashable {
  let day: Date
  let hour: Int

  static func initial(days: [Date], now: Date, calendar: Calendar = .current) -> Self? {
    guard let first = days.first else { return nil }
    if let today = days.first(where: { calendar.isDate($0, inSameDayAs: now) }) {
      return Self(day: today, hour: max(0, calendar.component(.hour, from: now) - 1))
    }
    return Self(day: first, hour: 7)
  }

  static func marker(_ date: Date, calendar: Calendar = .current) -> (label: String, y: CGFloat) {
    let hour = calendar.component(.hour, from: date)
    let minute = calendar.component(.minute, from: date)
    return (String(format: "%02d:%02d", hour, minute),
      CGFloat(hour * 60 + minute) * CalendarPlanning.hourHeight / 60)
  }
}

enum CalendarPlanning {
  static let hourHeight: CGFloat = 56

  static func destination(projectIds: [String], selected: String? = nil) -> String? {
    let scope = Set(projectIds)
    if scope.isEmpty { return selected == nil ? "__yishankanban_inbox__" : nil }
    guard let id = selected ?? (scope.count == 1 ? scope.first : nil),
          scope.contains(id), !id.isEmpty else { return nil }
    return "__yishankanban_project_inbox__:" + id
  }

  static func slot(day: Date, index: Int, calendar: Calendar = .current) -> Date? {
    guard (0..<48).contains(index) else { return nil }
    return calendar.wallTime(on: day, hour: index / 2, minute: index % 2 * 30)
  }

  static func boundary(_ date: Date, zone: TimeZone = .current) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.timeZone = zone
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
  }

  static func monthGrid(_ anchor: Date, monday: Bool = false, calendar: Calendar = .current) -> DateInterval? {
    guard let month = calendar.dateInterval(of: .month, for: anchor),
          let start = calendar.civilBoundary(adding: -((calendar.component(.weekday, from: month.start) + (monday ? 5 : 6)) % 7),
            to: month.start),
          let end = calendar.civilBoundary(adding: 42, to: start) else { return nil }
    return DateInterval(start: start, end: end)
  }

  static func displayDate(_ card: BoardCard, calendar: Calendar = .current) -> Date? {
    let start = card.planningStart.flatMap { WorkspaceTime.parse($0) }
    let due = card.dueAt.flatMap { WorkspaceTime.parse($0) }
    if let start, let due, !calendar.isDate(start, inSameDayAs: due) { return due }
    return start ?? due
  }

  static func events(_ cards: [BoardCard], width: CGFloat) -> [CalendarTimelineEvent] {
    let calendar = Calendar.current
    var events = cards.compactMap { card -> CalendarTimelineEvent? in
      guard !PlanningTimeRange.isAllDay(start: card.planningStart, end: card.dueAt) else { return nil }
      let start = card.planningStart.flatMap { WorkspaceTime.parse($0) }
      let due = card.dueAt.flatMap { WorkspaceTime.parse($0) }
      let crossesDay: Bool
      if let start, let due { crossesDay = !calendar.isDate(start, inSameDayAs: due) }
      else { crossesDay = false }
      guard let anchor = crossesDay ? due : (start ?? due) else { return nil }
      let components = calendar.dateComponents([.hour, .minute, .second], from: anchor)
      let minute = CGFloat((components.hour ?? 0) * 60 + (components.minute ?? 0))
        + CGFloat(components.second ?? 0) / 60
      let y = minute / 60 * hourHeight
      var height: CGFloat = 42
      if let start, let due, calendar.isDate(start, inSameDayAs: due) {
        height = max(42, CGFloat(due.timeIntervalSince(start) / 3600) * hourHeight)
      }
      return CalendarTimelineEvent(card: card, y: y, height: height, lane: 0, laneCount: 1,
        cluster: 0)
    }.sorted {
      if $0.y != $1.y { return $0.y < $1.y }
      if $0.height != $1.height { return $0.height > $1.height }
      return $0.card.id < $1.card.id
    }

    var laneEnds: [CGFloat] = []
    var cluster = -1
    var clusterEnd: CGFloat = -1
    var clusterMembers: [Int] = []
    func finishCluster() {
      guard !clusterMembers.isEmpty else { return }
      let count = max(1, clusterMembers.map { events[$0].lane }.max().map { $0 + 1 } ?? 1)
      let capacity = max(1, Int((width - 8) / 100))
      let lanes = count <= capacity ? count : max(1, Int((width - 8 - 40) / 100))
      let hidden = clusterMembers.filter { events[$0].lane >= lanes }.count
      for member in clusterMembers {
        events[member].laneCount = lanes
        events[member].reservedWidth = hidden == 0 ? 0 : 40
      }
      if let first = clusterMembers.first { events[first].overflow = hidden }
      clusterMembers.removeAll(keepingCapacity: true)
    }
    for index in events.indices {
      if events[index].y >= clusterEnd {
        finishCluster()
        cluster += 1
        clusterEnd = -1
        laneEnds.removeAll(keepingCapacity: true)
      }
      let lane = laneEnds.firstIndex(where: { $0 <= events[index].y }) ?? laneEnds.count
      if lane == laneEnds.count { laneEnds.append(events[index].y + events[index].height) }
      else { laneEnds[lane] = events[index].y + events[index].height }
      events[index].lane = lane
      events[index].cluster = cluster
      clusterEnd = max(clusterEnd, events[index].y + events[index].height)
      clusterMembers.append(index)
    }
    finishCluster()
    return events.filter { $0.lane < $0.laneCount }
  }
}

struct CalendarTimelineEvent {
  let card: BoardCard
  let y: CGFloat
  let height: CGFloat
  var lane: Int
  var laneCount: Int
  var cluster: Int
  var overflow = 0
  var reservedWidth: CGFloat = 0
}

enum NoteDropZone: Equatable {
  case before, inside, after

  static func shouldLift(onIcon: Bool, elapsed: TimeInterval, velocity: CGPoint) -> Bool {
    (onIcon || elapsed >= 0.15) && abs(velocity.y) >= abs(velocity.x)
  }

  static func edgeSpeed(y: CGFloat, top: CGFloat, bottom: CGFloat) -> CGFloat {
    guard y >= top, y <= bottom, bottom > top else { return 0 }
    let band = min(56, (bottom - top) / 3)
    return 520 * (max(0, y - bottom + band) - max(0, top + band - y)) / band
  }

  init(y: CGFloat, height: CGFloat) {
    let edge = min(16, height * 0.30)
    self = y < edge ? .before : y > height - edge ? .after : .inside
  }
}

enum NoteOutlineMove {
  struct Destination {
    let parentId: String?
    let sort: Double?
    let sameParent: Bool
  }

  static func destination(_ source: BoardCard, board: String, target: BoardCard?,
                          zone: NoteDropZone, entries: [BoardCard]) -> Destination? {
    guard target?.id != source.id, target == nil || target?.boardId == board else { return nil }
    if zone == .inside || target == nil {
      guard allowed(source, into: target, board: board, entries: entries) else { return nil }
      return Destination(parentId: target?.id, sort: nil, sameParent: false)
    }
    guard let target else { return nil }
    let same = source.boardId == board && source.parentId == target.parentId
    if !same {
      let parent = target.parentId.flatMap { id in entries.first { $0.id == id } }
      guard parent?.id == target.parentId, allowed(source, into: parent, board: board, entries: entries) else { return nil }
    }
    let rows = entries.filter { $0.boardId == board && $0.parentId == target.parentId }
      .sorted { $0.sort == $1.sort ? $0.id < $1.id : $0.sort < $1.sort }
    guard let index = rows.firstIndex(where: { $0.id == target.id }) else { return nil }
    let gap = index + (zone == .after ? 1 : 0)
    if same {
      guard let from = rows.firstIndex(where: { $0.id == source.id }), gap != from, gap != from + 1 else { return nil }
    }
    guard let rank = NoteSiblingOrder.insertionRank(rows.map(\.sort), gap: gap) else { return nil }
    return Destination(parentId: target.parentId, sort: rank, sameParent: same)
  }

  static func allowed(_ source: BoardCard, into parent: BoardCard?, board: String,
                      entries: [BoardCard]) -> Bool {
    guard source.cardType == .note || source.cardType == .directory || source.isDirectory,
          !board.isEmpty, source.boardId != board || source.parentId != parent?.id else { return false }
    guard let parent else { return true }
    guard parent.boardId == board, parent.cardType == .directory || parent.isDirectory
      || (source.cardType == .note && parent.cardType == .note) else { return false }
    let parents = Dictionary(entries.map { ($0.id, $0.parentId) }, uniquingKeysWith: { first, _ in first })
    var seen = Set([source.id])
    var next: String? = parent.id
    while let id = next {
      guard seen.insert(id).inserted else { return false }
      next = parents[id] ?? nil
    }
    return true
  }
}

enum NoteSiblingOrder {
  // SwiftUI supplies the insertion gap before removing the source row.
  static func rank(_ values: [Double], moving index: Int, to gap: Int) -> Double? {
    guard values.indices.contains(index), (0...values.count).contains(gap),
          gap != index, gap != index + 1 else { return nil }
    return insertionRank(values, gap: gap)
  }

  static func insertionRank(_ values: [Double], gap: Int) -> Double? {
    guard !values.isEmpty, (0...values.count).contains(gap) else { return nil }
    if gap == 0 { return values[0] - 1 }
    if gap == values.count { return values[gap - 1] + 1 }
    let lower = values[gap - 1], upper = values[gap]
    let value = lower + (upper - lower) / 2
    return lower < value && value < upper ? value : nil
  }
}

@MainActor
final class GlobalCardListLoader: ObservableObject {
  @Published private(set) var page: GlobalCardPage?
  @Published private(set) var refreshing = false
  @Published private(set) var failed = false
  enum Scope: Equatable {
    case status(String, String, Bool)
    case combination(String, String, [[String]], [[String]], [String])
    case tag(String, [String], [String], [String], UInt64)
  }
  private var scope: Scope?
  private var pageDepth = 0
  private var workspace: UInt64?
  private var reading = false
  private var ticket = UUID()

  func clear() {
    ticket = UUID()
    page = nil
    refreshing = false
    reading = false
    scope = nil
    pageDepth = 0
    workspace = nil
    failed = false
  }

  func read(model: YishanKanbanWorkspaceModel, refresh: Bool, scope nextScope: Scope,
            fetch: @MainActor (GlobalCardPageCursor?) async -> GlobalCardPage?) async {
    guard !Task.isCancelled else { return }
    // A write changes the revision, not the query. Keep its rows mounted
    // until the replacement arrives, but never display a different scope.
    if workspace != model.workspaceCacheGeneration || scope != nextScope {
      guard refresh else { return }
      clear()
      workspace = model.workspaceCacheGeneration
      scope = nextScope
    }
    guard refresh || (!reading && !failed && page?.nextCursor != nil) else { return }
    let request = UUID()
    ticket = request
    let generation = model.workspaceCacheGeneration
    reading = true
    refreshing = refresh && page == nil
    failed = false
    defer {
      if request == ticket { refreshing = false; reading = false }
    }
    // Rebuild only the pages the user already reached. Publishing the first
    // page alone would discard the scroll anchor after a completion on page 2.
    var replacement = refresh ? nil : page
    var depth = refresh ? 0 : pageDepth
    let targetDepth = refresh ? max(1, pageDepth) : pageDepth + 1
    var visited = Set<ListPagePosition>()
    repeat {
      let cursor = replacement?.nextCursor
      if let cursor, !visited.insert(ListPagePosition(cursor)).inserted { failed = true; return }
      let next = await fetch(cursor)
      guard request == ticket, !Task.isCancelled, generation == model.workspaceCacheGeneration else { return }
      guard let next else {
        if refresh { failed = true }
        return
      }
      replacement = mergeGlobalCardPages(replacement, next)
      depth += 1
    } while depth < targetDepth && replacement?.nextCursor != nil
    pageDepth = depth
    page = replacement
  }
}

func mergeGlobalCardPages(_ current: GlobalCardPage?, _ next: GlobalCardPage) -> GlobalCardPage {
  guard let current else { return next }
  var cardIds = Set(current.cards.map(\.id))
  let cards = current.cards + next.cards.filter { cardIds.insert($0.id).inserted }
  var boardIds = Set(current.boards.map(\.id))
  let boards = current.boards + next.boards.filter { boardIds.insert($0.id).inserted }
  return GlobalCardPage(cards: cards, boards: boards, total: current.total,
    nextCursor: next.nextCursor, statusCounts: next.statusCounts ?? current.statusCounts,
    tagSetCounts: next.tagSetCounts ?? current.tagSetCounts,
    calendarTriggerRuns: next.calendarTriggerRuns ?? current.calendarTriggerRuns,
    calendarSlotCounts: next.calendarSlotCounts ?? current.calendarSlotCounts,
    calendarDayCounts: next.calendarDayCounts ?? current.calendarDayCounts)
}

extension DataManagementRecord {
  var managementIdentity: String { type + ":" + id }

  func visible(excluding locked: Set<String>) -> Bool {
    guard let project = type == "project" ? id : projectId else { return true }
    return !locked.contains(project)
  }
}

extension DataManagementPage {
  func appending(_ other: DataManagementPage) -> DataManagementPage {
    var seen = Set(records.map(\.managementIdentity))
    let rows = records + other.records.filter { seen.insert($0.managementIdentity).inserted }
    return DataManagementPage(records: rows, total: other.total, located: located)
  }
}

enum ListPagePosition: Hashable {
  case sorted(Double, String)
  case timed(String, String)
  case search([ListPagePosition?])
  case count(Int)

  init(_ cursor: CardPageCursor) { self = .sorted(cursor.sort, cursor.id) }
  init(_ cursor: GlobalCardPageCursor) { self = .timed(cursor.time, cursor.id) }
  init(_ cursor: SearchPageCursor) {
    self = .search([cursor.project, cursor.board, cursor.card].map { $0.map(ListPagePosition.init) })
  }
}

/// A cursor is the pair (time, id). Equal timestamps are common in a calendar.
struct PlanningPages {
  private struct Position: Hashable {
    let time: String
    let id: String
  }
  private var visited = Set<Position>()
  private var identifiers = Set<String>()
  private(set) var cards = [BoardCard]()
  private(set) var cursor: GlobalCardPageCursor?
  private(set) var total: Int64?
  private(set) var failed = false
  private(set) var revision = UUID()

  /// A failed refresh keeps the displayed rows but invalidates their old continuation.
  mutating func fail(refresh: Bool) {
    if refresh { cursor = nil }
    failed = true
  }

  mutating func receive(_ rows: [BoardCard], total: Int64, next: GlobalCardPageCursor?, refresh: Bool) {
    if refresh { self = PlanningPages() }
    for row in rows where identifiers.insert(row.id).inserted { cards.append(row) }
    // Continuation queries omit the count and return zero to avoid another scan.
    if refresh || self.total == nil { self.total = total }
    failed = false
    revision = UUID()
    cursor = next
    if let next, !visited.insert(Position(time: next.time, id: next.id)).inserted {
      // An invalid continuation must not start an endless stream of reads.
      fail(refresh: true)
    }
  }
}

// Mac storage/reader.ts uses separate defaults for global pages and project kanbans.
public enum IOSPageStatusDefaults {
  public static let active = ["waiting", "in_progress"]
  public static let schedule = ["waiting", "staged", "in_progress", "done"]
  public static let calendar = schedule + ["abandoned"]
  static let activeSelection = active.joined(separator: ",")
}

enum PlanningListMode: String, CaseIterable {
  case today, week, month, schedule, overdue

  static func restored(key: String, defaults: UserDefaults = .standard) -> Self {
    defaults.string(forKey: key).flatMap(Self.init(rawValue:)) ?? .today
  }

  var title: String {
    switch self {
    case .today: return String(localized: "今天")
    case .week: return String(localized: "本周")
    case .month: return String(localized: "本月")
    case .schedule: return String(localized: "日程")
    case .overdue: return String(localized: "过期")
    }
  }

  var symbol: String {
    switch self {
    case .today: return "Nav-now"
    case .week: return "Nav-ClockIcon"
    case .month: return "Nav-overdue"
    case .schedule: return "Nav-UnorderedListOutlined"
    case .overdue: return "Nav-OverdueIcon"
    }
  }

  var filterPage: String {
    switch self {
    case .today, .week, .month: return "calendar"
    case .schedule: return "schedule"
    case .overdue: return "overdue"
    }
  }

  var statusIDs: [String] {
    switch self {
    case .overdue: return IOSPageStatusDefaults.active
    case .schedule: return IOSPageStatusDefaults.schedule
    case .today, .week, .month: return IOSPageStatusDefaults.calendar
    }
  }

  func selectedStatusIDs(_ saved: String) -> [String] {
    // Mac's overdue list and counter always share the same two statuses.
    guard self != .overdue else { return statusIDs }
    let selected = Set(saved.split(separator: ",").map(String.init))
    return IOSPageStatusDefaults.calendar.filter(selected.contains)
  }

  func filterKey(workspace: String) -> String {
    "yishankanban.ios.plan." + workspace + "." + filterPage
  }

  func orderedGroups(_ cards: [BoardCard], calendar: Calendar = .current) -> [(day: Date, cards: [BoardCard])] {
    func stamp(_ card: BoardCard) -> Date {
      let value = self == .overdue ? card.dueAt : ((card.repeatInstance ? card.triggerAt : nil) ?? card.planningStart ?? card.dueAt)
      return value.flatMap { WorkspaceTime.parse($0, zone: calendar.timeZone) } ?? .distantFuture
    }
    let dated = cards.map { (card: $0, time: stamp($0)) }
    let groups = Dictionary(grouping: dated) { calendar.startOfDay(for: $0.time) }
    return groups.keys.sorted { self == .overdue ? $0 > $1 : $0 < $1 }.map { day in
      let entries = (groups[day] ?? []).sorted { $0.time < $1.time }
      return (day, entries.map { $0.card })
    }
  }

  func displayDays(anchor: Date, monday: Bool, weekdays: Bool, calendar: Calendar = .current) -> [Date] {
    guard let interval = range(anchor: anchor, monday: monday, calendar: calendar) else { return [] }
    let count = self == .month ? 42 : self == .week ? 7 : 1
    return (0..<count).compactMap { offset in
      guard let day = calendar.civilBoundary(adding: offset, to: interval.start) else { return nil }
      if weekdays && self != .today && !(2...6).contains(calendar.component(.weekday, from: day)) { return nil }
      return day
    }
  }

  func range(anchor: Date = Date(), monday: Bool = false, calendar source: Calendar = .current) -> DateInterval? {
    var calendar = source
    calendar.firstWeekday = monday ? 2 : 1
    switch self {
    case .today:
      let start = calendar.startOfDay(for: anchor)
      return calendar.dateInterval(of: .day, for: start)
    case .week:
      return calendar.civilWeek(containing: anchor)
    case .month:
      return CalendarPlanning.monthGrid(anchor, monday: monday, calendar: calendar)
    case .schedule, .overdue:
      return nil
    }
  }
}

enum HabitListMode: Int, Codable, CaseIterable {
  case today, week, month

  func adjacent(_ step: Int) -> Self? { Self(rawValue: rawValue + step) }
}

struct HabitDisplayPreferences: Codable, Equatable {
  var weekly: Bool?
  private var selectedMode: HabitListMode?
  var mode: HabitListMode {
    get { selectedMode ?? (weekly == true ? .week : .today) }
    set { selectedMode = newValue; weekly = nil }
  }

  enum Status: String, Codable, CaseIterable {
    case open, active, upcoming, ended, all

    func matches(start: String, end: String?, today: String) -> Bool {
      let state: Status = start > today ? .upcoming : (end.map { $0 < today } == true ? .ended : .active)
      return self == .all || self == state || (self == .open && state != .ended)
    }
  }

  var status: Status = .open
  var order: [String] = []
  var projects: Set<String> = []
  var focusedProjects: Set<String> = []

  func selected(focus: Set<String>) -> Set<String> {
    focus.isEmpty ? projects : focusedProjects.intersection(focus)
  }

  func visible(_ habits: [HabitWithStats], today: String, focus: Set<String>,
               locked: Set<String>, allSelected: Bool) -> [HabitWithStats] {
    let explicit = selected(focus: focus)
    let scope = explicit.isEmpty || (focus.isEmpty && allSelected) ? focus : explicit
    let ranks = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: min)
    return habits.filter {
      let project = $0.projectId ?? ""
      return !locked.contains(project) && (scope.isEmpty || scope.contains(project))
        && status.matches(start: $0.startDate, end: $0.endDate, today: today)
    }.sorted { (ranks[$0.id] ?? Int.max) < (ranks[$1.id] ?? Int.max) }
  }

  mutating func reorder(_ ids: [String], among all: [String]) {
    let visible = Set(ids)
    guard ids.count == visible.count, visible.isSubset(of: Set(all)) else { return }
    var seen = Set<String>()
    var moved = ids.makeIterator()
    order = (order + all).filter { seen.insert($0).inserted }.map { id in
      visible.contains(id) ? (moved.next() ?? id) : id
    }
  }
}

struct HabitNumberSelection: Equatable {
  let habitId: String
  let day: HabitDay

  static func toggle(_ current: Self?, habitId: String, day: HabitDay) -> Self? {
    let next = Self(habitId: habitId, day: day)
    return current == next ? nil : next
  }
}

enum HabitEntryInput {
  static func decrement(_ value: Double) -> Double { max(0, value - 1) }

  static func text(_ value: Double) -> String {
    let raw = String(value)
    let number = raw.hasSuffix(".0") ? String(raw.dropLast(2)) : raw
    return number.replacingOccurrences(of: ".", with: Locale.current.decimalSeparator ?? ".")
  }

  static func parse(_ text: String, locale: Locale = .current) -> Double? {
    let raw = text.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: locale.decimalSeparator ?? ".", with: ".")
    guard let value = Double(raw), value.isFinite, value >= 0 else { return nil }
    return value
  }
}

struct HabitDay: Identifiable, Equatable {
  let date: Date
  let id: String
  let weekday, monthDay: Int64

  init(_ date: Date, zone: TimeZone = .current) {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = zone
    self.date = cal.startOfDay(for: date)
    let parts = cal.dateComponents([.year, .month, .day, .weekday], from: date)
    weekday = Int64(parts.weekday! - 1)
    monthDay = Int64(parts.day!)
    id = String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
  }

  func scheduled(_ habit: HabitWithStats) -> Bool {
    guard id >= habit.startDate, habit.endDate.map({ id <= $0 }) ?? true else { return false }
    return habit.monthDays.isEmpty ? habit.weekdays.contains(weekday) : habit.monthDays.contains(monthDay)
  }

  static func weekStep(release: CGFloat) -> Int? {
    guard abs(release) >= 44 else { return nil }
    return release < 0 ? 1 : -1
  }

  func movingMonth(_ step: Int, zone: TimeZone = .current) -> HabitDay {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    guard let start = calendar.dateInterval(of: .month, for: date)?.start,
          let next = calendar.date(byAdding: .month, value: step, to: start) else { return self }
    return HabitDay(next, zone: zone)
  }

  func movingWeek(_ step: Int, zone: TimeZone = .current) -> HabitDay {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    guard let next = calendar.date(byAdding: .weekOfYear, value: step, to: date) else { return self }
    return HabitDay(next, zone: zone)
  }

  static func period(_ anchor: Date, monthly: Bool, monday: Bool, zone: TimeZone = .current) -> [HabitDay] {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = zone
    cal.firstWeekday = monday ? 2 : 1
    guard let range = monthly ? cal.dateInterval(of: .month, for: anchor) : cal.civilWeek(containing: anchor) else { return [] }
    return (0..<(monthly ? 31 : 7)).compactMap {
      guard let date = cal.date(byAdding: .day, value: $0, to: range.start), date < range.end else { return nil }
      return HabitDay(date, zone: zone)
    }
  }
}

public enum IOSHabitStatisticsRange: String, CaseIterable, Identifiable {
  case all, sevenDays = "7d", thirtyDays = "30d", ninetyDays = "90d", oneYear = "1y"

  public var id: String { rawValue }
  public var title: String {
    switch self {
    case .all: return String(localized: "历史累计")
    case .sevenDays: return String(localized: "近7天")
    case .thirtyDays: return String(localized: "近30天")
    case .ninetyDays: return String(localized: "近90天")
    case .oneYear: return String(localized: "近1年")
    }
  }

  public func summary(for habit: HabitWithStats) -> String {
    let rate = Int((habit.statisticsCompletionRate * 100).rounded())
    let progress = String(format: String(localized: "完成 %lld/%lld天 · %lld%%"),
      Int64(habit.statisticsCompletedDays), Int64(habit.statisticsPlannedDays), Int64(rate))
    guard habit.kind != "boolean" else { return progress }
    let unit = habit.kind == "count" ? (habit.unit.isEmpty ? "次" : habit.unit) : habit.unit
    return String(format: String(localized: "%@ · 总计 %@%@ · 日均 %@%@"), progress,
      Self.number(habit.statisticsTotalValue), unit, Self.number(habit.statisticsAverageValue), unit)
  }

  private static func number(_ value: Double) -> String {
    value.rounded() == value ? String(Int(value)) : String(format: "%.1f", value)
  }
}

private extension Dictionary where Key == String, Value == JSONValue {
  func stringValue(for key: String) -> String? {
    guard case .string(let value) = self[key] else { return nil }
    return value
  }

  func intValue(for key: String) -> Int64 {
    guard case .number(let value) = self[key] else { return 0 }
    return Int64(value)
  }

  func optionalIntValue(for key: String) -> Int64? {
    guard case .number(let value) = self[key] else { return nil }
    return Int64(value)
  }

  func boolValue(for key: String) -> Bool {
    guard case .bool(let value) = self[key] else { return false }
    return value
  }

  func stringArrayValue(for key: String) -> [String] {
    guard case .array(let values) = self[key] else { return [] }
    return values.compactMap { if case .string(let value) = $0 { return value }; return nil }
  }

  func stringDictionaryValue(for key: String) -> [String: String] {
    guard case .object(let values) = self[key] else { return [:] }
    return values.reduce(into: [:]) { result, entry in
      if case .string(let value) = entry.value { result[entry.key] = value }
    }
  }
}

struct TodayReason: Equatable {
  enum Tone { case normal, active, soon, late }
  let text: String
  let tone: Tone

  init(_ text: String, _ tone: Tone = .normal) {
    self.text = text
    self.tone = tone
  }

  static func reasons(for card: BoardCard, candidate: NowCandidate?, currentFocus: String?,
                      now: Date, calendar: Calendar = .current) -> [TodayReason] {
    let signals = Set(candidate?.signals ?? [])
    var reasons: [TodayReason] = []
    if currentFocus == card.id { reasons.append(Self(String(localized: "当前正在推进"), .active)) }
    if let due = card.dueAt.flatMap({ WorkspaceTime.parse($0, zone: calendar.timeZone) }) {
      let remaining = due.timeIntervalSince(now)
      if remaining < 0 {
        let minutes = Int(-remaining / 60)
        let text: String
        switch minutes {
        case 0: text = String(localized: "刚刚逾期")
        case 1..<60: text = String(localized: "已逾期 \(minutes) 分钟")
        case 60..<1440: text = String(localized: "已逾期 \(minutes / 60) 小时")
        default: text = String(localized: "已逾期 \(minutes / 1440) 天")
        }
        reasons.append(Self(text, .late))
      } else if remaining <= 86400 { reasons.append(Self(String(localized: "24 小时内截止"), .soon)) }
      else if remaining <= 259200 { reasons.append(Self(String(localized: "3 天内截止"), .soon)) }
    }
    if let count = candidate?.unblocksTaskCount, count > 0 {
      reasons.append(Self(String(localized: "有 \(count) 个后续任务依赖它")))
    }
    if signals.contains("stale_important") && currentFocus != card.id {
      reasons.append(Self(String(localized: "重要且至少 7 天未推进")))
    } else if card.flagged || signals.contains("flagged") { reasons.append(Self(String(localized: "已标记重要"))) }
    if signals.contains("recent_focus") && currentFocus != card.id {
      if let date = candidate?.recentlyFocusedAt.flatMap({ WorkspaceTime.parse($0, zone: calendar.timeZone) }) {
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.dateFormat = calendar.isDate(date, inSameDayAs: now) ? "HH:mm" :
          (calendar.isDate(date, equalTo: now, toGranularity: .year) ? "MM-dd" : "yy-MM-dd")
        reasons.append(Self(String(localized: "上次推进 · \(formatter.string(from: date))")))
      } else { reasons.append(Self(String(localized: "曾经推进过"))) }
    }
    if card.status == .inProgress { reasons.append(Self(String(localized: "正在推进"), .active)) }
    if signals.contains("backlog") { reasons.append(Self(String(localized: "待处理超过 7 天"))) }
    return reasons.isEmpty ? [Self(String(localized: "没有阻塞，现在可开始"))] : reasons
  }
}

struct TodaySuggestions {
  var ids: [String] = []
  var hasSkips = false
  var undo: String?
}

public struct IOSNowPreferences: Sendable {
  public var date: String?
  public var cardIds: [String]
  public var skippedUntil: [String: String]
  public init(date: String? = nil, cardIds: [String] = [], skippedUntil: [String: String] = [:]) {
    self.date = date; self.cardIds = cardIds; self.skippedUntil = skippedUntil
  }
}

public struct IOSSyncStatus: Sendable {
  public let configured: Bool
  public let pendingUploadCount: Int64
  public let downloadedPendingCount: Int64
  public let unresolvedConflictCount: Int64
  public let retryingCount: Int64
  public let lastError: String?
  public let lastCheckedAt: String?
}

public struct IOSProjectStatistics: Sendable {
  public let unassigned: KernelClient.UnassignedFocus?
  public let tasks: KernelClient.TaskTotals
  public let habits: KernelClient.HabitTotals
  public let boards: [(title: String, totals: KanbanStatistics)]
  public let statusCounts: StatusCounts
  public let focusMinutes: Double
  public let sessions: Int
}

public struct IOSCompletionPrompt: Identifiable, Sendable, Equatable {
  public enum Kind: Sendable, Equatable {
    case unfinishedDescendants
    case completeParent
  }

  public let id = UUID()
  public let kind: Kind
  public let cardTitle: String
  public let relatedTitle: String?
  public let unfinishedCount: Int64
}

public enum IOSWaitingDecision: Sendable, Equatable {
  case startNow
  case completeAnyway
  case cancel
}

public struct IOSWaitingPrompt: Identifiable, Sendable, Equatable {
  public let id = UUID()
  public let cardTitle: String
  public let reasons: [String]
}

public struct IOSRecurrenceInstanceDetails: Sendable, Equatable {
  public let rulePath: String
  public let triggerAt: String?
}

struct KernelExecutionStep: Decodable {
  let cardId: String
  let availableAt: String?
  let parentBlock: String?
  let previousId: String?
  let frontSort: Double?
}

// Decode once on KernelClient's actor. Re-encoding the entire board through
// JSONValue on the main actor loses precision for integer metadata.
private struct ExecutionPageItem: Decodable, Sendable {
  let snapshot: IOSCardExecutionSnapshot
  private enum Keys: String, CodingKey { case board, cards, executionPath, unfinishedDependencies }
  private struct Dependency: Decodable {
    let id: String?
    let title: String
    let repeatInstance: Bool?
    let generatedByRuleId: String?
    let triggerAt: String?
    let repeatCycleUnit: String?
  }
  init(from decoder: Decoder) throws {
    let root = try decoder.container(keyedBy: Keys.self)
    let board = try root.nestedContainer(keyedBy: Keys.self, forKey: .board)
    let deps = try root.decodeIfPresent([Dependency].self, forKey: .unfinishedDependencies) ?? []
    snapshot = try IOSCardExecutionSnapshot(kanban: root.decode(KanbanShell.self, forKey: .board),
      cards: board.decode([BoardCard].self, forKey: .cards),
      unfinishedDependencies: deps.map {
        IOSUnfinishedDependency(id: $0.id, title: $0.title.isEmpty ? "未命名" : $0.title,
          repeatInstance: $0.repeatInstance ?? false, generatedByRuleId: $0.generatedByRuleId,
          triggerAt: $0.triggerAt, repeatCycleUnit: $0.repeatCycleUnit.flatMap(RepeatUnit.init(rawValue:)))
      }, executionPath: root.decodeIfPresent([KernelExecutionStep].self, forKey: .executionPath))
  }
}

struct IOSCardExecutionSnapshot: Sendable {
  let kanban: KanbanShell
  let cards: [BoardCard]
  let unfinishedDependencies: [IOSUnfinishedDependency]
  var executionPath: [KernelExecutionStep]? = nil
}

struct IOSWaitingBlocker: Hashable, Sendable {
  let message: String
  let targetId: String?
}

struct IOSUnfinishedDependency: Equatable {
  var id: String? = nil
  let title: String
  let repeatInstance: Bool
  let generatedByRuleId: String?
  let triggerAt: String?
  let repeatCycleUnit: RepeatUnit?
}

struct IOSStartNowPlan {
  let timeCardIds: [String]
  let positions: [CardPosition]
  var changedTime: Bool { !timeCardIds.isEmpty }
  var changedOrder: Bool { !positions.isEmpty }
}

public struct IOSVisitHistoryEntry: Codable, Sendable, Identifiable, Equatable {
  public let id: String
  public let label: String
  public let detail: String?
  public let visitedAt: Double
  public let page: String
  public let projectId: String?
  public let kanbanId: String?
  public let cardId: String?
}

public struct IOSCardDefaults: Sendable, Equatable {
  public static let reminderChoices: [Int64] = [-1, 0, 5, 10, 15, 30, 60, 120, 1440]
  public var defaultStartReminderMinutes: Int64 = -1
  public var defaultDueReminderMinutes: Int64 = -1
  public var defaultStartTime = "08:00"
  public var defaultDueTime = "17:00"
  public var repeatDefaultStartTime = "08:00"
  public var repeatHourlyStartMinute: Int64 = 0
  public var repeatHourlyDurationMinutes: Int64 = 50
  public var repeatLongDurationHours: Int64 = 10
  public var repeatEarlyCompletionLimit: Int64 = 7
}

struct SavedTagFilter: Codable, Identifiable {
  var id = UUID()
  var name: String
  let ids: [String]
  let mode: String
  let descendants: Bool

  func available(in tree: IOSTagTree) -> Bool {
    if mode == "none" { return false }
    return ["any","all","exclude"].contains(mode) && (1...32).contains(ids.count)
      && Set(ids).count == ids.count && ids.allSatisfy { tree.paths[$0] != nil }
  }
}

enum TagDragGeometry {
  // Both row bounds and touches are global. Convert to overlay coordinates only when drawing.
  static func center(frame: CGRect, start: CGPoint, finger: CGPoint, origin: CGPoint) -> CGPoint {
    CGPoint(x: finger.x - (start.x - frame.midX) - origin.x,
            y: finger.y - (start.y - frame.midY) - origin.y)
  }

  static func hit(_ finger: CGPoint, in frames: [String:CGRect]) -> String? {
    var best: (id: String, distance: CGFloat)?
    for (id, frame) in frames where frame.height > 0 && frame.insetBy(dx: -12, dy: -12).contains(finger) {
      let distance = max(0, frame.minY - finger.y, finger.y - frame.maxY)
      if distance < (best?.distance ?? .infinity) ||
          (distance == best?.distance && id < (best?.id ?? id)) {
        best = (id, distance)
      }
    }
    return best?.id
  }
}

struct IOSTagTree {
  let conflicts: Set<String>
  nonisolated(unsafe) private static let romanCache = NSCache<NSString,NSString>()
  let branches: Set<String>
  let rows: [Tag]
  let paths: [String: String]
  let depths: [String: Int]
  let eligibleParents: Set<String>
  let roots: [String:String]

  func usage(_ groups: [TagSetCount]) -> [String:[Int64]] {
    let parents = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0.parentId) })
    var counts = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, [Int64(0),Int64(0)]) })
    for group in groups {
      var seen = Set<String>()
      for id in Set(group.tagIds) {
        counts[id]?[0] += group.count
        var next: String? = id
        while let key = next, seen.insert(key).inserted {
          counts[key]?[1] += group.count
          next = parents[key] ?? nil
        }
      }
    }
    return counts
  }

  func replacing(_ selected: Set<String>, with value: String?, categoryOnly: Bool = false) -> Set<String> {
    guard let value else { return selected.filter { roots[$0] == nil } }
    guard let root = roots[value] else { return selected }
    return selected.filter { roots[$0] == nil || (categoryOnly && roots[$0] != root) }.union([value])
  }

  func toggling(_ id: String, in selected: Set<String>, preferences: [String:String]) -> Set<String> {
    selected.contains(id) ? selected.subtracting([id]) : adding(id, to: selected, preferences: preferences)
  }

  func adding(_ id: String, to selected: Set<String>, preferences: [String:String]) -> Set<String> {
    var updated = selected
    if let root = roots[id], preferences[root]?.hasSuffix("|1") == true {
      updated = updated.filter { roots[$0] != root }
    }
    updated.insert(id)
    return updated
  }

  init(_ input: [Tag]) {
    let active = input.filter { $0.deletedAt == nil }.sorted { ($0.sort, $0.id) < ($1.sort, $1.id) }
    let children = Dictionary(grouping: active, by: \.parentId)
    let ids = Set(active.map(\.id))
    var visited = Set<String>(), eligible = Set<String>()
    var ordered: [Tag] = [], levels: [String:Int] = [:], names: [String:String] = [:]
    func walk(_ root: Tag, valid: Bool) {
      var stack: [(Tag, Int, String)] = [(root, 0, root.title)]
      while let (tag, depth, path) = stack.popLast() {
        guard visited.insert(tag.id).inserted else { continue }
        ordered.append(tag)
        names[tag.id] = path
        levels[tag.id] = depth
        if valid && depth < 2 { eligible.insert(tag.id) }
        for child in (children[tag.id] ?? []).reversed() {
          stack.append((child, depth + 1, path + " / " + child.title))
        }
      }
    }
    for tag in active where !ids.contains(tag.parentId ?? "") { walk(tag, valid: tag.parentId == nil) }
    for tag in active where !visited.contains(tag.id) { walk(tag, valid: false) }
    branches = Set(ordered.compactMap { (levels[$0.id] ?? 0) > 0 ? $0.parentId : nil })
    rows = ordered
    depths = levels
    paths = names
    eligibleParents = eligible
    var rootMap: [String:String] = [:]
    for tag in ordered { rootMap[tag.id] = tag.parentId.flatMap { rootMap[$0] } ?? tag.id }
    roots = rootMap
    var first: [String:String] = [:], duplicates = Set<String>()
    for tag in ordered {
      let key = (tag.parentId ?? "") + "\u{0}" + tag.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if let previous = first[key] { duplicates.insert(previous); duplicates.insert(tag.id) }
      else { first[key] = tag.id }
    }
    conflicts = duplicates
  }

  private static func fuzzy(_ value: String, _ query: String) -> Bool {
    let raw = value.lowercased()
    let q = query.lowercased().filter { !$0.isWhitespace }
    if raw.contains(q) { return true }
    func matches(_ s: String) -> Bool {
      var rest = q[...]
      for c in s where c == rest.first { rest = rest.dropFirst() }
      return rest.isEmpty
    }
    if matches(raw) { return true }
    guard q.allSatisfy({ $0.isASCII }) else { return false }
    if let cached = romanCache.object(forKey: raw as NSString) { return matches(cached as String) }
    guard let roman = raw.applyingTransform(.mandarinToLatin, reverse: false) else { return false }
    let folded = roman.folding(options: .diacriticInsensitive, locale: .current).lowercased()
    romanCache.countLimit = 4096
    romanCache.setObject(folded as NSString, forKey: raw as NSString)
    return matches(folded)
  }

  func matching(_ query: String, collapsed: Set<String> = []) -> [Tag] {
    let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
    if !text.isEmpty { return rows.filter { Self.fuzzy(paths[$0.id] ?? $0.title, text) } }
    guard !collapsed.isEmpty else { return rows }
    var hiddenBelow = Int.max
    return rows.filter { tag in
      let depth = depths[tag.id] ?? 0
      guard depth <= hiddenBelow else { return false }
      hiddenBelow = collapsed.contains(tag.id) ? depth : Int.max
      return true
    }
  }
}

// Mixed-radix indexing makes every combination reachable without expanding the
// Cartesian product. Explicitly ordered columns precede the remaining rows.
struct IOSTagProduct {
  let choices: [[Tag?]]
  let count: Int
  let ordered: [Int]
  let skipped: [Int]

  init(_ choices: [[Tag?]], order: [String] = []) {
    self.choices = choices
    var total = choices.isEmpty ? 0 : 1
    for axis in choices {
      let (next, overflow) = total.multipliedReportingOverflow(by: axis.count)
      total = overflow ? 0 : next
    }
    count = total
    var ranked: [Int] = [], seen = Set<Int>()
    if total > 0 {
      for key in order {
        if let rank = Self.rank(key, choices), seen.insert(rank).inserted { ranked.append(rank) }
      }
    }
    ordered = ranked
    skipped = ranked.sorted()
  }

  private static func rank(_ key: String, _ choices: [[Tag?]]) -> Int? {
    let parts = key.components(separatedBy: "|")
    guard parts.count == choices.count else { return nil }
    var rank = 0
    for (axis, part) in zip(choices, parts) {
      guard let index = axis.firstIndex(where: { ($0?.id ?? "unassigned") == part }) else { return nil }
      rank = rank * axis.count + index
    }
    return rank
  }

  func index(of key: String) -> Int? {
    guard count > 0, let value = Self.rank(key, choices) else { return nil }
    return ordered.firstIndex(of: value) ?? (ordered.count + value - skipped.prefix { $0 < value }.count)
  }

  subscript(index: Int) -> [Tag?] {
    var rank: Int
    if index < ordered.count { rank = ordered[index] }
    else {
      rank = index - ordered.count
      for value in skipped {
        if value > rank { break }
        rank += 1
      }
    }
    var row: [Tag?] = []
    for axis in choices.reversed() {
      row.append(axis[rank % axis.count])
      rank /= axis.count
    }
    return row.reversed()
  }
}

public struct IOSProjectTagView: Codable, Sendable, Identifiable, Equatable {
  public let id: String
  public let title: String
  public let titleAutoGenerated: Bool?
  public let pinned: Bool?
  public let categoryTagIds: [String]
  public let statuses: [String: Bool]
  public let mergeRepeats: Bool?
  public let statusMappings: [String: String]?
  public let boardHeights: [String: Double]?
  public let boardOrder: [String]?
}

public struct IOSProjectTagViewSettings: Codable, Sendable, Equatable {
  public let activeViewId: String?
  public let projectInboxVisible: Bool?
  public let taskViewPinned: Bool?
  public let statusViewPinned: Bool?
  public let notesViewPinned: Bool?
  public let notesShowArchived: Bool?
  public let notesHideEmptyContainers: Bool?
  public let views: [IOSProjectTagView]
  public let statusViewBoardOrder: [String]?
  public let statusViewBoardHeights: [String: Double]?
  public let statusViewWaitingMergeRepeats: Bool?
}

enum ChildWindowMetrics {
  static func height(_ rows: [BoardCard], measured: [String: CGFloat]) -> CGFloat {
    rows.prefix(5).reduce(CGFloat.zero) { $0 + (measured[$1.id] ?? 66) }
  }
}

// Each expanded branch owns a cursor and a fixed classification time. The first
// visible page never waits for a deep branch to be completely materialized.
@MainActor final class ChildCardPages: ObservableObject {
  @Published private(set) var rows: [BoardCard] = []
  @Published private(set) var loading = false
  @Published private(set) var failed = false
  private(set) var cursor: CardPageCursor?
  private var seen = Set<String>()
  private var visited = Set<String>()
  private var token = UUID()
  private var generation: UInt64?
  private var parent = ""
  private var filter: [String]?
  private var noteMode = false
  private var stamp = ""
  var hasMore: Bool { cursor != nil }

  func reset() {
    // A leaf has no child scope. Publishing three empty values invalidates
    // the entire row for every column revision without changing its content.
    guard generation != nil else { return }
    token = UUID()
    rows = []; seen = []; visited = []; cursor = nil
    generation = nil; loading = false; failed = false
  }

  func load(_ model: YishanKanbanWorkspaceModel, parent id: String, notes: Bool = false,
            statuses: [String]? = nil, restart: Bool = false) async {
    let workspace = model.workspaceCacheGeneration
    let sameScope = generation == workspace && id == parent && notes == noteMode && filter == statuses
    if !sameScope {
      reset()
      parent = id; filter = statuses; noteMode = notes; generation = workspace
    } else if !restart && (loading || (cursor == nil && !failed)) { return }
    if restart || !sameScope {
      // Keep visible rows until the replacement page is ready. Never reuse
      // a continuation from an older revision or a different filter.
      cursor = nil
      visited.removeAll()
      stamp = ISO8601DateFormatter().string(from: Date())
    }
    guard statuses?.isEmpty != true else { return }
    let request = UUID()
    token = request
    loading = true; failed = false
    defer { if token == request { loading = false } }
    do {
      let replacing = cursor == nil
      let page = try await model.childPage(id, notes: notes, statuses: statuses, cursor: cursor, now: stamp)
      guard token == request, workspace == model.workspaceCacheGeneration else { return }
      if let next = page.nextCursor, !visited.insert(next.id).inserted {
        failed = true
        return
      }
      cursor = page.nextCursor
      if replacing { seen.removeAll() }
      let batch = page.cards.filter { seen.insert($0.id).inserted }
      if replacing { rows = batch } else { rows.append(contentsOf: batch) }
    } catch {
      if token == request && workspace == model.workspaceCacheGeneration { failed = true }
    }
  }
}

// A device-local crash journal. It is never an authority for the current
// document, and cannot advance the base revision of a stale draft.
struct NoteCrashDraft: Codable, Sendable {
  let revision: Int64
  let baseHash: Data
  let document: [String:JSONValue]

  static func hash(_ doc: [String:JSONValue]) throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    return Data(SHA256.hash(data: try encoder.encode(doc)))
  }

  func matches(_ current: [String:JSONValue], revision: Int64) -> Bool {
    self.revision == revision && (try? Self.hash(current)) == baseHash
  }

  // Creation and restoration can use /var and /private/var aliases.
  // Container UUIDs may also change when installing an update.
  static func workspaceKey(path: String, root: URL) -> String {
    let file = URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path
    let prefix = root.resolvingSymlinksInPath().standardizedFileURL.path + "/"
    return file.hasPrefix(prefix) ? "app:" + file.dropFirst(prefix.count) : file
  }

  static func file(history: URL, note: String) -> URL {
    let key = SHA256.hash(data: Data(note.utf8)).map { String(format: "%02x", $0) }.joined()
    return history.deletingPathExtension().appendingPathExtension("draft-" + key)
  }

  // Serialize writes and deletes so a delayed write cannot resurrect a
  // discarded draft. The editor never waits for disk I/O while typing.
  private static let queue = DispatchQueue(label: "notes.crash-recovery", qos: .userInitiated)
  static func write(_ draft: Self?, at file: URL) {
    queue.async {
      do {
        if let draft {
          let data = try JSONEncoder().encode(draft)
#if os(iOS)
          try data.write(to: file, options: [.atomic, .completeFileProtection])
#else
          try data.write(to: file, options: .atomic)
#endif
        } else if FileManager.default.fileExists(atPath: file.path) {
          try FileManager.default.removeItem(at: file)
        }
      } catch { NSLog("Local note recovery storage unavailable") }
    }
  }

  static func load(at file: URL) throws -> Self? {
    try queue.sync {
      guard FileManager.default.fileExists(atPath: file.path) else { return nil }
      return try JSONDecoder().decode(Self.self, from: Data(contentsOf: file))
    }
  }

  var text: String {
    func visit(_ item: JSONValue) -> String {
      guard case .object(let node) = item else { return "" }
      if case .string(let text) = node["text"] ?? node["label"] { return text }
      var lines = [String]()
      if case .array(let parts) = node["content"] { lines.append(parts.map(visit).joined()) }
      if case .array(let children) = node["children"] { lines += children.map(visit) }
      return lines.joined(separator: "\n")
    }
    guard case .array(let blocks) = document["blocks"] else { return "" }
    return blocks.map(visit).joined(separator: "\n")
  }
}

struct NoteSavePlan {
  let deadline: TimeInterval
  let nanoseconds: UInt64
  init(now: TimeInterval, deadline: TimeInterval?) {
    self.deadline = deadline ?? now + 3
    nanoseconds = UInt64(max(0, min(1, self.deadline - now)) * 1_000_000_000)
  }
}

struct NoteTaskSection<Item>: Identifiable {
  let id: String
  let note: String?
  var items: [Item]

  static func ordered(_ cards: [Item], active: Set<String>, identity: (Item) -> String,
                      origin: (Item) -> String?) -> [Self] {
    var result = [Self](), positions = [String:Int]()
    for card in cards {
      guard let source = origin(card), active.contains(source) else {
        result.append(Self(id: "task:" + identity(card), note: nil, items: [card]))
        continue
      }
      if let index = positions[source] { result[index].items.append(card) }
      else {
        positions[source] = result.count
        result.append(Self(id: "note:" + source, note: source, items: [card]))
      }
    }
    return result
  }
}

struct MobileNoteFields: Codable, Equatable {
  struct Property: Codable, Equatable {
    var name = ""
    var type = "text"
    var value = [String]()
    var options = [String]()
  }
  var tags = [String]()
  var aliases = [String]()
  var properties = [Property]()
  static let types = ["text","number","date","checkbox","select","multi","note"]

  static func read(_ doc: [String:JSONValue]) -> Self? {
    guard case .array(let blocks) = doc["blocks"], case .object(let root) = blocks.first else { return nil }
    guard case .object(let props) = root["props"], let raw = props["noteFields"] else { return Self() }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    // Refuse to rewrite a newer schema if decoding would drop any fields.
    guard let data = try? encoder.encode(raw), let result = try? JSONDecoder().decode(Self.self, from: data),
          result.properties.allSatisfy({ types.contains($0.type) }),
          (try? encoder.encode(result)) == data else { return nil }
    return result
  }

  func applying(to doc: [String:JSONValue], expected: Self) -> [String:JSONValue]? {
    guard Self.read(doc) == expected, case .array(var blocks) = doc["blocks"],
          case .object(var root) = blocks.first,
          let data = try? JSONEncoder().encode(self),
          let fields = try? JSONDecoder().decode(JSONValue.self, from: data) else { return nil }
    var props = [String:JSONValue]()
    if let original = root["props"] {
      guard case .object(let values) = original else { return nil }
      props = values
    }
    props["noteFields"] = fields
    root["props"] = .object(props)
    blocks[0] = .object(root)
    var result = doc
    result["blocks"] = .array(blocks)
    return result
  }
}

struct NoteDiscoveryHit: Identifiable {
  let noteId: String
  let title: String
  let block: String
  let text: String
  let asset: String?
  let term: String?
  var id: String { noteId + ":" + block + ":" + (asset ?? "") }

  static func scan(_ doc: [String:JSONValue], noteId: String, title: String,
                   terms: [String], images: Bool) -> [Self] {
    var results = [Self](), seen = Set<String>()
    func visit(_ value: JSONValue, block: String = "") {
      if case .array(let items) = value { for item in items { visit(item, block: block) }; return }
      guard case .object(let obj) = value else { return }
      var anchor = block
      if block.isEmpty, case .string(let id) = obj["id"] { anchor = id }
      if images, case .string("image") = obj["type"], case .object(let props) = obj["props"],
         case .string(let src) = props["src"], !src.isEmpty, seen.insert(src).inserted {
        let alt: String
        if case .string(let label) = props["alt"] { alt = label } else { alt = "" }
        results.append(Self(noteId: noteId, title: title, block: anchor, text: alt, asset: src, term: nil))
      }
      if !images, case .string("text") = obj["type"], case .string(let text) = obj["text"],
         let term = terms.first(where: { !$0.isEmpty && text.contains($0) }), seen.insert(anchor).inserted {
        results.append(Self(noteId: noteId, title: title, block: anchor, text: text, asset: nil, term: term))
      }
      if let content = obj["content"] { visit(content, block: anchor) }
      if let children = obj["children"] { visit(children) }
    }
    if let blocks = doc["blocks"] { visit(blocks) }
    return results
  }

  func linking(_ doc: [String:JSONValue], to target: String) -> [String:JSONValue]? {
    guard let term, !term.isEmpty, case .array(var roots) = doc["blocks"] else { return nil }
    func replace(_ blocks: inout [JSONValue]) -> Bool {
      for index in blocks.indices {
        guard case .object(var node) = blocks[index] else { continue }
        if case .string(block) = node["id"], case .array(var parts) = node["content"] {
          for i in parts.indices {
            guard case .object(var part) = parts[i], case .string("text") = part["type"],
                  case .string(text) = part["text"], let range = text.range(of: term),
                  Set(part.keys).isSubset(of: ["type","text","marks"]) else { continue }
            if let marks = part["marks"] { guard case .array(let list) = marks, list.isEmpty else { continue } }
            var replacement = [JSONValue]()
            if range.lowerBound > text.startIndex {
              part["text"] = .string(String(text[..<range.lowerBound]))
              replacement.append(.object(part))
            }
            replacement.append(.object(["type":.string("entity_reference"),"targetType":.string("note"),
                                        "targetId":.string(target),"label":.string(term)]))
            if range.upperBound < text.endIndex {
              part["text"] = .string(String(text[range.upperBound...]))
              replacement.append(.object(part))
            }
            parts.replaceSubrange(i...i, with: replacement)
            node["content"] = .array(parts)
            blocks[index] = .object(node)
            return true
          }
        }
        if case .array(var children) = node["children"], replace(&children) {
          node["children"] = .array(children)
          blocks[index] = .object(node)
          return true
        }
      }
      return false
    }
    guard replace(&roots) else { return nil }
    var result = doc
    result["blocks"] = .array(roots)
    return result
  }
}

struct NoteCatalog: Sendable {
  static func firstBlock(_ doc: [String:JSONValue], matching term: String) -> String? {
    guard !term.isEmpty, case .array(let roots) = doc["blocks"] else { return nil }
    var pending = Array(roots.reversed())
    while let node = pending.popLast() {
      guard case .object(let block) = node else { continue }
      if case .array(let children) = block["children"] { pending.append(contentsOf: children.reversed()) }
      guard case .string(let id) = block["id"] else { continue }
      var text = ""
      if case .array(let parts) = block["content"] {
        for case .object(let part) in parts {
          if case .string(let value) = part["text"] ?? part["label"] { text += value }
        }
      }
      if text.localizedCaseInsensitiveContains(term) { return id }
      for key in ["metadata","props"] {
        guard case .object(let data) = block[key] else { continue }
        if case .string(let name) = data["name"], matches(name, term) { return id }
        if case .array(let names) = data["aliases"] ?? data["blockAliases"] {
          for case .string(let name) in names where matches(name, term) { return id }
        }
      }
    }
    return nil
  }

  var fields = [String:String]()
  var folders = [SearchFacet]()
  var noteTags = [String:Set<String>]()
  var boards = [String:String]()
  var projects = [String:String]()
  var cards = [String:BoardCard]()
  var tags = [Tag]()
  static func properties(_ node: JSONValue, inside: Bool = false) -> String {
    switch node {
    case .object(let fields):
      return fields.compactMap { key, value in
        properties(value, inside: inside || ["properties","customProperties","tags","aliases"].contains(key))
      }.filter { !$0.isEmpty }.joined(separator: " ")
    case .array(let values): return values.map { properties($0, inside: inside) }.joined(separator: " ")
    case .string(let value): return inside ? value : ""
    default: return ""
    }
  }

  static func matches(_ text: String, _ query: String) -> Bool {
    if query.isEmpty || text.localizedCaseInsensitiveContains(query) { return true }
    guard query.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isWhitespace) }),
          let latin = text.applyingTransform(.mandarinToLatin, reverse: false)?
            .folding(options: [.diacriticInsensitive,.caseInsensitive], locale: .current) else { return false }
    let words = latin.split(whereSeparator: { !$0.isLetter })
    let needle = query.lowercased().filter(\.isLetter)
    return words.joined().contains(needle) || String(words.compactMap(\.first)).contains(needle)
  }

  func candidates(board: String, folder: String, tag: String) -> [BoardCard] {
    let ids = YishanKanbanWorkspaceModel.tagBranch(tag, tags: tags)
    return cards.values.filter { card in
      guard card.cardType == .note, board.isEmpty || card.boardId == board,
            tag.isEmpty || noteTags[card.id]?.contains(tag) == true || !ids.isDisjoint(with: card.tagIds) else { return false }
      if folder.isEmpty { return true }
      var parent = card.parentId, seen = Set<String>()
      while let id = parent, seen.insert(id).inserted {
        if id == folder { return true }
        parent = cards[id]?.parentId
      }
      return false
    }.sorted { ($0.updatedAt,$0.id) > ($1.updatedAt,$1.id) }
  }
}

@MainActor
public final class YishanKanbanWorkspaceModel: ObservableObject {
  @Published private(set) var projectFocusIds: Set<String> = []
  var visibleProjects: [Project] {
    projectFocusIds.isEmpty ? projects : projects.filter { projectFocusIds.contains($0.id) }
  }

  func scopedProjectIds(_ selected: [String]) -> [String] {
    guard !projectFocusIds.isEmpty else { return selected }
    let explicit = selected.filter { projectFocusIds.contains($0) }
    return explicit.isEmpty ? projectFocusIds.sorted() : explicit
  }

  func calendarProjectIds(_ selected: [String]) -> [String] {
    // With no explicit filter, new calendar cards go to the system inbox even under project focus.
    guard !projectFocusIds.isEmpty, selected.isEmpty else { return scopedProjectIds(selected) }
    return ["__yishankanban_inbox__"] + projectFocusIds.sorted()
  }

  private func reloadProjectFocus() async throws {
    let generation = workspaceCacheGeneration
    let state = try await client.loadAppState(key: "page_filter_settings")
    guard generation == workspaceCacheGeneration else { return }
    let ids = state.boolValue(for: "projectFocusEnabled") ? Set(state.stringArrayValue(for: "projectFocusIds")) : []
    while !ids.isSubset(of: projects.map(\.id)), canLoadMoreProjects {
      let previousCount = projects.count
      try await loadMoreProjects()
      if projects.count == previousCount { break }
      guard generation == workspaceCacheGeneration else { return }
    }
    projectFocusIds = ids.intersection(projects.map(\.id))
  }

  func saveProjectFocus(_ ids: Set<String>) async -> Bool {
    let generation = workspaceCacheGeneration
    let valid = ids.intersection(projects.map(\.id))
    guard valid.count <= 1000 else {
      importantNotice = "最多可聚焦 1000 个项目，请减少选择后重试。"
      return false
    }
    do {
      let applied = try await client.patchAppState(key: "page_filter_settings", patch: [
        "projectFocusEnabled": .bool(!valid.isEmpty),
        "projectFocusIds": .array(valid.sorted().map(JSONValue.string))
      ])
      guard generation == workspaceCacheGeneration, applied else { return false }
      let previous = projectFocusIds
      projectFocusIds = valid
      if previous.isEmpty != valid.isEmpty,
         let id = UserDefaults.standard.string(forKey: preferenceKey(valid.isEmpty ? "project" : "project.focused")),
         visibleProjects.contains(where: { $0.id == id }) {
        await selectProject(id)
      } else {
        await selectVisibleProjectIfNeeded()
      }
      publishChanges()
      return true
    } catch {
      if generation == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) }
      return false
    }
  }

  private func selectVisibleProjectIfNeeded() async {
    if !projectFocusIds.isEmpty, !projectFocusIds.contains(selectedProjectId ?? ""),
       let first = visibleProjects.first { await selectProject(first.id) }
  }

  @Published public private(set) var projects: [Project] = []
  @Published public private(set) var kanbans: [KanbanShell] = []
  @Published public private(set) var cards: [BoardCard] = []
  @Published public var selectedProjectId: String?
  @Published public var selectedKanbanId: String?
  @Published public private(set) var selectedProjectHasNotes = false
  @Published public private(set) var loading = false
  @Published public private(set) var errorMessage: String?
  private var startingFocus = false
  @Published var showTimerBanner = UserDefaults.standard.object(forKey: "ios.focus.banner") as? Bool ?? true {
    didSet { UserDefaults.standard.set(showTimerBanner, forKey: "ios.focus.banner") }
  }
  @Published var askBeforeSwitching = UserDefaults.standard.object(forKey: "ios.focus.confirm") as? Bool ?? true {
    didSet { UserDefaults.standard.set(askBeforeSwitching, forKey: "ios.focus.confirm") }
  }
  @Published private var pausedTitles: [String:String] = [:]
  @Published private var focusCardTitle: String?
  @Published public private(set) var focusMinutesPerSession = FocusDuration.minutes(nil)
  @Published private(set) var savingFocusDuration = false
  private var focusSettingsRevision: UInt64 = 0
  private var pausedJournals: [String: String] = [:]
  @Published var focusJournal = ""
  // Banner choices never edit the shared queue or the global display preference.
  @Published var selectedFocusMarker: String?
  @Published private(set) var untimedBannerHidden = false

  func hideUntimedBanner() {
    selectedFocusMarker = nil
    untimedBannerHidden = focusState?.isUntimed == true
  }

  func showUntimedBanner(_ item: IOSFocusState) {
    guard item.isUntimed, focusState?.sessions.contains(where: { $0.targetKey == item.targetKey && $0.isUntimed }) == true else { return }
    selectedFocusMarker = item.targetKey
    untimedBannerHidden = false
  }

  @Published public private(set) var focusState: IOSFocusState? {
    didSet {
      if focusState?.sessionId != oldValue?.sessionId || focusState?.targetKey != oldValue?.targetKey || focusState?.isUntimed != oldValue?.isUntimed {
        selectedFocusMarker = nil
        untimedBannerHidden = false
      }
      if focusState == nil { pausedTitles = [:] }
      if focusState?.targetKey != oldValue?.targetKey {
        if let oldValue, focusState?.pausedSessions?.contains(where: { $0.targetKey == oldValue.targetKey }) == true {
          pausedJournals[oldValue.targetKey] = focusJournal
        }
        focusCardTitle = nil
        focusJournal = focusState.flatMap { pausedJournals.removeValue(forKey: $0.targetKey) } ?? ""
      }
      if focusState == nil { focusJournal = ""; pausedJournals.removeAll() }
    }
  }
  @Published public private(set) var visitHistory: [IOSVisitHistoryEntry] = []
  @Published public private(set) var reminderActivity: [IOSReminderActivity] = []
  @Published public private(set) var unreadReminderCount: Int64 = 0
  @Published public private(set) var reminderAuthorization = "unknown"
  @Published public private(set) var importantNotice: String? {
    didSet { noticeRevision &+= 1 }
  }
  private(set) var noticeRevision: UInt64 = 0
  private var syncNoticeRevision: UInt64?

  public func showSyncNotice(_ message: String) {
    importantNotice = message
    syncNoticeRevision = noticeRevision
  }

  public func clearSyncNotice() {
    if syncNoticeRevision == noticeRevision { importantNotice = nil }
    syncNoticeRevision = nil
  }
  @Published public private(set) var completionPrompt: IOSCompletionPrompt?
  @Published public private(set) var waitingPrompt: IOSWaitingPrompt?
  @Published private(set) var blockersByCardId: [String: [IOSWaitingBlocker]] = [:]
  @Published public private(set) var waitingReasonsByCardId: [String: [String]] = [:]
  @Published public private(set) var recurrenceDetailsByCardId: [String: IOSRecurrenceInstanceDetails] = [:]
  // Resolving a conflict can leave the winning document unchanged.
  @Published public private(set) var syncCompletionVersion: UInt64 = 0
  public func syncDidComplete() { syncCompletionVersion &+= 1 }

  @Published public private(set) var remoteChangeVersion: UInt64 = 0
  @Published private(set) var cardListRevision: UInt64 = 0
  @Published private(set) var habitListRevision: UInt64 = 0
  private var columnRevisions: [String: UInt64] = [:]
  func columnRevision(_ id: String) -> UInt64 { columnRevisions[id] ?? 0 }

  // Local saves invalidate query snapshots without simulating a cloud pull
  // (which would also ask open note editors to reload their documents).
  private func cardsChanged(in boards: String...) {
    for id in Set(boards) {
      columnRevisions[id, default: 0] &+= 1
      if id == selectedKanbanId { cardPageRequest = UUID() }
    }
    cardListRevision &+= 1
  }

  // Fail open for new entity kinds. Only exclude proven independent changes.
  private func publishChanges(_ changes: [SyncEntityChange] = []) {
    let kinds = Set(changes.map(\.entityType))
    if kinds.isEmpty || !kinds.isSubset(of: ["habit", "habit_checkin"]) {
      cardListRevision &+= 1
    }
    if kinds.isEmpty || !kinds.isSubset(of: ["card", "card_relation", "card_dependency"]) {
      habitListRevision &+= 1
    }
    remoteChangeVersion &+= 1
  }
  @Published public private(set) var remotelyChangedKanbanIds: Set<String> = []
  @Published public private(set) var canUndo = false
  @Published public private(set) var canRedo = false
  @Published public private(set) var cardDefaults = IOSCardDefaults()
  @Published private(set) var allowFutureHabitCheckins = false
  @Published private(set) var savingHabitPolicy = false
  @Published public private(set) var projectTagViewSettings: [String: IOSProjectTagViewSettings] = [:]
  @Published public var isPro = false
  public var onLocalMutation: (() async -> Void)?
  private var completionPromptContinuation: CheckedContinuation<Bool, Never>?
  private var waitingPromptContinuation: CheckedContinuation<IOSWaitingDecision, Never>?
  @Published private(set) var executionRevision: UInt64 = 0
  @Published private(set) var startResult: (id: UUID, card: BoardCard)?
  private var waitingReasonVersions: [String: Int64] = [:]

  // A predecessor or ancestor can change without incrementing the visible row's version.
  private func invalidateExecution() {
    waitingReasonBatchTask?.cancel()
    waitingReasonVersions.removeAll()
    pendingWaitingReasonCards.removeAll()
    executionRevision &+= 1
  }
  private var pendingWaitingReasonCards: [String: BoardCard] = [:]
  private var waitingReasonBatchTask: Task<Void, Never>?
  var editorWorkspace: URL? {
    workspacePreferenceKey.isEmpty ? nil : URL(fileURLWithPath: workspacePreferenceKey)
  }
  private var foldWrite: Task<Void, Never>?
  private(set) var workspaceCacheGeneration: UInt64 = 0
  @Published public private(set) var recurrenceEpoch: UInt64 = 0

  // One pass per foreground minute. Page by ID so a long backfill cannot
  // starve later rules. A new workspace invalidates all pending results.
  public func maintainRecurrenceWhileActive() async {
    let generation = workspaceCacheGeneration
    guard activeWorkspaceId != nil, !loading else { return }
    var recurrenceCursor = ""
    var pendingBackfill = false
    while !Task.isCancelled && generation == workspaceCacheGeneration {
      let at = Self.kernelTimestamp()
      var changes: [SyncEntityChange] = []
      var more = false
      do {
        let due = try await client.listDueRecurrence(at: at, after: recurrenceCursor, limit: 8)
        guard generation == workspaceCacheGeneration, !Task.isCancelled else { return }
        for rule in due {
          await Task.yield()
          guard generation == workspaceCacheGeneration, !Task.isCancelled else { break }
          do {
            let result = try await client.expandRecurrence(commandId: newKernelCommandID(),
              cardId: rule.id, expectedRecordVersion: rule.recordVersion, at: at, maxChanges: 32)
            guard generation == workspaceCacheGeneration else { return }
            #if YISHAN_LIVE_TIMING
            LiveTiming.shared.log("expanded \(result.events.count)")
            #endif
            pendingBackfill = pendingBackfill || result.hasMore == true
            changes += result.events.map { SyncEntityChange(entityType: "card", entityId: $0.entityId,
              operation: $0.operation == "created" ? "upsert" : "patch",
              boardId: $0.kanbanId, projectId: $0.projectId, noteId: nil) }
          } catch {
            // A concurrent edit can invalidate the version. Rediscover on the next pass.
          }
          guard generation == workspaceCacheGeneration else { return }
          recurrenceCursor = rule.id
        }
        // Carry unfinished rules across pages until every rule has had a turn.
        if due.count < 8 {
          recurrenceCursor = ""
          more = pendingBackfill
          pendingBackfill = false
        } else {
          more = true
        }
      } catch {
        guard generation == workspaceCacheGeneration else { return }
        recurrenceCursor = ""
      }
      guard generation == workspaceCacheGeneration else { return }
      if !changes.isEmpty {
        await applyRemoteChanges(changes)
        guard generation == workspaceCacheGeneration else { return }
        await onLocalMutation?()
      }
      let delay = more ? 0.25 : 60 - Date().timeIntervalSince1970.truncatingRemainder(dividingBy: 60)
      do { try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) }
      catch { return }
    }
  }

  private let client: KernelClient
  public private(set) var activeWorkspaceId: String?
  private(set) var dragScope = UUID().uuidString
  @Published private(set) var hierarchyVersion = 0
  @Published private(set) var noteTaskGroupsVersion = 0
  private var projectCursor: ProjectCursor?
  @Published private(set) var cardCursor: CardPageCursor?
  private var cardPageRequest = UUID()
  private var loadedProjectId: String?
  private var projectRead = UUID()
  private var loadedKanbanId: String?
  private var workspacePreferenceKey = ""
  private struct HistoryChange: Codable {
    let id: String
    let before: [String: JSONValue]
    let after: [String: JSONValue]
  }

  // One entry per committed Kernel transaction. Store identifiers and versions
  // only. Redo restores the original rows without recreating text or sort keys.
  private final class CreatedTaskGroup: Codable {
    var boundVersions: [String: Int64]?
    var noteRevision: Int64?
    init(board: String, notes: [String], revision: Int64) {
      self.board = board; ids = notes; versions = Array(repeating: 1, count: notes.count); noteRevision = revision
    }
    let board: String
    let ids: [String]
    var versions: [Int64]

    init?(_ cards: [BoardCard]) {
      guard let first = cards.first, cards.count <= 500, cards.allSatisfy({
        $0.boardId == first.boardId && $0.parentId == first.parentId &&
        $0.cardType == .task && $0.status == .inProgress && $0.lifecycleStatus == .normal &&
        ($0.recordVersion ?? 0) > 0
      }) else { return nil }
      board = first.boardId
      ids = cards.map(\.id)
      versions = cards.compactMap(\.recordVersion)
    }

    func patches(restoring: Bool) -> [KernelClient.VersionedCardPatch] {
      let patch: [String: JSONValue] = restoring ? [
        "status": .string("in_progress"), "executionStatus": .string("in_progress"),
        "lifecycleStatus": .string("normal"), "statusBeforeDelete": .null, "statusChangedAt": .null
      ] : ["status": .string("deleted")]
      return zip(ids, versions).map { .init(cardId: $0, expectedVersion: $1, patch: patch) }
    }
  }

  private final class EntityEdit: Codable {
    var board: Bool?
    let project: Bool
    let id, label: String
    let before, after: [String: JSONValue]
    var version: Int64
    init(_ project: Bool, _ id: String, _ label: String, _ version: Int64,
         _ before: [String: JSONValue], _ after: [String: JSONValue]) {
      self.project = project; self.id = id; self.label = label; self.version = version
      self.before = before; self.after = after
    }
  }

  private enum HistoryMutation: Codable {
    case entity(EntityEdit)
    case createdTasks(CreatedTaskGroup)
    case habit(id: String, date: String, before: KernelClient.CheckinState, after: KernelClient.CheckinState)
    case completion([HistoryChange])
    case tagBatch([TagChange])
    case inheritance(id: String, rule: String, field: String, value: JSONValue, version: Int64)
    case column(id: String, field: String, project: String, before: String, after: String)
    case card(label: String, cardId: String, before: [String: JSONValue], after: [String: JSONValue])
    case move(label: String, cardId: String, before: CardPosition, after: CardPosition)

    var label: String {
      switch self {
      case .inheritance: return String(localized: "恢复重复规则设置")
      case .tagBatch: return String(localized: "批量修改标签")
      case .completion: return String(localized: "完成子卡片和父卡片")
      case .habit: return String(localized: "习惯打卡")
      case .createdTasks(let group): return group.noteRevision == nil ? String(localized: "批量添加卡片") : String(localized: "批量添加笔记")
      case .entity(let edit): return NSLocalizedString(edit.label, comment: "Action history")
      case .column(_, let field, _, _, _): return field == "projectId" ? "移动看板" : "更改看板执行方式"
      case .card(let label, _, _, _), .move(let label, _, _, _): return NSLocalizedString(label, comment: "Action history")
      }
    }
  }
  private var undoMutations: [HistoryMutation] = []
  private var redoMutations: [HistoryMutation] = []
  @Published private(set) var applyingHistory = false
  @Published private(set) var historyRevision = 0
  func crashDraftFile(note: String, generation: UInt64) -> URL? {
    guard generation == workspaceCacheGeneration, privacy?.configured != true, privacy?.pending != true,
          let historyFile else { return nil }
    guard let id = activeWorkspaceId else { return nil }
    let folder = historyFile.deletingLastPathComponent()
    let key = NoteCrashDraft.workspaceKey(path: workspacePreferenceKey, root: folder.deletingLastPathComponent())
    let scope = SHA256.hash(data: Data((key + "\n" + id).utf8)).map { String(format: "%02x", $0) }.joined()
    return NoteCrashDraft.file(history: folder.appendingPathComponent(scope), note: note)
  }

  private var historyFile: URL?
  private struct LocalHistory: Codable { let undo, redo: [HistoryMutation] }

  private func restoreHistory() {
    undoMutations = []; redoMutations = []
    guard let id = activeWorkspaceId, !id.isEmpty, !workspacePreferenceKey.isEmpty,
          let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
      updateHistoryAvailability()
      return
    }
    let key = SHA256.hash(data: Data((workspacePreferenceKey + "\n" + id).utf8)).map { String(format: "%02x", $0) }.joined()
    let folder = root.appendingPathComponent("YishanLocalHistory", isDirectory: true)
    let file = folder.appendingPathComponent(key + ".json")
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      var directory = folder, values = URLResourceValues()
      values.isExcludedFromBackup = true
      try directory.setResourceValues(values)
      historyFile = file
      if privacy?.configured == true || privacy?.pending == true {
        clearHistory()
        historyFile = nil
        return
      }
      if FileManager.default.fileExists(atPath: file.path) {
        let saved = try JSONDecoder().decode(LocalHistory.self, from: Data(contentsOf: file))
        undoMutations = Array(saved.undo.suffix(100))
        redoMutations = Array(saved.redo.suffix(100))
      }
      updateHistoryAvailability(persist: false)
    } catch {
      historyFile = nil
      importantNotice = String(localized: "无法读取本机撤销记录，本次操作历史仅在当前会话可用。")
      updateHistoryAvailability(persist: false)
    }
  }

  func historyLabels(redo: Bool) -> [String] {
    (redo ? redoMutations : undoMutations).reversed().map(\.label)
  }

  func clearHistory() {
    guard !applyingHistory else { return }
    undoMutations = []; redoMutations = []
    updateHistoryAvailability()
  }

  func replayHistory(redo forward: Bool, count: Int, revision: Int) async {
    guard !applyingHistory, historyRevision == revision, (1...100).contains(count) else { return }
    let generation = workspaceCacheGeneration
    for index in 0..<count {
      guard generation == workspaceCacheGeneration, historyRevision == revision &+ index else { break }
      let size = (forward ? redoMutations : undoMutations).count
      guard size > 0 else { break }
      if forward { await redo() } else { await undo() }
      if (forward ? redoMutations : undoMutations).count != size - 1 { break }
    }
  }


  func checkinHistoryDate(for habit: String, redo: Bool) -> String? {
    let entry = redo ? redoMutations.last : undoMutations.last
    guard case let .habit(id, date, _, _)? = entry, id == habit else { return nil }
    return date
  }

  func batchHistoryCount(board: String, redo: Bool) -> Int? {
    let entry = redo ? redoMutations.last : undoMutations.last
    guard case let .createdTasks(group)? = entry, group.noteRevision == nil, group.board == board else { return nil }
    return group.ids.count
  }

  public init(client: KernelClient) { self.client = client }

  @Published public private(set) var privacy: KernelClient.ProjectPrivacy?
  @Published public private(set) var privacyRevision = 0
  @Published public private(set) var changingPrivacy = false

  // Keep the user's target across authentication. Never derive it from the
  // selection after unlocking, which reloads the visible project list.
  nonisolated static func canApplyProjectPrivacy(_ action: String, unlocked: Bool, pending: Bool, target: String?) -> Bool {
    guard let target, !target.isEmpty, unlocked, !pending else { return false }
    return ["setup", "unlock", "approve"].contains(action)
  }

  public func changePrivacy(_ action: String, password: String? = nil, projectId: String? = nil, isPrivate: Bool? = nil) async {
    guard !changingPrivacy, !loading, activeWorkspaceId != nil else { return }
    if !isPro && (action == "setup" || isPrivate == true) {
      errorMessage = String(localized: "新增隐私保护需要专业版。")
      return
    }
    let previous = workspaceCacheGeneration
    let selection = selectedProjectId
    changingPrivacy = true
    defer { changingPrivacy = false }
    do {
      var next = try await client.privacyAccess(action: action, password: password,
        projectId: action == "set" ? projectId : nil, isPrivate: action == "set" ? isPrivate : nil)
      guard previous == workspaceCacheGeneration else { return }
      var changed = action == "set" || action == "setup"
      if Self.canApplyProjectPrivacy(action, unlocked: next.unlocked, pending: next.pending == true, target: projectId),
         let projectId, let isPrivate, next.privateProjectIds.contains(projectId) != isPrivate {
        do {
          next = try await client.privacyAccess(action: "set", projectId: projectId, isPrivate: isPrivate)
          changed = true
        } catch {
          guard previous == workspaceCacheGeneration else { return }
          errorMessage = "无法更新隐私项目，请在项目菜单中重试。"
        }
      } else if projectId != nil && next.pending == true {
        errorMessage = "请先确认同步的隐私设置，再从项目菜单重试。"
      }
      guard previous == workspaceCacheGeneration else { return }
      privacy = next
      if changed {
        if let onLocalMutation { Task { await onLocalMutation() } }
      }
      resetWorkspaceScopedCaches()
      let generation = workspaceCacheGeneration
      privacyRevision &+= 1
      projects = []; kanbans = []; cards = []; projectCursor = nil
      selectedProjectId = nil; selectedKanbanId = nil; loadedProjectId = nil; loadedKanbanId = nil
      selectedProjectHasNotes = false; reminderActivity = []; unreadReminderCount = 0
      undoMutations = []; redoMutations = []; updateHistoryAvailability()
      historyFile = nil
      if !next.configured && next.pending != true { restoreHistory() }
      loadVisitHistory()
      await reloadReminderActivity()
      guard generation == workspaceCacheGeneration else { return }
      await replenishPendingReminders()
      guard generation == workspaceCacheGeneration else { return }
      try await loadMoreProjects()
      guard generation == workspaceCacheGeneration else { return }
      try await reloadProjectFocus()
      if let current = visibleProjects.first(where: { $0.id == selection }) ?? visibleProjects.first {
        await selectProject(current.id)
      }
    } catch {
      guard previous == workspaceCacheGeneration else { return }
      if action == "unlock" {
        errorMessage = "无法解锁，请检查隐私密码后重试。"
      } else if !(error is CancellationError) { errorMessage = Self.safeMessage(for: error) }
    }
  }

  @Published public private(set) var workspaceReady = false
  public private(set) var openStage = "idle"

  public func open(workspacePath: String, foregroundWillReplenish: Bool = false) async {
    workspaceReady = false
    openStage = "kernel"
    loading = true
    errorMessage = nil
    historyFile = nil
    undoMutations = []; redoMutations = []; updateHistoryAvailability()
    resetWorkspaceScopedCaches()
    let opening = workspaceCacheGeneration
    defer { if opening == workspaceCacheGeneration { loading = false } }
    do {
      do {
        try await client.open(workspacePath: workspacePath, writable: true)
      } catch KernelTransportError.unavailable {
        // Retry only an unsuccessful admission. Never replay focus completion,
        // synchronization, or any subsequent workspace operation.
        guard FileManager.default.isReadableFile(atPath: workspacePath) else { throw KernelTransportError.unavailable }
        try await Task.sleep(nanoseconds: 120_000_000)
        guard opening == workspaceCacheGeneration else { return }
        try await client.open(workspacePath: workspacePath, writable: true)
      }
      guard opening == workspaceCacheGeneration else { return }
      openStage = "identity"
      let identity = try? await client.syncIdentity()
      guard opening == workspaceCacheGeneration else { return }
      activeWorkspaceId = identity?.workspaceId
      openStage = "privacy"
      let access = try await client.privacyAccess(action: "state")
      guard opening == workspaceCacheGeneration else { return }
      privacy = access
      openStage = "focus"
      let focus = try await client.focusState()
      guard opening == workspaceCacheGeneration else { return }
      focusState = focus
      await finishFocusIfNeeded()
      guard opening == workspaceCacheGeneration else { return }
      await reloadFocusDuration()
      guard opening == workspaceCacheGeneration else { return }
      await reloadCardDefaults()
      guard opening == workspaceCacheGeneration else { return }
      await reloadProjectTagViewSettings()
      guard opening == workspaceCacheGeneration else { return }
      workspacePreferenceKey = workspacePath
      savedTagFilters = UserDefaults.standard.data(forKey: preferenceKey("tagFilters"))
        .flatMap { try? JSONDecoder().decode([SavedTagFilter].self, from: $0) } ?? []
      pinnedTags = Set(UserDefaults.standard.stringArray(forKey: preferenceKey("pinnedTags")) ?? [])
      recentTags = UserDefaults.standard.stringArray(forKey: preferenceKey("recentTags")) ?? []
      collapsedTags = Set(UserDefaults.standard.stringArray(forKey: preferenceKey("collapsedTags")) ?? [])
      planningMode = PlanningListMode.restored(key: planningKey(.today) + ".mode")
      restoreHistory()
      loadVisitHistory()
      await reloadReminderActivity()
      guard opening == workspaceCacheGeneration else { return }
      // Notification services may be unavailable while the device is starting.
      // Do not gate opening the workspace on authorization or reconciliation.
      let generation = workspaceCacheGeneration
      Task { [weak self] in
        guard let self, generation == self.workspaceCacheGeneration else { return }
        await self.scheduleFocusDeadline()
        guard generation == self.workspaceCacheGeneration else { return }
        await self.reloadReminderAuthorization()
        if !foregroundWillReplenish && generation == self.workspaceCacheGeneration {
          await self.replenishPendingReminders()
        }
      }
      projects = []
      projectCursor = nil
      loadedProjectId = nil
      loadedKanbanId = nil
      openStage = "projects"
      try await loadMoreProjects()
      guard opening == workspaceCacheGeneration else { return }
      openStage = "scope"
      try await reloadProjectFocus()
      guard opening == workspaceCacheGeneration else { return }
      openStage = "selection"
      let savedProject = UserDefaults.standard.string(forKey: preferenceKey(projectFocusIds.isEmpty ? "project" : "project.focused"))
      if let target = savedProject.flatMap({ saved in visibleProjects.first(where: { $0.id == saved }) }) ?? visibleProjects.first {
        await selectProject(target.id)
        guard opening == workspaceCacheGeneration else { return }
      }
      // An auxiliary read can publish a notice without revoking a valid session.
      workspaceReady = true
      openStage = "ready"
    } catch {
      guard opening == workspaceCacheGeneration else { return }
      let message = Self.safeMessage(for: error)
      await close()
      guard workspaceCacheGeneration == opening &+ 1 else { return }
      loading = false
      errorMessage = message
    }
    recurrenceEpoch &+= 1
  }

  public func close() async {
    workspaceReady = false
    loading = false
    resolveCompletionPrompt(confirmed: false)
    resolveWaitingPrompt(.cancel)
    // Reset publishes empty stacks. Detach the previous workspace first so
    // closing a session does not erase its last committed local history.
    historyFile = nil
    resetWorkspaceScopedCaches()
    privacy = nil
    let closing = workspaceCacheGeneration
    await client.close()
    guard closing == workspaceCacheGeneration else { return }
    activeWorkspaceId = nil
    dragScope = UUID().uuidString
    projects = []
    kanbans = []
    cards = []
    selectedProjectId = nil
    selectedKanbanId = nil
    selectedProjectHasNotes = false
    focusState = nil
    projectFocusIds = []
    focusMinutesPerSession = FocusDuration.minutes(nil)
    savingFocusDuration = false
    cardDefaults = IOSCardDefaults()
    allowFutureHabitCheckins = false
    savingHabitPolicy = false
    projectTagViewSettings = [:]
    visitHistory = []
    reminderActivity = []
    unreadReminderCount = 0
    reminderAuthorization = "unknown"
    undoMutations = []
    redoMutations = []
    updateHistoryAvailability()
    loadedProjectId = nil
    loadedKanbanId = nil
  }

  public func saveCardDefaults(_ value: IOSCardDefaults, remindersOnly: Bool) async -> Bool {
    let normalized = Self.normalizedCardDefaults(value)
    do {
      let patch: [String: JSONValue] = remindersOnly ? [
        "defaultStartReminderMinutes": .number(Double(normalized.defaultStartReminderMinutes)),
        "defaultDueReminderMinutes": .number(Double(normalized.defaultDueReminderMinutes)),
      ] : [
        "defaultStartTime": .string(normalized.defaultStartTime),
        "defaultDueTime": .string(normalized.defaultDueTime),
        "repeatDefaultStartTime": .string(normalized.repeatDefaultStartTime),
        "repeatHourlyStartMinute": .number(Double(normalized.repeatHourlyStartMinute)),
        "repeatHourlyDurationMinutes": .number(Double(normalized.repeatHourlyDurationMinutes)),
        "repeatLongDurationHours": .number(Double(normalized.repeatLongDurationHours)),
        "repeatEarlyCompletionLimit": .number(Double(normalized.repeatEarlyCompletionLimit))
      ]
      let applied = try await client.patchAppState(key: "schedule_settings", patch: patch)
      if applied {
        if remindersOnly {
          cardDefaults.defaultStartReminderMinutes = normalized.defaultStartReminderMinutes
          cardDefaults.defaultDueReminderMinutes = normalized.defaultDueReminderMinutes
        } else {
          var updated = normalized
          updated.defaultStartReminderMinutes = cardDefaults.defaultStartReminderMinutes
          updated.defaultDueReminderMinutes = cardDefaults.defaultDueReminderMinutes
          cardDefaults = updated
        }
        if let onLocalMutation { Task { await onLocalMutation() } }
      }
      return applied
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  func setFutureHabitCheckins(_ enabled: Bool) async {
    guard !savingHabitPolicy, enabled != allowFutureHabitCheckins else { return }
    let generation = workspaceCacheGeneration
    savingHabitPolicy = true
    defer { if generation == workspaceCacheGeneration { savingHabitPolicy = false } }
    do {
      let applied = try await client.patchAppState(key: "schedule_settings",
        patch: ["allowFutureHabitCheckins": .bool(enabled)])
      guard generation == workspaceCacheGeneration else { return }
      guard applied else { throw CocoaError(.fileWriteUnknown) }
      allowFutureHabitCheckins = enabled
      if let onLocalMutation { Task { await onLocalMutation() } }
    } catch {
      if generation == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) }
    }
  }

  private func reloadCardDefaults() async {
    let generation = workspaceCacheGeneration
    do {
      let value = try await client.loadAppState(key: "schedule_settings")
      guard generation == workspaceCacheGeneration else { return }
      allowFutureHabitCheckins = value.boolValue(for: "allowFutureHabitCheckins")
      cardDefaults = Self.normalizedCardDefaults(IOSCardDefaults(
        defaultStartReminderMinutes: value.optionalIntValue(for: "defaultStartReminderMinutes") ?? -1,
        defaultDueReminderMinutes: value.optionalIntValue(for: "defaultDueReminderMinutes") ?? -1,
        defaultStartTime: value.stringValue(for: "defaultStartTime") ?? "08:00",
        defaultDueTime: value.stringValue(for: "defaultDueTime") ?? "17:00",
        repeatDefaultStartTime: value.stringValue(for: "repeatDefaultStartTime") ?? "08:00",
        repeatHourlyStartMinute: value.optionalIntValue(for: "repeatHourlyStartMinute") ?? 0,
        repeatHourlyDurationMinutes: value.optionalIntValue(for: "repeatHourlyDurationMinutes") ?? 50,
        repeatLongDurationHours: value.optionalIntValue(for: "repeatLongDurationHours") ?? 10,
        repeatEarlyCompletionLimit: value.optionalIntValue(for: "repeatEarlyCompletionLimit") ?? 7))
    } catch {
      guard generation == workspaceCacheGeneration else { return }
      cardDefaults = IOSCardDefaults()
      allowFutureHabitCheckins = false
    }
  }

  private func reloadProjectTagViewSettings() async {
    do {
      let value = try await client.loadAppState(key: "tag_view_settings")
      let data = try JSONEncoder().encode(JSONValue.object(value))
      projectTagViewSettings = try JSONDecoder().decode(
        [String: IOSProjectTagViewSettings].self, from: data)
    } catch {
      projectTagViewSettings = [:]
    }
  }

  public func saveProjectTagViews(projectId: String, views: [IOSProjectTagView]) async -> Bool {
    let previous = projectTagViewSettings[projectId]
    let validActiveViewId: String? = {
      guard let activeViewId = previous?.activeViewId else { return nil }
      if activeViewId == "__status_view__" || activeViewId == "__notes_view__" { return activeViewId }
      return views.contains(where: { $0.id == activeViewId }) ? activeViewId : nil
    }()
    let next = IOSProjectTagViewSettings(
      activeViewId: validActiveViewId,
      projectInboxVisible: previous?.projectInboxVisible,
      taskViewPinned: previous?.taskViewPinned,
      statusViewPinned: previous?.statusViewPinned,
      notesViewPinned: previous?.notesViewPinned,
      notesShowArchived: previous?.notesShowArchived,
      notesHideEmptyContainers: previous?.notesHideEmptyContainers,
      views: views,
      statusViewBoardOrder: previous?.statusViewBoardOrder,
      statusViewBoardHeights: previous?.statusViewBoardHeights,
      statusViewWaitingMergeRepeats: previous?.statusViewWaitingMergeRepeats)
    return await saveProjectTagViewSettings(projectId: projectId, settings: next)
  }

  public func saveProjectActiveView(projectId: String, activeViewId: String?) async -> Bool {
    let previous = projectTagViewSettings[projectId]
    let next = IOSProjectTagViewSettings(
      activeViewId: activeViewId,
      projectInboxVisible: previous?.projectInboxVisible,
      taskViewPinned: previous?.taskViewPinned,
      statusViewPinned: previous?.statusViewPinned,
      notesViewPinned: previous?.notesViewPinned,
      notesShowArchived: previous?.notesShowArchived,
      notesHideEmptyContainers: previous?.notesHideEmptyContainers,
      views: previous?.views ?? [],
      statusViewBoardOrder: previous?.statusViewBoardOrder,
      statusViewBoardHeights: previous?.statusViewBoardHeights,
      statusViewWaitingMergeRepeats: previous?.statusViewWaitingMergeRepeats)
    return await saveProjectTagViewSettings(projectId: projectId, settings: next)
  }

  public func saveProjectViewPins(projectId: String, task: Bool, status: Bool, notes: Bool) async -> Bool {
    guard task || status || notes else { return false }
    let previous = projectTagViewSettings[projectId]
    var activeViewId = previous?.activeViewId
    if activeViewId == nil, !task { activeViewId = status ? "__status_view__" : "__notes_view__" }
    if activeViewId == "__status_view__", !status { activeViewId = task ? nil : "__notes_view__" }
    if activeViewId == "__notes_view__", !notes { activeViewId = task ? nil : "__status_view__" }
    let next = IOSProjectTagViewSettings(
      activeViewId: activeViewId,
      projectInboxVisible: previous?.projectInboxVisible,
      taskViewPinned: task,
      statusViewPinned: status,
      notesViewPinned: notes,
      notesShowArchived: previous?.notesShowArchived,
      notesHideEmptyContainers: previous?.notesHideEmptyContainers,
      views: previous?.views ?? [],
      statusViewBoardOrder: previous?.statusViewBoardOrder,
      statusViewBoardHeights: previous?.statusViewBoardHeights,
      statusViewWaitingMergeRepeats: previous?.statusViewWaitingMergeRepeats)
    return await saveProjectTagViewSettings(projectId: projectId, settings: next)
  }

  public func saveProjectStatusViewMergeRepeats(projectId: String, enabled: Bool) async -> Bool {
    let previous = projectTagViewSettings[projectId]
    let next = IOSProjectTagViewSettings(
      activeViewId: previous?.activeViewId,
      projectInboxVisible: previous?.projectInboxVisible,
      taskViewPinned: previous?.taskViewPinned,
      statusViewPinned: previous?.statusViewPinned,
      notesViewPinned: previous?.notesViewPinned,
      notesShowArchived: previous?.notesShowArchived,
      notesHideEmptyContainers: previous?.notesHideEmptyContainers,
      views: previous?.views ?? [],
      statusViewBoardOrder: previous?.statusViewBoardOrder,
      statusViewBoardHeights: previous?.statusViewBoardHeights,
      statusViewWaitingMergeRepeats: enabled)
    return await saveProjectTagViewSettings(projectId: projectId, settings: next)
  }

  public func saveProjectInboxVisibility(projectId: String, visible: Bool) async -> Bool {
    let previous = projectTagViewSettings[projectId]
    let next = IOSProjectTagViewSettings(
      activeViewId: previous?.activeViewId,
      projectInboxVisible: visible,
      taskViewPinned: previous?.taskViewPinned,
      statusViewPinned: previous?.statusViewPinned,
      notesViewPinned: previous?.notesViewPinned,
      notesShowArchived: previous?.notesShowArchived,
      notesHideEmptyContainers: previous?.notesHideEmptyContainers,
      views: previous?.views ?? [],
      statusViewBoardOrder: previous?.statusViewBoardOrder,
      statusViewBoardHeights: previous?.statusViewBoardHeights,
      statusViewWaitingMergeRepeats: previous?.statusViewWaitingMergeRepeats)
    return await saveProjectTagViewSettings(projectId: projectId, settings: next)
  }

  public func saveProjectNotesHideEmptyContainers(projectId: String, hidden: Bool) async -> Bool {
    let previous = projectTagViewSettings[projectId]
    let next = IOSProjectTagViewSettings(
      activeViewId: previous?.activeViewId,
      projectInboxVisible: previous?.projectInboxVisible,
      taskViewPinned: previous?.taskViewPinned,
      statusViewPinned: previous?.statusViewPinned,
      notesViewPinned: previous?.notesViewPinned,
      notesShowArchived: previous?.notesShowArchived,
      notesHideEmptyContainers: hidden,
      views: previous?.views ?? [],
      statusViewBoardOrder: previous?.statusViewBoardOrder,
      statusViewBoardHeights: previous?.statusViewBoardHeights,
      statusViewWaitingMergeRepeats: previous?.statusViewWaitingMergeRepeats)
    return await saveProjectTagViewSettings(projectId: projectId, settings: next)
  }

  private func saveProjectTagViewSettings(
    projectId: String, settings: IOSProjectTagViewSettings
  ) async -> Bool {
    do {
      let generation = workspaceCacheGeneration
      let data = try JSONEncoder().encode(settings)
      let value = try JSONDecoder().decode(JSONValue.self, from: data)
      let applied = try await client.patchAppState(key: "tag_view_settings", patch: [projectId: value])
      guard generation == workspaceCacheGeneration else { return false }
      if applied {
        projectTagViewSettings[projectId] = settings
        if let onLocalMutation { Task { await onLocalMutation() } }
      }
      return applied
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  private static func normalizedCardDefaults(_ value: IOSCardDefaults) -> IOSCardDefaults {
    func time(_ candidate: String, fallback: String) -> String {
      candidate.range(of: #"^(?:[01]\d|2[0-3]):[0-5]\d$"#, options: .regularExpression) == nil
        ? fallback : candidate
    }
    func reminder(_ minutes: Int64) -> Int64 {
      IOSCardDefaults.reminderChoices.contains(minutes) ? minutes : -1
    }
    return IOSCardDefaults(defaultStartReminderMinutes: reminder(value.defaultStartReminderMinutes),
      defaultDueReminderMinutes: reminder(value.defaultDueReminderMinutes),
      defaultStartTime: time(value.defaultStartTime, fallback: "08:00"),
      defaultDueTime: time(value.defaultDueTime, fallback: "17:00"),
      repeatDefaultStartTime: time(value.repeatDefaultStartTime, fallback: "08:00"),
      repeatHourlyStartMinute: min(59, max(0, value.repeatHourlyStartMinute)),
      repeatHourlyDurationMinutes: max(1, value.repeatHourlyDurationMinutes),
      repeatLongDurationHours: max(1, value.repeatLongDurationHours),
      repeatEarlyCompletionLimit: min(100, max(0, value.repeatEarlyCompletionLimit)))
  }

  func loadMoreDestinations() async {
    do { try await loadMoreProjects() }
    catch { errorMessage = Self.safeMessage(for: error) }
  }

  public func loadMoreProjects() async throws {
    let page = try await client.listProjects(cursor: projectCursor, limit: 30)
    let known = Set(projects.map(\.id))
    projects.append(contentsOf: page.items.filter { !known.contains($0.id) })
    projectCursor = page.nextCursor
  }

  struct ProjectSelection: Equatable {
    let project: String?
    let kanban: String?
  }

  var projectSelection: ProjectSelection {
    ProjectSelection(project: selectedProjectId, kanban: selectedKanbanId)
  }

  private var locationOrigin: ProjectSelection?

  // Prepare the destination before replacing the visible selection. A failed
  // lookup or a newer navigation must leave the previous project intact.
  private func showTemporarySelection(_ selection: ProjectSelection, restoring: Bool) async -> Bool {
    let generation = workspaceCacheGeneration
    let previous = projectSelection
    let revision = remoteChangeVersion
    func current() -> Bool {
      generation == workspaceCacheGeneration && revision == remoteChangeVersion &&
        previous == projectSelection && !Task.isCancelled
    }
    do {
      let project = selection.project
      var shells: [KanbanShell] = []
      var hasNotes = false
      var page: CardPage?
      var board = selection.kanban
      if let project {
        shells = try await client.listKanbans(projectId: project).kanbans
        guard current() else { return false }
        if board == nil && !restoring { board = shells.first(where: { projectTagViewSettings[project]?.projectInboxVisible != false || !$0.id.hasPrefix("__yishankanban_project_inbox__:") })?.id }
        if let requested = board, !shells.contains(where: { $0.id == requested }) {
          guard restoring else { return false }
          board = shells.first(where: {
            projectTagViewSettings[project]?.projectInboxVisible != false ||
              !$0.id.hasPrefix("__yishankanban_project_inbox__:")
          })?.id
        }
        hasNotes = try await client.hasActiveProjectNotes(projectId: project)
        guard current() else { return false }
        if let board {
          guard let loaded = await loadKanbanPage(board), current() else { return false }
          page = loaded
        }
      }
      guard current() else { return false }
      loadedProjectId = project
      loadedKanbanId = board
      selectedProjectId = project
      selectedKanbanId = board
      kanbans = shells
      selectedProjectHasNotes = hasNotes
      cards = page?.cards ?? []
      cardCursor = page?.nextCursor
      return true
    } catch {
      if current() { errorMessage = Self.safeMessage(for: error) }
      return false
    }
  }

  func beginTodayLocation(_ path: ProjectCardPath) async -> Bool {
    await beginLocation(project: path.projectId, board: path.boardId)
  }

  func beginLocation(project: String, board: String?) async -> Bool {
    guard locationOrigin == nil else { return false }
    let origin = projectSelection
    let destination = ProjectSelection(project: project, kanban: board)
    if origin != destination {
      guard await showTemporarySelection(destination, restoring: false) else { return false }
    }
    locationOrigin = origin
    return true
  }

  @discardableResult func returnFromTodayLocation() async -> Bool {
    guard let origin = locationOrigin else { return true }
    return await restoreLocation(origin)
  }

  func restoreLocation(_ origin: ProjectSelection) async -> Bool {
    if origin != projectSelection {
      guard await showTemporarySelection(origin, restoring: true) else { return false }
    }
    locationOrigin = nil
    return true
  }

  func keepTodayLocation() {
    guard locationOrigin != nil else { return }
    locationOrigin = nil
    guard let project = selectedProjectId else { return }
    UserDefaults.standard.set(project, forKey: preferenceKey(projectFocusIds.isEmpty ? "project" : "project.focused"))
    if let board = selectedKanbanId {
      UserDefaults.standard.set(board, forKey: preferenceKey("kanban.\(project)"))
    }
  }

  func projectPath(_ id: String) async -> ProjectCardPath? {
    let generation = workspaceCacheGeneration
    do {
      let path = try await client.projectCardPath(id)
      guard generation == workspaceCacheGeneration, !Task.isCancelled else { return nil }
      guard let path, path.cardId == id, !path.titles.isEmpty else {
        importantNotice = "这张卡片已不在可查看的项目中。"
        return nil
      }
      return path
    } catch {
      if generation == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) }
      return nil
    }
  }

  public func selectProject(_ id: String) async {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.selectProject", uiStart) }
    guard loadedProjectId != id else { return }
    let generation = workspaceCacheGeneration
    let request = UUID()
    projectRead = request
    func current() -> Bool {
      generation == workspaceCacheGeneration && projectRead == request && selectedProjectId == id
    }
    locationOrigin = nil
    loadedProjectId = id
    loadedKanbanId = nil
    selectedProjectId = id
    if let project = projects.first(where: { $0.id == id }) {
      recordVisit(page: "projects", label: project.title, projectId: id)
    }
    UserDefaults.standard.set(id, forKey: preferenceKey(projectFocusIds.isEmpty ? "project" : "project.focused"))
    selectedKanbanId = nil
    selectedProjectHasNotes = false
    kanbans = []
    cards = []
    cardCursor = nil
    do {
      let shells = try await client.listKanbans(projectId: id).kanbans
      guard current() else { return }
      kanbans = shells
      let hasNotes = try await client.hasActiveProjectNotes(projectId: id)
      guard current() else { return }
      selectedProjectHasNotes = hasNotes
      guard selectedKanbanId == nil else { return }
      let savedKanban = UserDefaults.standard.string(forKey: preferenceKey("kanban.\(id)"))
      if let target = savedKanban.flatMap({ saved in kanbans.first(where: { $0.id == saved }) }) ?? kanbans.first {
        await selectKanban(target.id)
      }
    } catch {
      guard current() else { return }
      loadedProjectId = nil
      selectedProjectHasNotes = false
      errorMessage = Self.safeMessage(for: error)
    }
  }

  public func selectKanban(_ id: String) async {
    guard loadedKanbanId != id else { return }
    if locationOrigin != nil { keepTodayLocation() }
    loadedKanbanId = id
    selectedKanbanId = id
    if let kanban = kanbans.first(where: { $0.id == id }) {
      let projectTitle = projects.first(where: { $0.id == selectedProjectId })?.title
      recordVisit(page: "projects", label: [projectTitle, kanban.displayTitle]
        .compactMap { $0 }.joined(separator: " > "), projectId: selectedProjectId, kanbanId: id)
    }
    if let projectId = selectedProjectId {
      UserDefaults.standard.set(id, forKey: preferenceKey("kanban.\(projectId)"))
    }
    cards = []
    cardCursor = nil
    await loadMoreCards()
  }

  public func clearKanbanSelection() {
    loadedKanbanId = nil
    selectedKanbanId = nil
    cards = []
    cardCursor = nil
  }

  public func refreshSelectedKanban() async {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.refreshSelectedKanban", uiStart) }
    guard let id = selectedKanbanId else { return }
    await readKanbanCards(id, replacing: true)
  }

  public func createProject(title: String) async -> Bool {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return false }
    let now = Self.kernelTimestamp()
    let id = UUID().uuidString.lowercased()
    let project = Project(id: id, title: value, titleAutoGenerated: false,
      color: Self.palette[projects.count % Self.palette.count], sort: Double(projects.count),
      focusMinutes: 0, pomodoroCount: 0, createdAt: now, updatedAt: now,
      deletedAt: nil, archivedAt: nil, recordVersion: nil, syncRevision: nil)
    do {
      let generation = workspaceCacheGeneration
      let inbox = KanbanShell(id: "__yishankanban_project_inbox__:\(id)", projectId: id, status: "active",
        statusChangedAt: nil, title: "收件箱", titleAutoGenerated: true, color: "#aeb1b9", sort: -1,
        height: nil, executionMode: "parallel", focusMinutes: 0, pomodoroCount: 0,
        filter: Self.inboxFilter, cardCount: 0, rootCardCount: 0, recordVersion: nil,
        syncRevision: nil, createdAt: nil, updatedAt: nil, deletedAt: nil)
      let initialViews = IOSProjectTagViewSettings(
        activeViewId: nil, projectInboxVisible: true, taskViewPinned: true,
        statusViewPinned: false, notesViewPinned: false, notesShowArchived: false,
        notesHideEmptyContainers: false, views: [], statusViewBoardOrder: [],
        statusViewBoardHeights: [:], statusViewWaitingMergeRepeats: true)
      let settings = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(initialViews))
      let created = try await client.createProjectWithInbox(commandId: newKernelCommandID(),
        project: project, inbox: inbox, freeEdition: !isPro, initialViews: settings)
      guard generation == workspaceCacheGeneration else { return false }
      if let version = created.recordVersion {
        registerHistory(.entity(EntityEdit(true, id, "创建项目", version, ["deletedAt": .string(now)], ["deletedAt": .null])))
      }
      projects.append(created)
      projectTagViewSettings[created.id] = initialViews
      await selectProject(created.id)
      if generation == workspaceCacheGeneration { cardsChanged() }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func renameProject(_ project: Project, title: String) async -> Bool {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty, let version = project.recordVersion else { return false }
    do {
      let generation = workspaceCacheGeneration
      let updated = try await client.patchProject(commandId: newKernelCommandID(),
        projectId: project.id, expectedRecordVersion: version,
        patch: ["title": .string(value), "titleAutoGenerated": .bool(false)]).project
      guard generation == workspaceCacheGeneration else { return false }
      if let next = updated.recordVersion, next > version {
        registerHistory(.entity(EntityEdit(true, project.id, "重命名项目", next,
          ["title": .string(project.title), "titleAutoGenerated": .bool(project.titleAutoGenerated)],
          ["title": .string(value), "titleAutoGenerated": .bool(false)])))
      }
      if let index = projects.firstIndex(where: { $0.id == project.id }) { projects[index] = updated }
      if generation == workspaceCacheGeneration { cardsChanged() }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func setProjectLifecycle(_ project: Project, archived: Bool) async -> Bool {
    guard let version = project.recordVersion else { return false }
    let now = Self.kernelTimestamp()
    let patch: [String: JSONValue] = archived
      ? ["archivedAt": .string(now), "deletedAt": .null]
      : ["archivedAt": .null, "deletedAt": .string(now)]
    do {
      let generation = workspaceCacheGeneration
      let saved = try await client.patchProject(commandId: newKernelCommandID(),
        projectId: project.id, expectedRecordVersion: version, patch: patch).project
      guard generation == workspaceCacheGeneration else { return false }
      if let next = saved.recordVersion {
        registerHistory(.entity(EntityEdit(true, project.id, archived ? "归档项目" : "删除项目", next,
          ["archivedAt": project.archivedAt.map(JSONValue.string) ?? .null,
           "deletedAt": project.deletedAt.map(JSONValue.string) ?? .null], patch)))
      }
      projects.removeAll { $0.id == project.id }
      projectFocusIds.remove(project.id)
      if selectedProjectId == project.id {
        selectedProjectId = nil; selectedKanbanId = nil; kanbans = []; cards = []
        loadedProjectId = nil; loadedKanbanId = nil
        if let first = visibleProjects.first { await selectProject(first.id) }
      }
      if generation == workspaceCacheGeneration { cardsChanged() }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func createKanban(title: String) async -> Bool {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty, let projectId = selectedProjectId else { return false }
    let ordinaryCount = kanbans.filter { !$0.id.hasPrefix("__yishankanban_project_inbox__:") }.count
    let kanban = KanbanShell(id: UUID().uuidString.lowercased(), projectId: projectId, status: "active",
      statusChangedAt: nil, title: value, titleAutoGenerated: false,
      color: Self.palette[ordinaryCount % Self.palette.count], sort: Double(ordinaryCount), height: nil,
      executionMode: "parallel", focusMinutes: 0, pomodoroCount: 0, filter: Self.defaultFilter,
      cardCount: 0, rootCardCount: 0, recordVersion: nil, syncRevision: nil,
      createdAt: nil, updatedAt: nil, deletedAt: nil)
    do {
      let generation = workspaceCacheGeneration
      let created = try await client.createKanban(freeEdition: !isPro, commandId: newKernelCommandID(), kanban: kanban).kanban
      guard generation == workspaceCacheGeneration else { return false }
      recordKanban(created, "创建看板", ["status": .string("deleted"), "requireUnused": .bool(true)], ["status": .string("active")])
      kanbans.append(created)
      await selectKanban(created.id)
      if generation == workspaceCacheGeneration { cardsChanged() }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  @Published private(set) var columnStatistics: [String: KanbanStatistics] = [:]
  private var statisticsRequest = UUID()

  func refreshColumnStatistics() async {
    let ids = kanbans.map(\.id)
    let token = UUID()
    statisticsRequest = token
    var totals: [String: KanbanStatistics] = [:]
    do {
      for start in stride(from: 0, to: ids.count, by: 500) {
        let group = Array(ids[start..<min(start + 500, ids.count)])
        let result = try await client.kanbanStatistics(kanbanIds: group)
        guard token == statisticsRequest, !Task.isCancelled else { return }
        totals.merge(result) { _, new in new }
      }
      if ids == kanbans.map(\.id) { columnStatistics = totals }
    } catch {
      if !Task.isCancelled && statisticsRequest == token { columnStatistics = [:] }
    }
  }

  func columnMinutes(_ board: KanbanShell) -> Double {
    board.focusMinutes + (columnStatistics[board.id]?.cardFocusMinutes ?? 0)
  }

  static func columnDuration(_ minutes: Double) -> String {
    guard minutes.isFinite, minutes > 0, minutes < Double(Int.max) else { return "0m" }
    if minutes < 1 { return "<1m" }
    let total = Int(minutes.rounded())
    if total < 60 { return "\(total)m" }
    let rest = total % 60
    return "\(total / 60)h" + (rest == 0 ? "" : " \(rest)m")
  }

  static func defaultChildStatuses(_ card: BoardCard) -> [String] {
    let rule = card.repeatEnabled || card.cardType == .recurrenceRule
    return rule ? ["in_progress", "staged"] : ["waiting", "in_progress", "staged"]
  }

  func childStatuses(for card: BoardCard) -> [String] {
    let key = preferenceKey("children." + card.id)
    guard let saved = UserDefaults.standard.stringArray(forKey: key) else { return Self.defaultChildStatuses(card) }
    return Self.columnOptions.map(\.0).filter(saved.contains)
  }

  func setChildStatuses(_ selected: [String], for card: BoardCard) {
    UserDefaults.standard.set(Self.columnOptions.map(\.0).filter(selected.contains),
      forKey: preferenceKey("children." + card.id))
  }

  @discardableResult
  public func setChildExecution(_ card: BoardCard, mode: String) async -> BoardCard? {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.setChildExecution", uiStart) }
    guard (mode == "parallel" || mode == "serial"), mode != card.childMode,
          card.cardType != .note, let version = card.recordVersion else { return nil }
    let generation = workspaceCacheGeneration
    do {
      let patch: [String: JSONValue] = ["childMode": .string(mode)]
      let result = try await client.patchCard(commandId: newKernelCommandID(),
        cardId: card.id, expectedRecordVersion: version, patch: patch)
      guard generation == workspaceCacheGeneration else { return nil }
      if let index = cards.firstIndex(where: { $0.id == card.id }) { cards[index] = result.card }
      registerHistory(.card(label: "更改子卡片执行方式", cardId: card.id,
        before: ["childMode": .string(card.childMode)], after: patch))
      cardsChanged(in: card.boardId)
      hierarchyVersion += 1
      if let onLocalMutation { Task { await onLocalMutation() } }
      return result.card
    } catch {
      if generation == workspaceCacheGeneration { await handleCardMutationError(error, cardId: card.id) }
    }
    return nil
  }

  func moveColumn(_ board: KanbanShell, to project: String) async {
    guard let version = board.recordVersion, board.projectId == selectedProjectId,
          !board.id.hasPrefix("__yishankanban_project_inbox__:"), board.projectId != project,
          visibleProjects.contains(where: { $0.id == project }) else { return }
    await patchColumn(board, version: version, patch: ["projectId": .string(project)])
  }

  private func reconcileColumn(_ updated: KanbanShell) async {
    if updated.projectId == selectedProjectId && updated.status == "active" && updated.deletedAt == nil {
      if let index = kanbans.firstIndex(where: { $0.id == updated.id }) { kanbans[index] = updated }
      else { await refreshCardCounts() }
    } else {
      kanbans.removeAll { $0.id == updated.id }
      if selectedKanbanId == updated.id {
        selectedKanbanId = nil
        loadedKanbanId = nil
        cards = []
        cardCursor = nil
        if let next = kanbans.first(where: {
          !$0.id.hasPrefix("__yishankanban_project_inbox__:") || projectTagViewSettings[$0.projectId]?.projectInboxVisible != false
        }) { await selectKanban(next.id) }
      }
    }
  }

  static let columnOptions = [("waiting", "等待中"), ("in_progress", "进行中"), ("done", "已完成"),
                              ("staged", "将来某时"), ("abandoned", "已暂停")]

  static func columnStatuses(_ filter: CardFilter) -> [String] {
    zip(columnOptions, [filter.waiting, filter.in_progress, filter.done, filter.staged, filter.abandoned])
      .compactMap { option, enabled in enabled ? option.0 : nil }
  }

  func toggleColumnStatus(_ key: String, in board: KanbanShell) async {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.toggleColumnStatus", uiStart) }
    guard Self.columnOptions.contains(where: { $0.0 == key }), let version = board.recordVersion else { return }
    let enabled = !Self.columnStatuses(board.filter).contains(key)
    await patchColumn(board, version: version, patch: ["filter": .object([key: .bool(enabled), "deleted": .bool(false)])])
  }

  func toggleColumnExecution(_ board: KanbanShell) async {
    guard !board.id.hasPrefix("__yishankanban_project_inbox__:"), let version = board.recordVersion else { return }
    await patchColumn(board, version: version, patch: ["executionMode": .string(board.executionMode == "serial" ? "parallel" : "serial")])
  }

  private func patchColumn(_ board: KanbanShell, version: Int64, patch: [String: JSONValue]) async {
    let generation = workspaceCacheGeneration
    do {
      let updated = try await client.patchKanban(freeEdition: !isPro, commandId: newKernelCommandID(),
        kanbanId: board.id, expectedRecordVersion: version,
        patch: patch).kanban
      guard generation == workspaceCacheGeneration else { return }
      if updated.projectId != board.projectId || updated.executionMode != board.executionMode {
        let moved = updated.projectId != board.projectId
        registerHistory(.column(id: board.id, field: moved ? "projectId" : "executionMode", project: board.projectId,
          before: moved ? board.projectId : board.executionMode, after: moved ? updated.projectId : updated.executionMode))
        hierarchyVersion += 1
      }
      if kanbans.contains(where: { $0.id == board.id && $0.recordVersion == version }) {
        await reconcileColumn(updated)
      }
      if generation == workspaceCacheGeneration { cardsChanged() }
      if let onLocalMutation { Task { await onLocalMutation() } }
    } catch {
      if generation == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) }
    }
  }

  private func recordKanban(_ row: KanbanShell, _ label: String, _ before: [String: JSONValue], _ after: [String: JSONValue]) {
    guard let version = row.recordVersion else { return }
    let edit = EntityEdit(false, row.id, label, version, before, after)
    edit.board = true
    registerHistory(.entity(edit))
  }

  public func renameKanban(_ kanban: KanbanShell, title: String) async -> Bool {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty, let version = kanban.recordVersion,
          !kanban.id.hasPrefix("__yishankanban_project_inbox__:") else { return false }
    do {
      let generation = workspaceCacheGeneration
      let updated = try await client.patchKanban(freeEdition: !isPro, commandId: newKernelCommandID(),
        kanbanId: kanban.id, expectedRecordVersion: version,
        patch: ["title": .string(value), "titleAutoGenerated": .bool(false)]).kanban
      guard generation == workspaceCacheGeneration else { return false }
      if updated.recordVersion != version {
        recordKanban(updated, "重命名看板", ["title": .string(kanban.title), "titleAutoGenerated": .bool(kanban.titleAutoGenerated)],
          ["title": .string(updated.title), "titleAutoGenerated": .bool(updated.titleAutoGenerated)])
      }
      if let index = kanbans.firstIndex(where: { $0.id == kanban.id }) { kanbans[index] = updated }
      if generation == workspaceCacheGeneration { cardsChanged() }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func setKanbanLifecycle(_ kanban: KanbanShell, deleted: Bool) async -> Bool {
    guard let version = kanban.recordVersion,
          !kanban.id.hasPrefix("__yishankanban_project_inbox__:") else { return false }
    let status = deleted ? "deleted" : "archived"
    do {
      let generation = workspaceCacheGeneration
      let saved = try await client.patchKanban(freeEdition: !isPro, commandId: newKernelCommandID(),
        kanbanId: kanban.id, expectedRecordVersion: version,
        patch: ["status": .string(status), "statusChangedAt": .string(Self.kernelTimestamp())]).kanban
      guard generation == workspaceCacheGeneration else { return false }
      recordKanban(saved, deleted ? "删除看板" : "归档看板", ["status": .string(kanban.status)], ["status": .string(status)])
      kanbans.removeAll { $0.id == kanban.id }
      if selectedKanbanId == kanban.id {
        selectedKanbanId = nil; cards = []; loadedKanbanId = nil
        if let first = kanbans.first { await selectKanban(first.id) }
      }
      if generation == workspaceCacheGeneration { cardsChanged() }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func moveKanban(_ kanbanId: String, before targetId: String, after: Bool = false) async -> Bool {
    guard kanbanId != targetId,
          !kanbanId.hasPrefix("__yishankanban_project_inbox__:"),
          !targetId.hasPrefix("__yishankanban_project_inbox__:"),
          let source = kanbans.first(where: { $0.id == kanbanId }),
          let version = source.recordVersion else { return false }
    var ordered = kanbans.filter { !$0.id.hasPrefix("__yishankanban_project_inbox__:") }
      .sorted { $0.sort == $1.sort ? $0.id < $1.id : $0.sort < $1.sort }
    ordered.removeAll { $0.id == kanbanId }
    guard let targetIndex = ordered.firstIndex(where: { $0.id == targetId }) else { return false }
    let gap = targetIndex + (after ? 1 : 0)
    let nextSort = gap < ordered.count ? ordered[gap].sort : ordered[targetIndex].sort + 2
    let previousSort = gap > 0 ? ordered[gap - 1].sort : nextSort - 2
    let newSort = (previousSort + nextSort) / 2
    guard previousSort < newSort, newSort < nextSort else {
      errorMessage = "无法调整看板顺序，请刷新后重试。"
      return false
    }
    do {
      let generation = workspaceCacheGeneration
      let updated = try await client.patchKanban(freeEdition: !isPro, commandId: newKernelCommandID(),
        kanbanId: source.id, expectedRecordVersion: version, patch: ["sort": .number(newSort)]).kanban
      guard generation == workspaceCacheGeneration else { return false }
      if updated.recordVersion != version {
        recordKanban(updated, "调整看板顺序", ["sort": .number(source.sort)], ["sort": .number(updated.sort)])
      }
      if let index = kanbans.firstIndex(where: { $0.id == source.id }) { kanbans[index] = updated }
      kanbans.sort { lhs, rhs in
        let lhsInbox = lhs.id.hasPrefix("__yishankanban_project_inbox__:")
        let rhsInbox = rhs.id.hasPrefix("__yishankanban_project_inbox__:")
        if lhsInbox != rhsInbox { return lhsInbox }
        return lhs.sort == rhs.sort ? lhs.id < rhs.id : lhs.sort < rhs.sort
      }
      if generation == workspaceCacheGeneration { cardsChanged() }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func loadMoreCards() async {
    guard let kanbanId = selectedKanbanId else { return }
    await readKanbanCards(kanbanId, replacing: false)
  }

  private func readKanbanCards(_ kanbanId: String, replacing: Bool) async {
    let request = UUID()
    cardPageRequest = request
    let generation = workspaceCacheGeneration
    let position = cardCursor.map(ListPagePosition.init)
    func current() -> Bool {
      !Task.isCancelled && cardPageRequest == request && workspaceCacheGeneration == generation &&
        selectedKanbanId == kanbanId && cardCursor.map(ListPagePosition.init) == position
    }
    do {
      let page = try await client.listRootCards(request: CardPageRequest(independentChildren: true, kanbanId: kanbanId,
        cursor: replacing ? nil : cardCursor, limit: 40, statuses: ["waiting", "staged", "in_progress", "done", "abandoned"],
        cardTypes: Self.taskViewTypes, now: Self.kernelTimestamp()))
      guard current() else { return }
      var known = replacing ? Set<String>() : Set(cards.map(\.id))
      let batch = page.cards.filter { known.insert($0.id).inserted }
      if replacing { cards = batch } else { cards.append(contentsOf: batch) }
      cardCursor = page.nextCursor
    } catch { if current() { errorMessage = Self.safeMessage(for: error) } }
  }

  public func loadKanbanPage(_ kanbanId: String, cursor: CardPageCursor? = nil,
                             limit: Int64 = 40, statuses: [String]? = nil) async -> CardPage? {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.loadKanbanPage", uiStart) }
    if statuses?.isEmpty == true {
      return CardPage(kanbanId: kanbanId, cards: [], rootCount: 0, nextCursor: nil)
    }
    do {
      return try await client.listRootCards(request: CardPageRequest(independentChildren: true, kanbanId: kanbanId,
        cursor: cursor, limit: limit, statuses: statuses ?? Self.visibleStatuses,
        cardTypes: Self.taskViewTypes, now: Self.kernelTimestamp()))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func addTask(title: String, content: String = "", status: CardStatus = .inProgress,
                      flagged: Bool = false, availableAt: String? = nil, dueAt: String? = nil,
                      directory: Bool = false, kanbanId destinationKanbanId: String? = nil) async -> Bool {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.addTask", uiStart) }
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let kanbanId = destinationKanbanId ?? selectedKanbanId, !normalized.isEmpty else { return false }
    let generation = workspaceCacheGeneration
    do {
      let card = try await client.createTaskCard(kanbanId: kanbanId, title: normalized, content: content,
        status: status, flagged: flagged, availableAt: availableAt, dueAt: dueAt, directory: directory)
      guard generation == workspaceCacheGeneration else { return false }
      cardsChanged(in: kanbanId)
      if kanbanId == selectedKanbanId { mergeCreatedRoots([card]) }
      await refreshCardCounts()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  public func addTaskInTagCombination(title: String, content: String = "", projectId: String,
                                      tagIds: [String], status: CardStatus) async -> Bool {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let kanbanId = "__yishankanban_project_inbox__:\(projectId)"
    guard !normalized.isEmpty else { return false }
    let generation = workspaceCacheGeneration
    do {
      _ = try await client.createTaskCard(kanbanId: kanbanId, title: normalized, content: content,
        status: status, tagIds: tagIds)
      guard generation == workspaceCacheGeneration else { return false }
      cardsChanged(in: kanbanId)
      await refreshCardCounts()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  private func mergeCreatedRoots(_ created: [BoardCard]) {
    let existing = Set(cards.map(\.id))
    cards.append(contentsOf: created.filter { $0.parentId == nil && !existing.contains($0.id) })
    cards.sort { $0.sort == $1.sort ? $0.id < $1.id : $0.sort < $1.sort }
  }

  func lastNoteTaskDestination() async -> (project: String?, board: String?) {
    let value = try? await client.loadAppState(key: "note_task_destination")
    return (value?.stringValue(for: "projectId"), value?.stringValue(for: "boardId"))
  }

  func noteTaskParents(board: String, under parent: String?, cursor: CardPageCursor?) async throws -> CardPage {
    let types = ["task", "directory"]
    let statuses = Self.visibleStatuses.filter { $0 != "done" }
    if let parent {
      return try await client.listChildCards(cardId: parent, cursor: cursor, limit: 60,
        statuses: statuses, cardTypes: types, now: Self.kernelTimestamp())
    }
    return try await client.listRootCards(request: CardPageRequest(independentChildren: true, kanbanId: board, cursor: cursor,
      limit: 60, statuses: statuses, cardTypes: types, now: Self.kernelTimestamp()))
  }

  func convertNoteSelection(_ entries: [(title: String, content: String)], project: String,
                            board: String, parent: String?, commandId: String, generation: UInt64) async -> Bool {
    guard generation == workspaceCacheGeneration, (1...500).contains(entries.count),
          visibleProjects.contains(where: { $0.id == project }) else { return false }
    do {
      let boards = try await noteTaskBoards(project)
      guard generation == workspaceCacheGeneration, boards.contains(where: { $0.id == board }) else { return false }
      let inserted = try await client.createOrderedTasks(commandId: commandId,
        kanbanId: board, parentId: parent, after: nil, entries: entries)
      guard inserted.count == entries.count else { return false }
      guard generation == workspaceCacheGeneration else { return true }
      if let group = CreatedTaskGroup(inserted) { registerHistory(.createdTasks(group)) }
      if board == selectedKanbanId && parent == nil {
        mergeCreatedRoots(inserted)
      }
      let saved = try? await client.patchAppState(key: "note_task_destination",
        patch: ["projectId": .string(project), "boardId": .string(board)])
      guard generation == workspaceCacheGeneration else { return true }
      if saved != true { importantNotice = "任务已创建，但未能记住目标看板。" }
      cardsChanged(in: board)
      await refreshCardCounts()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { return false }
  }

  public func addTasks(_ entries: [(title: String, content: String)], kanbanId: String,
                       after: Double? = nil, progress: (Double) -> Void = { _ in }) async -> Int {
    await addOrderedTasks(entries, kanbanId: kanbanId, parentId: nil, after: after, progress: progress)
  }

  private func addOrderedTasks(_ entries: [(title: String, content: String)],
                               kanbanId: String, parentId: String?, after: Double?,
                               progress: (Double) -> Void) async -> Int {
    let generation = workspaceCacheGeneration
    var created = 0
    var lastSort = after
    guard !entries.isEmpty else { return 0 }
    while created < entries.count && generation == workspaceCacheGeneration {
      let chunk = Array(entries.dropFirst(created).prefix(500))
      do {
        let saved = try await client.createOrderedTasks(kanbanId: kanbanId, parentId: parentId,
          after: lastSort, entries: chunk)
        guard saved.count == chunk.count else { break }
        created += saved.count
        lastSort = saved.last?.sort
        if let lastSort { progress(lastSort) }
        guard generation == workspaceCacheGeneration else { return created }
        if let group = CreatedTaskGroup(saved) { registerHistory(.createdTasks(group)) }
        if parentId == nil && kanbanId == selectedKanbanId {
          mergeCreatedRoots(saved)
        }
      } catch {
        if generation == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) }
        break
      }
    }
    if created > 0 && generation == workspaceCacheGeneration {
      cardsChanged(in: kanbanId)
      await refreshCardCounts()
      if generation == workspaceCacheGeneration, let onLocalMutation { Task { await onLocalMutation() } }
    }
    return created
  }


  func validateImportedImage(_ data: Data, name: String) async throws {
    try await NoteSyncImages.validate(data, name: name, client: client)
  }

  func addNotes(_ entries: [(title: String, content: String)], kanbanId: String, parentId: String?,
                commandId: String, documents: [String: [String: JSONValue]]? = nil) async -> Int {
    let generation = workspaceCacheGeneration
    guard (1...500).contains(entries.count) else { return 0 }
    do {
      let bindings = try await client.createNotes(commandId: commandId, boardId: kanbanId, parentId: parentId, entries: entries, documents: documents)
      guard generation == workspaceCacheGeneration else { return entries.count }
      let group = CreatedTaskGroup(board: kanbanId,
        notes: entries.indices.map { commandId + "-" + String($0) }, revision: documents == nil ? 0 : 1)
      group.boundVersions = bindings
      registerHistory(.createdTasks(group))
      cardsChanged(in: kanbanId)
      selectedProjectHasNotes = true
      if let onLocalMutation { Task { await onLocalMutation() } }
      if selectedKanbanId == kanbanId { await refreshSelectedKanban() }
      await refreshCardCounts()
      return entries.count
    } catch {
      if generation == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) }
      return 0
    }
  }

  public func addRecurrenceRule(title: String, content: String, interval: Int64,
                                unit: RepeatUnit, start: Date,
                                weekdays: Set<Int64> = [], monthDays: Set<Int64> = [],
                                policy: IOSRepeatPolicy = IOSRepeatPolicy(),
                                kanbanId destinationKanbanId: String? = nil) async -> Bool {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let kanbanId = destinationKanbanId ?? selectedKanbanId, !normalized.isEmpty else { return false }
    let now = Self.kernelTimestamp()
    let encodedPolicy: String?
    let generation = workspaceCacheGeneration
    do { encodedPolicy = try policy.encoded() }
    catch { importantNotice = "请检查重复规则的结束条件。"; return false }
    let weekday = Int64(Calendar.current.component(.weekday, from: start) - 1)
    let monthDay = Int64(Calendar.current.component(.day, from: start))
    let dueInterval: Int64 = unit == .minute ? 60
      : unit == .hour ? cardDefaults.repeatHourlyDurationMinutes : cardDefaults.repeatLongDurationHours
    let dueUnit: RepeatDueUnit = unit == .minute ? .second : unit == .hour ? .minute : .hour
    let card = BoardCard(id: UUID().uuidString.lowercased(), boardId: kanbanId, parentId: nil,
      title: normalized, titleAutoGenerated: false, content: content, kind: "task",
      cardType: .recurrenceRule, contentMode: "standard", executionStatus: .inProgress,
      lifecycleStatus: .normal, generatedByRuleId: nil, sourceNoteId: nil,
      sourceNoteBlockId: nil, sourceNoteMissing: false, noteArchivedAt: nil,
      status: .inProgress, flagged: false, dueAt: nil, triggerAt: nil, availableAt: nil,
      startedAt: nil, repeatEnabled: true, repeatPaused: false, repeatPausedAt: nil,
      repeatInstance: false, isDirectory: true, repeatInterval: max(1, interval), repeatUnit: unit,
      repeatStart: Self.kernelTimestamp(start), repeatPolicy: encodedPolicy, repeatWeekdays: unit == .week ? (weekdays.isEmpty ? [weekday] : weekdays.sorted()) : [],
      repeatMonthDays: unit == .month ? (monthDays.isEmpty ? [monthDay] : monthDays.sorted()) : [], repeatAutoAbandonEnabled: false,
      repeatAutoAbandonAfter: 1, repeatDueEnabled: true, repeatDueInterval: dueInterval,
      repeatDueUnit: dueUnit, repeatCycleInterval: nil, repeatCycleUnit: nil, tagIds: [],
      childMode: "serial", sort: -Date().timeIntervalSince1970, focusMinutes: 0,
      pomodoroCount: 0, statusBeforeDelete: nil, statusChangedAt: nil, createdAt: now,
      updatedAt: now, recordVersion: nil, syncRevision: nil, directChildCount: 0, referenceCount: 0,
      reminderCount: 0)
    do {
      let result = try await client.createCards(command: CreateCardsCommand(
        commandId: newKernelCommandID(), payload: [card]))
      guard generation == workspaceCacheGeneration else { return false }
      cardsChanged(in: kanbanId)
      if let created = result.cards.first, kanbanId == selectedKanbanId { cards.insert(created, at: 0) }
      await refreshCardCounts()
      recurrenceEpoch &+= 1
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func addNote(title: String, kanbanId: String, parentId: String? = nil) async -> BoardCard? {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.addNote", uiStart) }
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalized.isEmpty else { return nil }
    let now = Self.kernelTimestamp()
    let card = BoardCard(id: UUID().uuidString.lowercased(), boardId: kanbanId, parentId: parentId,
      title: normalized, titleAutoGenerated: false, content: "", kind: "note", cardType: .note,
      contentMode: "note", executionStatus: .inProgress, lifecycleStatus: .normal,
      generatedByRuleId: nil, sourceNoteId: nil, sourceNoteBlockId: nil, sourceNoteMissing: false,
      noteArchivedAt: nil, status: .inProgress, flagged: false,
      dueAt: nil, triggerAt: nil, availableAt: nil, startedAt: nil, repeatEnabled: false,
      repeatPaused: false, repeatPausedAt: nil, repeatInstance: false, isDirectory: false,
      repeatInterval: 1, repeatUnit: .day, repeatStart: nil, repeatPolicy: nil, repeatWeekdays: [], repeatMonthDays: [],
      repeatAutoAbandonEnabled: false, repeatAutoAbandonAfter: 1, repeatDueEnabled: false,
      repeatDueInterval: 1, repeatDueUnit: .hour, repeatCycleInterval: nil, repeatCycleUnit: nil,
      tagIds: [], childMode: "parallel", sort: -Date().timeIntervalSince1970, focusMinutes: 0,
      pomodoroCount: 0, statusBeforeDelete: nil, statusChangedAt: nil, createdAt: now,
      updatedAt: now, recordVersion: nil, syncRevision: nil, directChildCount: 0, referenceCount: 0,
      reminderCount: 0)
    let generation = workspaceCacheGeneration
    do {
      let result = try await client.createCards(command: CreateCardsCommand(
        commandId: newKernelCommandID(), payload: [card]))
      guard generation == workspaceCacheGeneration else { return nil }
      cardsChanged(in: kanbanId)
      guard let created = result.cards.first else { return nil }
      selectedProjectHasNotes = true
      if kanbanId == selectedKanbanId { cards.insert(created, at: 0) }
      await refreshCardCounts()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return created
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func addDirectory(title: String, kanbanId: String, parentId: String? = nil) async -> BoardCard? {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalized.isEmpty else { return nil }
    let generation = workspaceCacheGeneration
    do {
      let created = try await client.createTaskCard(kanbanId: kanbanId, title: normalized,
        parentId: parentId, directory: true)
      guard generation == workspaceCacheGeneration else { return nil }
      cardsChanged(in: kanbanId)
      if kanbanId == selectedKanbanId { mergeCreatedRoots([created]) }
      await refreshCardCounts()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return created
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  static func homeId(boardId: String, directoryId: String?) -> String {
    directoryId.map { "ys-home-v1:directory:" + $0 } ?? "ys-home-v1:kanban:" + boardId
  }

  func homeOwners(_ ids: [String]) async -> Set<String> {
    let generation = workspaceCacheGeneration
    var owners = Set<String>()
    do {
      for start in stride(from: 0, to: ids.count, by: 500) {
        let batch = Array(ids[start...].prefix(500))
        let homes = try await client.cardEntities(cardIds: batch)
        guard generation == workspaceCacheGeneration, !Task.isCancelled else { return [] }
        for home in homes where home.cardType == .note && home.lifecycleStatus == .normal &&
          home.id == Self.homeId(boardId: home.boardId, directoryId: home.parentId) {
          owners.insert(home.parentId ?? home.boardId)
        }
      }
    } catch {
      if generation == workspaceCacheGeneration && !Task.isCancelled { errorMessage = Self.safeMessage(for: error) }
    }
    return owners
  }

  static func homePreview(boardId: String, directoryId: String?, title: String) -> BoardCard {
    let id = homeId(boardId: boardId, directoryId: directoryId)
    let now = Self.kernelTimestamp(Date())
    return BoardCard(id: id, boardId: boardId, parentId: directoryId,
      title: title, titleAutoGenerated: false, content: "", kind: "note",
      cardType: .note, contentMode: "note", executionStatus: .inProgress,
      lifecycleStatus: .normal, generatedByRuleId: nil, sourceNoteId: nil,
      sourceNoteBlockId: nil, sourceNoteMissing: false, noteArchivedAt: nil,
      status: .inProgress, flagged: false, dueAt: nil, triggerAt: nil, availableAt: nil,
      startedAt: nil, repeatEnabled: false, repeatPaused: false, repeatPausedAt: nil,
      repeatInstance: false, isDirectory: false, repeatInterval: 1, repeatUnit: .day,
      repeatStart: nil, repeatPolicy: nil, repeatWeekdays: [], repeatMonthDays: [],
      repeatAutoAbandonEnabled: false, repeatAutoAbandonAfter: 1, repeatDueEnabled: false,
      repeatDueInterval: 1, repeatDueUnit: .hour, repeatCycleInterval: nil, repeatCycleUnit: nil,
      tagIds: [], childMode: "parallel", sort: 0, focusMinutes: 0, pomodoroCount: 0,
      statusBeforeDelete: nil, statusChangedAt: nil, createdAt: now, updatedAt: now,
      recordVersion: nil, syncRevision: nil, directChildCount: 0, referenceCount: 0, reminderCount: 0)
  }

  func openNoteHome(boardId: String, directoryId: String?, title: String) async -> BoardCard? {
    let generation = workspaceCacheGeneration
    let id = Self.homeId(boardId: boardId, directoryId: directoryId)
    do {
      let home = try await client.cardEntities(cardIds: [id]).first
      guard generation == workspaceCacheGeneration else { return nil }
      // The Kernel resolves the real owner at read time and again on first save.
      // This preview is never submitted as a card mutation.
      guard let home else {
        return Self.homePreview(boardId: boardId, directoryId: directoryId, title: title)
      }
      guard home.cardType == .note, home.lifecycleStatus == .normal,
            home.boardId == boardId, home.parentId == directoryId else {
        importantNotice = "首页暂不可用，请刷新后重试。"
        return nil
      }
      return home
    } catch {
      if generation == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) }
      return nil
    }
  }

  public func loadNoteDocument(noteId: String) async -> NoteDocument? {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.loadNoteDocument", uiStart) }
    do { return try await client.loadNoteDocument(noteId: noteId) }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func savePlainNoteDocument(_ document: NoteDocument, text: String) async -> NoteDocument? {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.savePlainNoteDocument", uiStart) }
    let existingIds: [String] = {
      guard case .array(let blocks) = document.document["blocks"] else { return [] }
      return blocks.compactMap { value in
        guard case .object(let block) = value,
              case .string(let type) = block["type"], type == "paragraph",
              case .string(let id) = block["id"] else { return nil }
        return id
      }
    }()
    let lines = text.components(separatedBy: "\n")
    let blocks: [JSONValue] = lines.enumerated().map { index, line in
      var block: [String: JSONValue] = [
        "id": .string(index < existingIds.count ? existingIds[index] : UUID().uuidString.lowercased()),
        "type": .string("paragraph")
      ]
      if !line.isEmpty {
        block["content"] = .array([.object(["type": .string("text"), "text": .string(line)])])
      }
      return .object(block)
    }
    let payload: [String: JSONValue] = [
      "version": .number(1), "documentId": .string(document.noteId), "blocks": .array(blocks)
    ]
    return await saveNoteDocument(document, payload: payload)
  }

  func todoCandidates(_ query: String, cursor: SearchPageCursor?) async throws -> SearchPage {
    let generation = workspaceCacheGeneration
    let request = SearchRequest(query: query, filters: SearchFilters(cardScope: nil, sortBy: nil, dateField: nil, dateFrom: nil, dateUntil: nil, tagIds: nil, kanbanId: nil, folderId: nil, noteTag: nil, projectIds: nil, resultTypes: ["card"],
      lifecycles: ["active"], cardStatuses: ["waiting", "staged", "in_progress", "done", "abandoned"],
      flaggedOnly: false, mergeRepeats: false, projectId: nil), cursor: cursor, limit: 50, now: Self.kernelTimestamp())
    let page = try await client.searchWorkspace(request: request)
    guard generation == workspaceCacheGeneration, !Task.isCancelled else { throw CancellationError() }
    let ids = page.results.filter { $0.cardKind == "task" && $0.navigable }.map(\.id)
    let cards = ids.isEmpty ? [] : try await client.cardEntities(cardIds: ids)
    guard generation == workspaceCacheGeneration, !Task.isCancelled else { throw CancellationError() }
    let allowed = Set(cards.filter {
      $0.cardType == .task && !$0.repeatInstance && $0.generatedByRuleId == nil &&
        $0.lifecycleStatus == .normal && ($0.sourceNoteId == nil || $0.sourceNoteMissing == true)
    }.map(\.id))
    return SearchPage(facets: nil, results: page.results.filter { allowed.contains($0.id) }, total: page.total, nextCursor: page.nextCursor)
  }

  func returnBoundTask(_ task: BoardCard, to note: BoardCard, blockId: String, base: NoteDocument) async -> Bool {
    let generation = workspaceCacheGeneration
    guard let current = await loadCardEntity(note.id), current.lifecycleStatus == .normal,
          current.boardId == note.boardId, !task.repeatInstance, task.generatedByRuleId == nil,
          NoteTaskLink.target(blockId: blockId, document: base.document) == task.id else { return false }
    var parent = NoteTaskLink.parentTask(blockId, in: base.document)
    if let id = parent {
      guard id != task.id, let ancestor = await resolveReferenceCard(targetType: "card", targetId: id),
            ancestor.boardId == current.boardId, ancestor.cardType == .task else { return false }
    } else {
      var cursor = current.parentId
      var seen = Set([current.id])
      while let id = cursor {
        guard seen.insert(id).inserted, let ancestor = await loadCardEntity(id),
              ancestor.lifecycleStatus == .normal, ancestor.boardId == current.boardId,
              ancestor.status != .done else { return false }
        if ancestor.cardType == .directory { parent = id; break }
        cursor = ancestor.parentId
      }
    }
    guard generation == workspaceCacheGeneration,
          await loadNoteDocument(noteId: note.id)?.revision == base.revision,
          generation == workspaceCacheGeneration else { return false }
    return await moveCard(task.id, to: current.boardId, parentId: parent, sourceCard: task)
  }

  public func noteTaskGroups(boardId: String) async throws -> [KernelClient.NoteTaskGroup] {
    try await client.noteTaskGroups(boardId: boardId, now: Self.kernelTimestamp())
  }

  func noteHistory(_ id: String, action: String = "list", version: String? = nil,
                   name: String? = nil, pinned: Bool? = nil,
                   cursor: KernelClient.HistoryCursor? = nil) async throws -> KernelClient.HistoryPage {
    let generation = workspaceCacheGeneration
    let page = try await client.noteHistory(noteId: id, action: action,
      id: action == "capture" ? UUID().uuidString.lowercased() : version, name: name, pinned: pinned, cursor: cursor)
    guard generation == workspaceCacheGeneration else { throw CancellationError() }
    guard action == "list" || page.changed else { throw KernelTransportError.unavailable }
    return page
  }

  var lockedFocusProjects: [String] {
    privacy?.unlocked == false ? privacy?.privateProjectIds.sorted() ?? [] : []
  }

  // An invalid explicit selection must never fall back to all focused projects.
  func statisticsProjectIDs(_ selected: [String]) throws -> [String] {
    let ids = scopedProjectIds(selected)
    guard selected.isEmpty || (ids == selected && Set(selected).isDisjoint(with: lockedFocusProjects)) else {
      throw CancellationError()
    }
    return ids
  }

  func taskReport(_ query: TaskReportQuery, metric: String = "", bounds: [String] = [],
                  bucket: String = "", group: String = "", dimension: String = "", before: IOSTaskReport.Cursor? = nil) async throws -> IOSTaskReport {
    let generation = workspaceCacheGeneration
    let locked = lockedFocusProjects
    let ids = try statisticsProjectIDs(query.projects)
    let report = try await client.taskReport(projectIds: ids, lockedProjectIds: locked,
      now: query.now, windows: query.windows, bounds: metric.isEmpty ? (dimension.isEmpty ? query.bounds : [query.windows[1], query.windows[0]]) : bounds,
      scope: query.scope, metric: metric, bucket: bucket, groupId: group, dimension: dimension, before: before)
    guard generation == workspaceCacheGeneration, locked == lockedFocusProjects,
          ids == scopedProjectIds(query.projects), !Task.isCancelled else {
      throw CancellationError()
    }
    return report
  }

  func periodMetrics(_ query: TaskReportQuery) async throws -> (IOSPeriodFocus?, KernelClient.PeriodHabits?) {
    let generation = workspaceCacheGeneration
    let locked = lockedFocusProjects
    let projects = query.projects
    let ids = try statisticsProjectIDs(projects)
    let result = try? await client.periodFocus(projectIds: ids, lockedProjectIds: locked,
      end: query.windows[0], start: query.windows[1], previous: query.windows[2], earlier: query.windows[3])
    try Task.checkCancellation()
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.timeZone = query.calendar.timeZone
    formatter.dateFormat = "yyyy-MM-dd"
    let habits = try? await client.periodHabits(projectIds: ids, lockedProjectIds: locked,
      today: String(query.now.prefix(10)), start: formatter.string(from: query.comparisons[1]),
      end: formatter.string(from: query.comparisons[0]))
    guard generation == workspaceCacheGeneration, locked == lockedFocusProjects, ids == scopedProjectIds(projects),
          !Task.isCancelled else { throw CancellationError() }
    return (result, habits)
  }

  func focusBreakdown(projects: [String], interval: DateInterval) async throws -> IOSFocusBreakdown {
    let generation = workspaceCacheGeneration
    let locked = lockedFocusProjects
    let ids = try statisticsProjectIDs(projects)
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let report = try await client.focusBreakdown(projectIds: ids, lockedProjectIds: locked,
      start: formatter.string(from: interval.start), end: formatter.string(from: interval.end))
    guard generation == workspaceCacheGeneration, locked == lockedFocusProjects, ids == scopedProjectIds(projects),
          !Task.isCancelled else { throw CancellationError() }
    return report
  }

  func focusRecords(projects: [String], board: String, kind: String, start: Date?, end: Date?,
                    after: KernelClient.FocusEntry?, unassignedOnly: Bool = false, cardId: String? = nil, includeLegacy: Bool = false) async throws -> [KernelClient.FocusEntry] {
    let generation = workspaceCacheGeneration
    let formatter = ISO8601DateFormatter()
    let locked = lockedFocusProjects
    let ids = try statisticsProjectIDs(projects)
    let rows = try await client.focusHistory(projectIds: ids,
      boardId: board, kind: kind, start: start.map(formatter.string(from:)) ?? "",
      end: end.map(formatter.string(from:)) ?? "", after: after, lockedProjectIds: locked, unassignedOnly: unassignedOnly, cardId: cardId, includeLegacy: includeLegacy)
    guard locked == lockedFocusProjects, generation == workspaceCacheGeneration, ids == scopedProjectIds(projects), !Task.isCancelled else { throw CancellationError() }
    return rows
  }

  func historyBoards(_ project: String) async throws -> [KanbanShell] {
    try await client.listKanbans(projectId: project).kanbans
  }

  @Published private(set) var favoritesRevision = 0
  func favoriteIDs(_ project: String) -> [String] {
    UserDefaults.standard.stringArray(forKey: preferenceKey("favorites." + project)) ?? []
  }

  func toggleFavorite(_ id: String, project: String) {
    guard !project.isEmpty else { return }
    var ids = favoriteIDs(project)
    if ids.contains(id) { ids.removeAll { $0 == id } } else { ids.insert(id, at: 0) }
    UserDefaults.standard.set(ids, forKey: preferenceKey("favorites." + project))
    favoritesRevision += 1
  }

  func recentNoteIDs(_ project: String) -> [String] {
    UserDefaults.standard.stringArray(forKey: preferenceKey("recentNotes." + project)) ?? []
  }

  func recordRecentNote(_ id: String, project: String) {
    guard !project.isEmpty, !id.hasPrefix("ys-home-v1:") else { return }
    UserDefaults.standard.set(NoteLibraryOrder.visiting(id, in: recentNoteIDs(project)),
      forKey: preferenceKey("recentNotes." + project))
    favoritesRevision += 1
  }

  func clearRecentNotes(_ project: String) {
    UserDefaults.standard.removeObject(forKey: preferenceKey("recentNotes." + project))
    favoritesRevision += 1
  }

  func reorderFavorites(_ visible: [String], project: String) {
    let ids = NoteLibraryOrder.replacingVisible(in: favoriteIDs(project), with: visible)
    UserDefaults.standard.set(ids, forKey: preferenceKey("favorites." + project))
    favoritesRevision += 1
  }

  func libraryNotes(_ project: String) async throws -> [BoardCard] {
    let generation = workspaceCacheGeneration
    let favorites = favoriteIDs(project)
    let existing = Set(favorites)
    let ids = favorites + recentNoteIDs(project).filter { !existing.contains($0) && !$0.hasPrefix("ys-home-v1:") }
    if ids.isEmpty { return [] }
    let shells = try await client.listKanbans(projectId: project).kanbans
    let boards = Dictionary(uniqueKeysWithValues: shells.map { ($0.id, $0.displayTitle) })
    var entries: [String: BoardCard] = [:]
    var pending = Set(ids)
    pending.formUnion(ids.compactMap(NoteHomeOwner.directoryID))
    var requested = Set<String>()
    while !pending.isEmpty {
      try Task.checkCancellation()
      guard generation == workspaceCacheGeneration else { throw CancellationError() }
      let batch = Array(pending.prefix(60))
      requested.formUnion(batch)
      pending.subtract(batch)
      for card in try await client.cardEntities(cardIds: batch)
        where boards[card.boardId] != nil || card.id.hasPrefix("ys-home-v1:") {
        entries[card.id] = card
        if let parent = card.parentId, !requested.contains(parent) { pending.insert(parent) }
      }
    }
    guard generation == workspaceCacheGeneration else { throw CancellationError() }
    return Self.visibleLibraryNotes(ids, boards: boards, entries: entries)
  }

  static func visibleLibraryNotes(_ ids: [String], boards: [String: String],
                                  entries: [String: BoardCard]) -> [BoardCard] {
    return ids.compactMap { id in
      let note: BoardCard
      if id.hasPrefix("ys-home-v1:") {
        let directory = NoteHomeOwner.directoryID(id)
        let board: String
        let title: String
        if let directory {
          guard let owner = entries[directory], owner.cardType == .directory else { return nil }
          board = owner.boardId
          title = owner.title
        } else {
          board = String(id.dropFirst("ys-home-v1:kanban:".count))
          guard let name = boards[board] else { return nil }
          title = name
        }
        guard id == homeId(boardId: board, directoryId: directory) else { return nil }
        if let saved = entries[id] {
          guard saved.boardId == board, saved.parentId == directory else { return nil }
          note = saved
        } else {
          note = homePreview(boardId: board, directoryId: directory, title: title)
        }
      } else {
        guard let saved = entries[id] else { return nil }
        note = saved
      }
      guard boards[note.boardId] != nil, note.lifecycleStatus == .normal, note.cardType == .note else { return nil }
      var visited = Set([id])
      var parent = note.parentId
      while let key = parent {
        guard visited.insert(key).inserted, let ancestor = entries[key],
              ancestor.boardId == note.boardId, ancestor.lifecycleStatus == .normal, ancestor.status != .done else { return nil }
        parent = ancestor.parentId
      }
      return note
    }
  }

  public func saveNoteDocument(_ document: NoteDocument,
                               payload: [String: JSONValue], restoreVersionId: String? = nil, editorSave: Bool = false) async -> NoteDocument? {
    let generation = workspaceCacheGeneration
    do {
      let result = try await client.saveNoteDocument(commandId: newKernelCommandID(),
        noteId: document.noteId, expectedRevision: document.revision, document: payload, restoreVersionId: restoreVersionId, editorBase: editorSave ? document.document : nil)
      guard generation == workspaceCacheGeneration else { return nil }
      if let board = cards.first(where: { $0.id == document.noteId })?.boardId {
        cardsChanged(in: board)
      } else { cardsChanged() }
      noteTaskGroupsVersion += 1
      if let onLocalMutation { Task { await onLocalMutation() } }
      return result.document
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  func reschedule(_ card: BoardCard, to destination: CalendarMove.Destination) async -> Bool {
    guard let version = card.recordVersion, let plan = CalendarMove.plan(card, to: destination) else {
      importantNotice = String(localized: "无法调整到该时段，请检查开始和截止时间。")
      return false
    }
    var patch: [String: JSONValue] = [:]
    if plan.start != card.availableAt { patch["availableAt"] = plan.start.map(JSONValue.string) ?? .null }
    if plan.due != card.dueAt { patch["dueAt"] = plan.due.map(JSONValue.string) ?? .null }
    guard !patch.isEmpty else { return true }
    let generation = workspaceCacheGeneration
    do {
      let result = try await client.patchCard(commandId: newKernelCommandID(), cardId: card.id,
        expectedRecordVersion: version, patch: patch)
      guard generation == workspaceCacheGeneration else { return false }
      if let index = cards.firstIndex(where: { $0.id == card.id }) { cards[index] = result.card }
      cardsChanged(in: card.boardId)
      invalidateExecution()
      registerHistory(.card(label: String(localized: "调整排期"), cardId: card.id,
        before: Self.inversePatch(for: patch, card: card), after: patch))
      if let onLocalMutation { Task { await onLocalMutation() } }
      await reconcileScheduledReminders(for: [card.id])
      return true
    } catch {
      if generation == workspaceCacheGeneration { await handleCardMutationError(error, cardId: card.id) }
      return false
    }
  }

  public func updateCard(_ id: String, title: String, content: String,
                         status: CardStatus, flagged: Bool,
                         availableAt: String? = nil, dueAt: String? = nil,
                         updateSchedule: Bool = false,
                         directory: Bool? = nil,
                         tagIds: [String]? = nil,
                         sourceCard: BoardCard? = nil,
                         bypassCompletionWorkflow: Bool = false,
                         panelCommit: ((BoardCard) -> Void)? = nil) async -> Bool {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.updateCard", uiStart) }
    let generation = workspaceCacheGeneration
    let index = cards.firstIndex(where: { $0.id == id })
    // A panel owns the revision it displayed. Never rebase its draft on a newer
    // cached card. The Kernel checks that revision in the write transaction.
    guard let initial = panelCommit == nil ? (index.map({ cards[$0] }) ?? sourceCard) : sourceCard,
          initial.id == id else { return false }
    if panelCommit != nil, let index, cards[index].recordVersion != initial.recordVersion { return false }
    if Self.requiresCompletionWorkflow(from: initial.status, to: status,
                                       bypass: bypassCompletionWorkflow) {
      guard await toggleCardCompletion(id, sourceCard: initial) else { return false }
      guard generation == workspaceCacheGeneration, let completed = await loadAuthoritativeCard(id),
            generation == workspaceCacheGeneration else { return false }
      return await updateCard(id, title: title, content: content, status: status,
        flagged: flagged, availableAt: availableAt, dueAt: dueAt,
        updateSchedule: updateSchedule, directory: directory, tagIds: tagIds,
        sourceCard: completed, bypassCompletionWorkflow: true, panelCommit: panelCommit)
    }
    let current = initial
    var patch: [String: JSONValue] = [:]
    let normalizedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalizedTitle.isEmpty else { return false }
    if normalizedTitle != current.title {
      patch["title"] = .string(normalizedTitle)
      patch["titleAutoGenerated"] = .bool(false)
    }
    if current.cardType != .note && content != current.content { patch["content"] = .string(content) }
    if flagged != current.flagged { patch["flagged"] = .bool(flagged) }
    if let tagIds { Self.applyTagChanges(from: current.tagIds, to: tagIds, patch: &patch) }
    if let directory, directory != current.isDirectory {
      patch["cardType"] = .string(directory ? CardType.directory.rawValue : CardType.task.rawValue)
      patch["kind"] = .string(directory ? "directory" : "task")
      patch["isDirectory"] = .bool(directory)
      if directory {
        patch["flagged"] = .bool(false)
        patch["availableAt"] = .null
        patch["dueAt"] = .null
        patch["triggerAt"] = .null
      }
    }
    if updateSchedule {
      if availableAt != current.availableAt { patch["availableAt"] = availableAt.map(JSONValue.string) ?? .null }
      if dueAt != current.dueAt { patch["dueAt"] = dueAt.map(JSONValue.string) ?? .null }
    }
    if status != current.status {
      patch.merge(Self.cardStatusPatch(status,
        changedAt: ISO8601DateFormatter().string(from: Date()))) { _, new in new }
    }
    guard !patch.isEmpty else { panelCommit?(initial); return true }
    do {
      let result = try await client.patchCard(commandId: newKernelCommandID(), cardId: id,
        expectedRecordVersion: current.recordVersion ?? 1, patch: patch)
      guard generation == workspaceCacheGeneration else { return false }
      if let slot = cards.firstIndex(where: { $0.id == id }) { cards[slot] = result.card }
      panelCommit?(result.card)
      cardsChanged(in: result.card.boardId)
      if current.status != result.card.status { noteTaskGroupsVersion += 1 }
      if result.card.repeatEnabled {
        hierarchyVersion += 1
        await refreshLoadedInstances(of: result.card)
      }
      registerHistory(.card(label: "编辑卡片", cardId: id,
        before: Self.inversePatch(for: patch, card: current), after: patch))
      if current.status != .done, result.card.status == .done {
        let notice = Self.cardCompletionNotice(title: result.card.title)
        if let head = focusState, let session = head.sessionForCompletedCard(id) {
          let outcome = await settleFocus(allocation: nil, paused: session == head ? nil : session, journalOverride: nil)
          guard generation == workspaceCacheGeneration else { return false }
          switch outcome {
          case .recorded:
            importantNotice = String(format: String(localized: "“%@”已完成，推进已结束并记录。"), result.card.title)
          case .short:
            importantNotice = String(format: String(localized: "“%@”已完成，推进已结束。未满 1 分钟，不计入统计。"), result.card.title)
          case .failed:
            importantNotice = String(localized: "卡片已完成，未能确认推进已结束，请检查推进列表。")
          }
        } else {
          importantNotice = notice
        }
      }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      await handleCardMutationError(error, cardId: id)
      return false
    }
  }

  static func applyTagChanges(from original: [String], to selected: [String], patch: inout [String: JSONValue]) {
    let added = Set(selected).subtracting(original)
    let removed = Set(original).subtracting(selected)
    if !added.isEmpty { patch["addTagIds"] = .array(added.sorted().map(JSONValue.string)) }
    if !removed.isEmpty { patch["removeTagIds"] = .array(removed.sorted().map(JSONValue.string)) }
  }

  static func cardStatusPatch(_ status: CardStatus, changedAt: String) -> [String: JSONValue] {
    [
      "status": .string(status.rawValue),
      "executionStatus": .string(Self.executionStatus(for: status)),
      // Kernel status mutations are an atomic compatibility tuple. Omitting the
      // lifecycle field makes an otherwise valid completion request malformed.
      "lifecycleStatus": .string(CardLifecycleStatus.normal.rawValue),
      "statusChangedAt": .string(changedAt)
    ]
  }

  static func requiresCompletionWorkflow(from current: CardStatus, to target: CardStatus,
                                         bypass: Bool = false) -> Bool {
    !bypass && current != .done && target == .done
  }

  static func cardCompletionNotice(title: String) -> String {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    return "“\(normalized.isEmpty ? "未命名" : normalized)”卡片已完成"
  }

  public func updateRecurrenceRule(_ card: BoardCard, title: String, content: String,
                                   status: CardStatus, flagged: Bool, tagIds: [String],
                                   interval: Int64, unit: RepeatUnit,
                                   start: Date, weekdays: [Int64], monthDays: [Int64],
                                   paused: Bool, dueEnabled: Bool, dueInterval: Int64,
                                   dueUnit: RepeatDueUnit, autoPause: Bool,
                                   autoPauseAfter: Int64, policy: IOSRepeatPolicy? = nil, convertTask: Bool = false,
                                   bypassCompletionWorkflow: Bool = false) async -> Bool {
    let generation = workspaceCacheGeneration
    guard convertTask || card.cardType == .recurrenceRule || card.repeatEnabled else { return false }
    guard let current = await loadAuthoritativeCard(card.id, fallback: card),
          generation == workspaceCacheGeneration else { return false }
    if convertTask {
      guard current.recordVersion == card.recordVersion, current.cardType == .task,
            !current.isDirectory, current.parentId == nil, current.sourceNoteId == nil,
            current.generatedByRuleId == nil, !current.repeatInstance, !current.repeatEnabled,
            current.focusMinutes == 0, current.pomodoroCount == 0, (current.directChildCount ?? 0) == 0,
            current.status == .inProgress, status == .inProgress, !paused,
            focusState?.sessions.contains(where: { $0.cardId == card.id }) != true,
            await loadReminderSettings(cardId: card.id)?.isEmpty == true, generation == workspaceCacheGeneration else {
        importantNotice = "这张卡片暂时无法设为重复，请重新打开后检查。"
        return false
      }
    }
    var policyChange: JSONValue?
    if let policy, policy != IOSRepeatPolicy(raw: card.repeatPolicy) {
      guard current.repeatPolicy == card.repeatPolicy else {
        importantNotice = "重复规则已在其他设备修改，请重新打开后再编辑。"
        return false
      }
      do { policyChange = try policy.encoded().map(JSONValue.string) ?? .null }
      catch { importantNotice = "请检查重复规则的结束条件。"; return false }
    }
    if Self.requiresCompletionWorkflow(from: current.status, to: status,
                                       bypass: bypassCompletionWorkflow) {
      guard await toggleCardCompletion(current.id, sourceCard: current) else { return false }
      guard let completed = await loadAuthoritativeCard(current.id) else { return false }
      return await updateRecurrenceRule(completed, title: title, content: content,
        status: status, flagged: flagged, tagIds: tagIds, interval: interval, unit: unit,
        start: start, weekdays: weekdays, monthDays: monthDays, paused: paused,
        dueEnabled: dueEnabled, dueInterval: dueInterval, dueUnit: dueUnit,
        autoPause: autoPause, autoPauseAfter: autoPauseAfter, policy: policyChange == nil ? nil : policy,
        bypassCompletionWorkflow: true)
    }
    let now = Self.kernelTimestamp()
    let normalizedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalizedTitle.isEmpty else { return false }
    var patch: [String: JSONValue] = [
      "title": .string(normalizedTitle),
      "content": .string(content),
      "flagged": .bool(flagged),
      "repeatInterval": .number(Double(max(1, interval))),
      "repeatUnit": .string(unit.rawValue),
      "repeatStart": .string(WorkspaceTime.encode(start, original: card.repeatStart)),
      "repeatWeekdays": .array(weekdays.map { .number(Double($0)) }),
      "repeatMonthDays": .array(monthDays.map { .number(Double($0)) }),
      "repeatDueEnabled": .bool(dueEnabled),
      "repeatDueInterval": .number(Double(max(1, dueInterval))),
      "repeatDueUnit": .string(dueUnit.rawValue),
      "repeatAutoAbandonEnabled": .bool(autoPause),
      "repeatAutoAbandonAfter": .number(Double(max(1, autoPauseAfter)))
    ]
    if convertTask {
      patch["cardType"] = .string("recurrence_rule")
      patch["isDirectory"] = .bool(true)
      patch["repeatEnabled"] = .bool(true)
    }
    if let policyChange { patch["repeatPolicy"] = policyChange }
    Self.applyTagChanges(from: current.tagIds, to: tagIds, patch: &patch)
    let target: CardStatus = status == .done ? .done
      : paused ? .abandoned : status == .abandoned ? .inProgress : status
    if target != current.status {
      patch.merge(Self.cardStatusPatch(target, changedAt: now)) { _, new in new }
    }
    let stop = target == .abandoned || target == .done
    if stop != current.repeatPaused {
      patch["repeatPaused"] = .bool(stop)
      patch["repeatPausedAt"] = stop ? .string(now) : .null
    }
    do {
      let result = try await client.patchCard(commandId: newKernelCommandID(),
        cardId: card.id, expectedRecordVersion: current.recordVersion ?? 1, patch: patch)
      guard generation == workspaceCacheGeneration else { return false }
      if let index = cards.firstIndex(where: { $0.id == card.id }) { cards[index] = result.card }
      // A newly converted rule can already own generated tasks. Never replay it as a simple field edit.
      if !convertTask && result.card.recordVersion != current.recordVersion {
        // Compare persisted values, including the Kernel's normalized calendar fields.
        var saved = patch
        for (key, value) in Self.inversePatch(for: patch, card: result.card) where key.hasPrefix("repeat") {
          saved[key] = value
        }
        registerHistory(.card(label: "编辑重复规则", cardId: card.id,
          before: Self.inversePatch(for: patch, card: current), after: saved))
      }
      cardsChanged(in: result.card.boardId)
      invalidateExecution()
      recurrenceEpoch &+= 1
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { await handleCardMutationError(error, cardId: card.id); return false }
  }

  @Published private(set) var statusFeedback: [String: CardStatus] = [:]
  let inlineSelection = IOSInlineSelection()
  private var changingStatuses = Set<String>()
  private var detailFeedback: (id: String, status: CardStatus)?

  func prepareDetailFeedback(_ card: BoardCard, status: CardStatus) {
    if status != card.status { detailFeedback = (card.id, status) }
  }

  func showDetailFeedback() async {
    guard let feedback = detailFeedback else { return }
    detailFeedback = nil
    let generation = workspaceCacheGeneration
    statusFeedback[feedback.id] = feedback.status
    try? await Task.sleep(nanoseconds: 320_000_000)
    if generation == workspaceCacheGeneration { statusFeedback[feedback.id] = nil }
  }

  func toggleVisibleCard(_ card: BoardCard, statuses: [String]? = nil) async {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.toggleVisibleCard", uiStart) }
    guard changingStatuses.insert(card.id).inserted else { return }
    let generation = workspaceCacheGeneration
    defer {
      if generation == workspaceCacheGeneration {
        changingStatuses.remove(card.id)
        statusFeedback[card.id] = nil
      }
    }
    guard await toggleCardCompletion(card.id, sourceCard: card), generation == workspaceCacheGeneration,
          let updated = await loadAuthoritativeCard(card.id), generation == workspaceCacheGeneration,
          updated.status != card.status, statuses?.contains(updated.status.rawValue) != true else { return }
    statusFeedback[card.id] = updated.status
    // Count the write toward the feedback budget. After a long confirmation
    // still show the committed status briefly before filtering the row.
    let spent = min(InteractionMetrics.now - uiStart, 240_000_000)
    try? await Task.sleep(nanoseconds: 320_000_000 - spent)
  }

  @discardableResult
  public func toggleCardCompletion(_ id: String, sourceCard: BoardCard? = nil,
                                   bypassWaitingPrompt: Bool = false) async -> Bool {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.toggleCardCompletion", uiStart) }
    guard completionPrompt == nil, waitingPrompt == nil else { return false }
    let fallback = cards.first(where: { $0.id == id }) ?? sourceCard
    guard let card = await loadAuthoritativeCard(id, fallback: fallback) else { return false }
    let nextStatus: CardStatus = card.status == .done ? .inProgress : .done
    var parentCompletionCandidate: BoardCard?

    if nextStatus == .done {
      do {
        let executionSnapshot = try await loadExecutionSnapshot(cardId: card.id)
        let blockers = Self.waitingReasons(cardId: card.id, snapshot: executionSnapshot, now: Date())
        if !bypassWaitingPrompt, !blockers.isEmpty {
          let decision = await requestWaitingDecision(IOSWaitingPrompt(
            cardTitle: card.title, reasons: blockers))
          if decision == .startNow {
            // Stop the caller's completion save, including any follow-up detail patch.
            _ = await startCardNow(card)
            return false
          }
          guard decision == .completeAnyway else { return false }
        }
        let summary = try await client.hierarchySummary(cardId: card.id)
        if Self.requiresDescendantCompletionConfirmation(summary) {
          let confirmed = await requestCompletionConfirmation(IOSCompletionPrompt(
            kind: .unfinishedDescendants,
            cardTitle: card.title,
            relatedTitle: nil,
            unfinishedCount: summary.unfinishedDescendantCount))
          guard confirmed else { return false }
        }
        if let parentId = card.parentId,
           let parent = try await client.cardEntities(cardIds: [parentId]).first,
           parent.cardType == .task, parent.status != .done, parent.status != .deleted {
          let parentSummary = try await client.hierarchySummary(cardId: parent.id)
          if Self.shouldOfferParentCompletion(parentSummary) {
            parentCompletionCandidate = parent
          }
        }
      } catch {
        errorMessage = "暂时无法确认全部子卡片状态，请重试。"
        return false
      }
    }

    guard await updateCard(id, title: card.title, content: card.content,
      status: nextStatus, flagged: card.flagged, sourceCard: card,
      bypassCompletionWorkflow: true) else { return false }

    if nextStatus == .done {
      await clearScheduledReminders(cardId: id)
      if let parent = parentCompletionCandidate {
        let completeParent = await requestCompletionConfirmation(IOSCompletionPrompt(
          kind: .completeParent,
          cardTitle: card.title,
          relatedTitle: parent.title,
          unfinishedCount: 0))
        if completeParent,
           await updateCard(parent.id, title: parent.title, content: parent.content,
             status: .done, flagged: parent.flagged, sourceCard: parent,
             bypassCompletionWorkflow: true) {
          if !card.repeatInstance && !parent.repeatInstance && card.cardType == .task {
            combineCompletionHistory(child: id, parent: parent.id)
          }
          await clearScheduledReminders(cardId: parent.id)
        }
      }
    } else if let specs = try? await client.cardReminderSettings(cardId: id) {
      _ = await saveReminderSettings(cardId: id, title: card.title, specs: specs)
    }
    return true
  }

  static func requiresDescendantCompletionConfirmation(_ summary: HierarchySummary) -> Bool {
    summary.unfinishedDescendantCount > 0
  }

  static func shouldOfferParentCompletion(_ summary: HierarchySummary) -> Bool {
    summary.unfinishedDescendantCount == 1
  }

  public func resolveCompletionPrompt(confirmed: Bool) {
    let continuation = completionPromptContinuation
    completionPromptContinuation = nil
    completionPrompt = nil
    continuation?.resume(returning: confirmed)
  }

  public func resolveWaitingPrompt(_ decision: IOSWaitingDecision) {
    let continuation = waitingPromptContinuation
    waitingPromptContinuation = nil
    waitingPrompt = nil
    continuation?.resume(returning: decision)
  }

  private func requestCompletionConfirmation(_ prompt: IOSCompletionPrompt) async -> Bool {
    guard completionPromptContinuation == nil else { return false }
    return await withCheckedContinuation { continuation in
      completionPrompt = prompt
      completionPromptContinuation = continuation
    }
  }

  private func requestWaitingDecision(_ prompt: IOSWaitingPrompt) async -> IOSWaitingDecision {
    guard waitingPromptContinuation == nil else { return .cancel }
    return await withCheckedContinuation { continuation in
      waitingPrompt = prompt
      waitingPromptContinuation = continuation
    }
  }

  private func refreshLoadedInstances(of rule: BoardCard) async {
    let epoch = workspaceCacheGeneration
    let ids = cards.filter { $0.generatedByRuleId == rule.id && $0.instanceOverrides != nil }.map(\.id)
    for start in stride(from: 0, to: ids.count, by: 500) {
      do {
        let batch = Array(ids[start..<min(start + 500, ids.count)])
        let updated = try await client.cardEntities(cardIds: batch)
        guard epoch == workspaceCacheGeneration,
              cards.first(where: { $0.id == rule.id })?.recordVersion == rule.recordVersion else { return }
        let byID = Dictionary(uniqueKeysWithValues: updated.map { ($0.id, $0) })
        cards = cards.map { current in
          guard let next = byID[current.id], next.recordVersion == current.recordVersion else { return current }
          return next
        }
      } catch {
        if epoch == workspaceCacheGeneration { errorMessage = "重复任务已保存，请刷新查看子卡片。" }
        return
      }
    }
  }

  static func overrideValue(_ field: String, card: BoardCard, reminders: [IOSReminderSpec]?) throws -> JSONValue {
    switch field {
    case "title": return .object(["title": .string(card.title), "titleAutoGenerated": .bool(card.titleAutoGenerated)])
    case "content": return .string(card.content)
    case "flagged": return .bool(card.flagged)
    case "tagIds": return .array(card.tagIds.sorted().map(JSONValue.string))
    case "reminders":
      if let reminders { return try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(reminders)) }
      fallthrough
    default: throw KernelTransportError.unavailable
    }
  }

  public func restoreInstanceField(_ field: String, for card: BoardCard) async -> Bool {
    guard card.repeatInstance, card.instanceOverrides?.contains(field) == true,
          let version = card.recordVersion else { return false }
    let generation = workspaceCacheGeneration
    do {
      guard let rule = card.generatedByRuleId else { return false }
      let specs = field == "reminders" ? try await client.cardReminderSettings(cardId: card.id) : nil
      let value = try Self.overrideValue(field, card: card, reminders: specs)
      var patch: [String: JSONValue] = ["restoreInheritance": .string(field)]
      if field == "reminders" { patch["expectedReminders"] = value }
      guard generation == workspaceCacheGeneration else { return false }
      let result = try await client.patchCard(commandId: newKernelCommandID(), cardId: card.id,
        expectedRecordVersion: version, patch: patch)
      guard generation == workspaceCacheGeneration, let savedVersion = result.card.recordVersion else { return false }
      registerHistory(.inheritance(id: card.id, rule: rule, field: field, value: value, version: savedVersion))
      guard generation == workspaceCacheGeneration else { return false }
      if let index = cards.firstIndex(where: { $0.id == card.id }) { cards[index] = result.card }
      cardsChanged(in: card.boardId)
      hierarchyVersion += 1
      invalidateExecution()
      if let onLocalMutation { Task { await onLocalMutation() } }
      if field == "reminders" { await reconcileScheduledReminders(for: [card.id]) }
      return true
    } catch {
      if generation == workspaceCacheGeneration { await handleCardMutationError(error, cardId: card.id) }
      return false
    }
  }

  public func toggleCardFlagged(_ id: String, sourceCard: BoardCard? = nil) async -> Bool {
    let fallback = cards.first(where: { $0.id == id }) ?? sourceCard
    guard let card = await loadAuthoritativeCard(id, fallback: fallback),
          card.cardType != .directory, !card.isDirectory else { return false }
    return await updateCard(id, title: card.title, content: card.content,
      status: card.status, flagged: !card.flagged, sourceCard: card)
  }

  public func deleteCard(_ id: String, sourceCard: BoardCard? = nil) async -> Bool {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.deleteCard", uiStart) }
    let generation = workspaceCacheGeneration
    let fallback = cards.first(where: { $0.id == id }) ?? sourceCard
    guard let card = await loadAuthoritativeCard(id, fallback: fallback),
          generation == workspaceCacheGeneration else { return false }
    let now = ISO8601DateFormatter().string(from: Date())
    do {
      _ = try await client.patchCard(commandId: newKernelCommandID(), cardId: id,
        expectedRecordVersion: card.recordVersion ?? 1, patch: [
          "lifecycleStatus": .string(CardLifecycleStatus.deleted.rawValue),
          "status": .string(CardStatus.deleted.rawValue),
          "executionStatus": .string((card.executionStatus ?? .inProgress).rawValue),
          "statusBeforeDelete": .string(card.status.rawValue),
          "statusChangedAt": .string(now)
        ])
      guard generation == workspaceCacheGeneration else { return false }
      cardsChanged(in: card.boardId)
      cards.removeAll { $0.id == id }
      registerHistory(.card(label: "删除卡片", cardId: id, before: [
        "lifecycleStatus": .string((card.lifecycleStatus ?? .normal).rawValue),
        "status": .string(card.status.rawValue),
        "executionStatus": .string((card.executionStatus ?? .inProgress).rawValue),
        "statusBeforeDelete": card.statusBeforeDelete.map(JSONValue.string) ?? .null
      ], after: [
        "lifecycleStatus": .string(CardLifecycleStatus.deleted.rawValue),
        "status": .string(CardStatus.deleted.rawValue),
        "executionStatus": .string((card.executionStatus ?? .inProgress).rawValue),
        "statusBeforeDelete": .string(card.status.rawValue)
      ]))
      await clearScheduledReminders(cardId: id)
      await refreshCardCounts()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      await handleCardMutationError(error, cardId: id)
      return false
    }
  }

  func childPage(_ id: String, notes: Bool, statuses: [String]?, cursor: CardPageCursor?, now: String) async throws -> CardPage {
    try await client.listChildCards(cardId: id, cursor: cursor, limit: 100,
      statuses: statuses ?? Self.visibleStatuses, cardTypes: notes ? ["note"] : Self.taskViewTypes, now: now)
  }

  public func loadChildren(of cardId: String, notes: Bool = false, statuses: [String]? = nil) async -> [BoardCard] {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.loadChildren", uiStart) }
    guard statuses?.isEmpty != true else { return [] }
    let generation = workspaceCacheGeneration
    let now = Self.kernelTimestamp()
    var cursor: CardPageCursor?
    var visited = Set<String>()
    var seen = Set<String>()
    var children: [BoardCard] = []
    do {
      repeat {
        guard !Task.isCancelled else { return [] }
        let page = try await childPage(cardId, notes: notes, statuses: statuses, cursor: cursor, now: now)
        guard generation == workspaceCacheGeneration, !Task.isCancelled else { return [] }
        children.append(contentsOf: page.cards.filter { seen.insert($0.id).inserted })
        cursor = page.nextCursor
        if let cursor, !visited.insert(cursor.id).inserted {
          errorMessage = "子卡片列表发生变化，请刷新后重试。"
          return []
        }
      } while cursor != nil
      return children
    } catch {
      if generation == workspaceCacheGeneration && !Task.isCancelled { errorMessage = Self.safeMessage(for: error) }
      return []
    }
  }

  public func addChild(to parent: BoardCard, title: String, content: String = "") async -> BoardCard? {
    let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalized.isEmpty, IOSCardActionPolicy.canAddChild(parent) else { return nil }
    let generation = workspaceCacheGeneration
    do {
      let child = try await client.createTaskCard(kanbanId: parent.boardId, title: normalized, content: content,
        parentId: parent.id)
      guard generation == workspaceCacheGeneration else { return nil }
      cardsChanged(in: parent.boardId)
      await refreshCardCounts()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return child
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return nil
    }
  }

  public func addChildren(to parent: BoardCard,
                          entries: [(title: String, content: String)], after: Double? = nil,
                          progress: (Double) -> Void = { _ in }) async -> Int {
    guard IOSCardActionPolicy.canAddChild(parent) else { return 0 }
    return await addOrderedTasks(entries, kanbanId: parent.boardId, parentId: parent.id, after: after, progress: progress)
  }

  func noteTaskBoards(_ projectId: String) async throws -> [KanbanShell] {
    try await client.listKanbans(projectId: projectId).kanbans.filter {
      $0.projectId == projectId && $0.status == "active"
    }
  }

  public func moveCard(_ id: String, to kanbanId: String, parentId: String? = nil,
                       sort requestedSort: Double? = nil,
                       sourceCard: BoardCard? = nil, requireSameParent: Bool = false,
                       assigningInbox: Bool = false) async -> Bool {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.moveCard", uiStart) }
    let generation = workspaceCacheGeneration
    guard !kanbanId.isEmpty else { return false }
    let index = cards.firstIndex(where: { $0.id == id })
    let fallback = index.map({ cards[$0] }) ?? sourceCard
    guard let card = await loadAuthoritativeCard(id, fallback: fallback) else { return false }
    guard !card.repeatInstance, card.generatedByRuleId == nil else { return false }
    guard generation == workspaceCacheGeneration else { return false }
    if assigningInbox {
      guard card.boardId == sourceCard?.boardId, IOSCardActionPolicy.canAssign(card),
            parentId == nil, card.boardId != kanbanId else { return false }
      if card.boardId.hasPrefix("__yishankanban_project_inbox__:") {
        let project = String(card.boardId.dropFirst("__yishankanban_project_inbox__:".count))
        guard !kanbanId.hasPrefix("__yishankanban_project_inbox__:"),
              let boards = try? await noteTaskBoards(project),
              boards.contains(where: { $0.id == kanbanId }), generation == workspaceCacheGeneration else { return false }
      }
    }
    if requireSameParent && (card.boardId != kanbanId || card.parentId != parentId
        || card.sort != sourceCard?.sort) { return false }
    if card.boardId == kanbanId && card.parentId == parentId
        && (requestedSort == nil || requestedSort == card.sort) { return true }
    do {
      let destination = CardPosition(id: card.id, boardId: kanbanId, parentId: parentId,
        sort: requestedSort ?? -Date().timeIntervalSince1970)
      _ = try await client.reorderCards(commandId: newKernelCommandID(), positions: [destination])
      guard generation == workspaceCacheGeneration else { return false }
      registerHistory(.move(label: "移动卡片", cardId: card.id,
        before: CardPosition(id: card.id, boardId: card.boardId, parentId: card.parentId, sort: card.sort),
        after: destination))
      cardsChanged(in: card.boardId, kanbanId)
      cards.removeAll { $0.id == id }
      hierarchyVersion += 1
      await refreshCardCounts()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  private func combineCompletionHistory(child: String, parent: String) {
    guard undoMutations.count >= 2,
      case let .card(_, childId, cb, ca) = undoMutations[undoMutations.count - 2], childId == child,
      case let .card(_, parentId, pb, pa) = undoMutations[undoMutations.count - 1], parentId == parent,
      case .string("done")? = ca["status"], case .string("done")? = pa["status"] else { return }
    undoMutations.removeLast(2)
    undoMutations.append(.completion([HistoryChange(id: child, before: cb, after: ca),
                                      HistoryChange(id: parent, before: pb, after: pa)]))
    updateHistoryAvailability()
  }

  public func undo() async {
    guard !applyingHistory, var mutation = undoMutations.popLast() else { return }
    let generation = workspaceCacheGeneration
    let applied = await applyHistory(&mutation, forward: false)
    guard generation == workspaceCacheGeneration else { return }
    if applied {
      redoMutations.append(mutation)
      importantNotice = "已撤销：\(mutation.label)"
    } else {
      undoMutations.append(mutation)
    }
    updateHistoryAvailability()
  }

  public func redo() async {
    guard !applyingHistory, var mutation = redoMutations.popLast() else { return }
    let generation = workspaceCacheGeneration
    let applied = await applyHistory(&mutation, forward: true)
    guard generation == workspaceCacheGeneration else { return }
    if applied {
      undoMutations.append(mutation)
      importantNotice = "已取消撤销：\(mutation.label)"
    } else {
      redoMutations.append(mutation)
    }
    updateHistoryAvailability()
  }

  public func dismissImportantNotice() { importantNotice = nil }

  public func locateCard(_ cardId: String) async -> BoardCard? {
    do {
      let generation = workspaceCacheGeneration
      if let path = try await client.projectCardPath(cardId) {
        guard generation == workspaceCacheGeneration else { return nil }
        if path.projectId != selectedProjectId { await selectProject(path.projectId) }
        guard generation == workspaceCacheGeneration, selectedProjectId == path.projectId else { return nil }
        if path.boardId != selectedKanbanId { await selectKanban(path.boardId) }
        guard generation == workspaceCacheGeneration, selectedKanbanId == path.boardId else { return nil }
        return await loadCardEntity(cardId)
      }
      // System inbox cards have no owning project.
      guard generation == workspaceCacheGeneration else { return nil }
      let raw = try await client.cardContext(cardId: cardId)
      guard case .object(let context) = raw else { return await loadCardEntity(cardId) }
      guard case .object(let board) = context["board"] else { return await loadCardEntity(cardId) }
      let projectId = board.stringValue(for: "projectId")
      let kanbanId = board.stringValue(for: "id")
      if let projectId, projectId != selectedProjectId { await selectProject(projectId) }
      if let kanbanId, kanbanId != selectedKanbanId { await selectKanban(kanbanId) }
      return try await client.cardEntities(cardIds: [cardId]).first
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return nil
    }
  }

  private func registerHistory(_ mutation: HistoryMutation) {
    invalidateExecution()
    guard !applyingHistory else { return }
    if case .entity(let next) = mutation,
       let prior = latestEdit(next, in: undoMutations), prior.version != next.version - 1 {
      undoMutations.removeAll {
        if case .entity(let item) = $0 { return item.id == next.id && item.project == next.project && item.board == next.board }
        return false
      }
    }
    undoMutations.append(mutation)
    if undoMutations.count > 100 { undoMutations.removeFirst(undoMutations.count - 100) }
    redoMutations.removeAll()
    updateHistoryAvailability()
  }

  /// Query-backed iOS surfaces keep bounded card snapshots. Before a mutation
  /// that changes status, lifecycle, recurrence, or hierarchy, refresh exactly
  /// that row so an older page cannot submit an obsolete record version or
  /// restore stale structural fields. This mirrors the authoritative-read rule
  /// used by the macOS renderer without hydrating unrelated cards.
  func loadAuthoritativeCard(_ id: String, fallback: BoardCard? = nil) async -> BoardCard? {
    do {
      let generation = workspaceCacheGeneration
      let rows = try await client.cardEntities(cardIds: [id])
      guard generation == workspaceCacheGeneration else { return nil }
      guard let card = rows.first else {
        errorMessage = "这张卡片已不存在，请刷新后重试。"
        return nil
      }
      if let index = cards.firstIndex(where: { $0.id == id }) { cards[index] = card }
      return card
    } catch {
      // A fallback identifies the intended entity, but must never be submitted
      // after the authoritative read failed: its version may already be stale.
      _ = fallback
      errorMessage = "暂时无法读取卡片最新内容，请重试。"
      return nil
    }
  }

  private func handleCardMutationError(_ error: Error, cardId: String) async {
    guard let remote = error as? KernelRemoteError, remote.error.code == .conflict else {
      errorMessage = Self.safeMessage(for: error)
      return
    }
    // A remote sync or another surface won the optimistic write. Reconcile only
    // the affected entity so the next attempt starts from the current record
    // version without disturbing the rest of the visible page.
    if let latest = (try? await client.cardEntities(cardIds: [cardId]))?.first {
      if let index = cards.firstIndex(where: { $0.id == cardId }) { cards[index] = latest }
      errorMessage = "这张卡片已在其他位置更新，已重新载入最新内容，请再次操作。"
    } else {
      errorMessage = "这张卡片已发生变化，请刷新后重试。"
    }
  }

  private func updateHistoryAvailability(persist: Bool = true) {
    historyRevision &+= 1
    if persist, let file = historyFile {
      do {
        if undoMutations.isEmpty && redoMutations.isEmpty {
          if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
        } else {
          let data = try JSONEncoder().encode(LocalHistory(undo: undoMutations, redo: redoMutations))
          try data.write(to: file, options: [.atomic, .completeFileProtection])
        }
      } catch { importantNotice = String(localized: "无法保存本机撤销记录，请检查设备剩余空间。") }
    }
    canUndo = !undoMutations.isEmpty
    canRedo = !redoMutations.isEmpty
  }

  private func latestEdit(_ edit: EntityEdit, in stack: [HistoryMutation]) -> EntityEdit? {
    for case let .entity(item) in stack.reversed() where item.id == edit.id && item.project == edit.project && item.board == edit.board { return item }
    return nil
  }

  private func applyHistory(_ mutation: inout HistoryMutation, forward: Bool) async -> Bool {
    let generation = workspaceCacheGeneration
    applyingHistory = true
    defer { applyingHistory = false }
    do {
      switch mutation {
      case .entity(let edit):
        var patch = forward ? edit.after : edit.before
        let creating = !forward && edit.before.count == 1 && edit.before["deletedAt"] != nil && edit.after["deletedAt"] != nil && {
          if case .string? = edit.before["deletedAt"], case .null? = edit.after["deletedAt"] { return true }
          return false
        }()
        if case .string? = patch["deletedAt"] { patch["deletedAt"] = .string(Self.kernelTimestamp()) }
        if edit.board == true {
          if patch["status"] != nil { patch["statusChangedAt"] = .string(Self.kernelTimestamp()) }
          let saved = try await client.patchKanban(freeEdition: !isPro, commandId: newKernelCommandID(), kanbanId: edit.id,
            expectedRecordVersion: edit.version, patch: patch).kanban
          guard generation == workspaceCacheGeneration, let version = saved.recordVersion else { return false }
          edit.version = version
          await reconcileColumn(saved)
          if patch["sort"] != nil { await refreshCardCounts() }
          hierarchyVersion += 1
        } else if edit.project {
          let saved = try await client.patchProject(commandId: newKernelCommandID(), projectId: edit.id,
            expectedRecordVersion: edit.version, patch: patch, freeEdition: !isPro, requireUnused: creating).project
          guard generation == workspaceCacheGeneration, let version = saved.recordVersion else { return false }
          edit.version = version
          if saved.deletedAt != nil || saved.archivedAt != nil {
            projects.removeAll { $0.id == edit.id }
            projectFocusIds.remove(edit.id)
            if selectedProjectId == edit.id {
              selectedProjectId = nil; selectedKanbanId = nil; kanbans = []; cards = []
              loadedProjectId = nil; loadedKanbanId = nil
              if let first = visibleProjects.first { await selectProject(first.id) }
            }
          } else if let i = projects.firstIndex(where: { $0.id == edit.id }) {
            projects[i] = saved
          } else {
            projects.append(saved)
            projects.sort { $0.sort < $1.sort }
          }
        } else {
          let saved = try await client.patchTag(commandId: newKernelCommandID(), tagId: edit.id,
            expectedRecordVersion: edit.version, patch: patch, requireUnused: creating).tag
          guard generation == workspaceCacheGeneration else { return false }
          tagCatalogRevision &+= 1
          edit.version = saved.recordVersion
        }
        guard generation == workspaceCacheGeneration else { return false }
        latestEdit(edit, in: forward ? redoMutations : undoMutations)?.version = edit.version
        publishChanges()
      case .createdTasks(let group):
        let (updated, bindings) = try await client.replayCardGroup(group.patches(restoring: forward), noteRevision: group.noteRevision, boundVersions: group.boundVersions)
        guard generation == workspaceCacheGeneration else { return false }
        let versions = updated.compactMap(\.recordVersion)
        guard versions.count == group.ids.count else { return false }
        group.versions = versions
        group.boundVersions = bindings
        let ids = Set(group.ids + Array((bindings ?? [:]).keys))
        cards.removeAll { ids.contains($0.id) }
        if group.board == selectedKanbanId {
          if group.noteRevision == 1 { await refreshSelectedKanban() }
          else if forward { mergeCreatedRoots(updated) }
        }
        hierarchyVersion += 1
        publishChanges()
        await refreshCardCounts()
        guard generation == workspaceCacheGeneration else { return false }
      case let .habit(id, day, before, after):
        let page = try await client.listHabits(start: day, end: day, statisticsRange: "7d", statisticsEnd: day, habitId: id)
        guard generation == workspaceCacheGeneration,
              let current = page.habits.first(where: { $0.id == id }),
              !lockedFocusProjects.contains(current.projectId ?? "") else { return false }
        let expected = forward ? before : after
        let next = forward ? after : before
        _ = try await client.setHabitCheckin(commandId: newKernelCommandID(), habitId: id,
          date: day, value: next.value, note: next.note, expected: expected)
        guard generation == workspaceCacheGeneration else { return false }
        habitListRevision &+= 1
      case let .column(id, field, project, before, after):
        let expected = forward ? before : after
        let target = forward ? after : before
        let source = field == "projectId" ? expected : project
        guard let board = try await client.listKanbans(projectId: source).kanbans.first(where: { $0.id == id }),
              generation == workspaceCacheGeneration, let version = board.recordVersion, (field == "projectId" ? board.projectId : board.executionMode) == expected
        else { errorMessage = "看板已发生变化，请刷新后重试。"; return false }
        let result = try await client.patchKanban(freeEdition: !isPro, commandId: newKernelCommandID(),
          kanbanId: id, expectedRecordVersion: version, patch: [field: .string(target)])
        guard generation == workspaceCacheGeneration else { return false }
        if let next = result.kanban.recordVersion {
          for stack in [undoMutations, redoMutations] {
            for case .entity(let prior) in stack.reversed() where prior.board == true && prior.id == id {
              prior.version = next
              break
            }
          }
        }
        await reconcileColumn(result.kanban)
        hierarchyVersion += 1
      case let .inheritance(id, rule, field, value, version):
        guard let row = try await client.cardEntities(cardIds: [id]).first,
              generation == workspaceCacheGeneration, row.generatedByRuleId == rule,
              row.lifecycleStatus == .normal, let liveVersion = row.recordVersion, liveVersion >= version,
              row.instanceOverrides?.contains(field) == forward else {
          errorMessage = String(localized: "卡片内容已发生变化，已停止回放，未覆盖新内容。")
          return false
        }
        // Other fields can advance the same instance's version. Only reapply a
        // reset if its explicit value is unchanged. Reminder comparison is in SQL.
        if forward && field != "reminders" {
          let current = try Self.overrideValue(field, card: row, reminders: nil)
          let encoder = JSONEncoder()
          encoder.outputFormatting = [.sortedKeys]
          guard try encoder.encode(current) == encoder.encode(value) else {
            errorMessage = String(localized: "卡片内容已发生变化，已停止回放，未覆盖新内容。")
            return false
          }
        }
        var patch: [String: JSONValue] = forward ? ["restoreInheritance": .string(field)]
          : ["reapplyOverride": .object([field: value])]
        if forward && field == "reminders" { patch["expectedReminders"] = value }
        let saved = try await client.patchCard(commandId: newKernelCommandID(), cardId: id,
          expectedRecordVersion: liveVersion, patch: patch).card
        guard generation == workspaceCacheGeneration, let next = saved.recordVersion else { return false }
        mutation = .inheritance(id: id, rule: rule, field: field, value: value, version: next)
        if let index = cards.firstIndex(where: { $0.id == id }) { cards[index] = saved }
        hierarchyVersion += 1
        publishChanges()
        if field == "reminders" || field == "title" { await reconcileScheduledReminders(for: [id]) }
      case .tagBatch(let changes):
        let current = try await client.cardEntities(cardIds: changes.map(\.id))
        guard generation == workspaceCacheGeneration,
          try await commitTags(changes, rows: current, forward: forward) else { return false }
      case .completion(let changes):
        let current = try await client.cardEntities(cardIds: changes.map(\.id))
        guard generation == workspaceCacheGeneration else { return false }
        var patches: [KernelClient.VersionedCardPatch] = []
        for change in forward ? changes : Array(changes.reversed()) {
          let expected = forward ? change.before : change.after
          guard let row = current.first(where: { $0.id == change.id }), let version = row.recordVersion,
            row.lifecycleStatus == .normal, case .string(let status)? = expected["status"], row.status.rawValue == status
          else { errorMessage = "相关卡片状态已改变，请刷新后重试。"; return false }
          patches.append(.init(cardId: change.id, expectedVersion: version, patch: forward ? change.after : change.before))
        }
        let changed: [BoardCard]
        if current.contains(where: { $0.sourceNoteBlockId != nil }) {
          // The workspace writer mirrors completion into the source document in the same transaction.
          changed = try await client.replayCardGroup(patches, requireLeafTasks: false).0
          guard generation == workspaceCacheGeneration else { return false }
          publishChanges()
        } else {
          changed = try await client.patchCardsAtomically(patches).cards
        }
        for row in changed {
          guard generation == workspaceCacheGeneration else { return false }
          if let index = cards.firstIndex(where: { $0.id == row.id }) { cards[index] = row }
          if row.status == .done { await clearScheduledReminders(cardId: row.id) }
          else if let specs = try? await client.cardReminderSettings(cardId: row.id) {
            _ = await saveReminderSettings(cardId: row.id, title: row.title, specs: specs)
          }
        }
        hierarchyVersion += 1
      case .card(let label, let cardId, let before, let after):
        guard let current = try await client.cardEntities(cardIds: [cardId]).first else { return false }
        guard generation == workspaceCacheGeneration else { return false }
        if case .string(let expected)? = (forward ? before : after)["childMode"], expected != current.childMode {
          errorMessage = "子卡片执行方式已改变，请刷新后重试。"
          return false
        }
        let expectedTimes = forward ? before : after
        guard Self.matchesHistory(current, expected: expectedTimes) else {
          errorMessage = String(localized: "卡片内容已发生变化，已停止回放，未覆盖新内容。")
          return false
        }
        for field in ["availableAt", "dueAt"] {
          guard let expected = expectedTimes[field] else { continue }
          let actual = field == "dueAt" ? current.dueAt : current.availableAt
          switch expected {
          case .string(let value) where actual == value: break
          case .null where actual == nil: break
          default:
            errorMessage = String(localized: "排期已改变，请刷新后重试。")
            return false
          }
        }
        let result = try await client.patchCard(commandId: newKernelCommandID(), cardId: cardId,
          expectedRecordVersion: current.recordVersion ?? 1, patch: forward ? after : before)
        guard generation == workspaceCacheGeneration else { return false }
        if result.card.lifecycleStatus == .deleted || result.card.status == .deleted {
          cards.removeAll { $0.id == cardId }
          await clearScheduledReminders(cardId: cardId)
        } else if let index = cards.firstIndex(where: { $0.id == cardId }) { cards[index] = result.card }
        else if result.card.lifecycleStatus == .normal && result.card.status != .deleted,
                result.card.boardId == selectedKanbanId { cards.insert(result.card, at: 0) }
        if result.card.repeatEnabled {
          // Resuming advances the anchor. Pausing also stamps a fresh Kernel timestamp.
          // Compare the next replay against the actual receipt, not the original clock.
          var persisted = forward ? after : before
          for (key,value) in Self.inversePatch(for: persisted, card: result.card) where key.hasPrefix("repeat") {
            persisted[key] = value
          }
          mutation = .card(label: label, cardId: cardId, before: forward ? before : persisted,
            after: forward ? persisted : after)
          invalidateExecution()
          recurrenceEpoch &+= 1
          await refreshLoadedInstances(of: result.card)
          guard generation == workspaceCacheGeneration else { return false }
        }
        if expectedTimes["lifecycleStatus"] != nil {
          await refreshCardCounts()
          guard generation == workspaceCacheGeneration else { return false }
          if result.card.boardId == selectedKanbanId { await refreshSelectedKanban() }
          publishChanges()
        }
        if result.card.sourceNoteBlockId != nil { publishChanges() }
        if result.card.lifecycleStatus == .normal && (expectedTimes["availableAt"] != nil || expectedTimes["dueAt"] != nil ||
          expectedTimes["status"] != nil || expectedTimes["lifecycleStatus"] != nil) {
          await reconcileScheduledReminders(for: [cardId])
          guard generation == workspaceCacheGeneration else { return false }
        }
        hierarchyVersion += 1
      case .move(_, _, let before, let after):
        let source = forward ? before : after
        guard let current = try await client.cardEntities(cardIds: [source.id]).first,
              generation == workspaceCacheGeneration, current.boardId == source.boardId,
              current.parentId == source.parentId, current.sort == source.sort else {
          errorMessage = String(localized: "卡片位置已发生变化，请刷新后重试。")
          return false
        }
        _ = try await client.reorderCards(commandId: newKernelCommandID(),
          positions: [forward ? after : before])
        hierarchyVersion += 1
        await refreshCardCounts()
        await refreshSelectedKanban()
      }
      guard generation == workspaceCacheGeneration else { return false }
      switch mutation {
      case .column, .move: cardsChanged()
      case .completion, .card:
        // Bound edits also invalidate open note documents in the cases above.
        cardsChanged()
      case .entity, .createdTasks, .habit, .inheritance, .tagBatch: break
      }
      invalidateExecution()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  static func matchesHistory(_ card: BoardCard, expected: [String: JSONValue]) -> Bool {
    let actual = inversePatch(for: expected, card: card)
    for (key, value) in expected {
      switch key {
      case "statusChangedAt", "childMode", "availableAt", "dueAt": continue
      case "addTagIds", "removeTagIds":
        guard case .array(let ids) = value else { return false }
        for raw in ids {
          guard case .string(let id) = raw, card.tagIds.contains(id) == (key == "addTagIds") else { return false }
        }
      default:
        switch (actual[key], value) {
        case (.number(let a)?, .number(let b)) where a == b: break
        case (.array(let a)?, .array(let b)):
          guard a.count == b.count, zip(a,b).allSatisfy({ pair in
            if case .number(let lhs) = pair.0, case .number(let rhs) = pair.1 { return lhs == rhs }
            return false
          }) else { return false }
        case (.string(let a)?, .string(let b)) where a == b: break
        case (.bool(let a)?, .bool(let b)) where a == b: break
        case (.null?, .null): break
        default: return false
        }
      }
    }
    return true
  }

  private static func inversePatch(for patch: [String: JSONValue], card: BoardCard) -> [String: JSONValue] {
    var result: [String: JSONValue] = [:]
    for key in patch.keys {
      switch key {
      case "repeatInterval": result[key] = .number(Double(card.repeatInterval))
      case "repeatUnit": result[key] = .string(card.repeatUnit.rawValue)
      case "repeatStart": result[key] = card.repeatStart.map(JSONValue.string) ?? .null
      case "repeatPolicy": result[key] = card.repeatPolicy.map(JSONValue.string) ?? .null
      case "repeatWeekdays": result[key] = .array(card.repeatWeekdays.map { .number(Double($0)) })
      case "repeatMonthDays": result[key] = .array(card.repeatMonthDays.map { .number(Double($0)) })
      case "repeatDueEnabled": result[key] = .bool(card.repeatDueEnabled)
      case "repeatDueInterval": result[key] = .number(Double(card.repeatDueInterval))
      case "repeatDueUnit": result[key] = .string(card.repeatDueUnit.rawValue)
      case "repeatAutoAbandonEnabled": result[key] = .bool(card.repeatAutoAbandonEnabled)
      case "repeatAutoAbandonAfter": result[key] = .number(Double(card.repeatAutoAbandonAfter))
      case "repeatPaused": result[key] = .bool(card.repeatPaused)
      case "repeatPausedAt": result[key] = card.repeatPausedAt.map(JSONValue.string) ?? .null
      case "statusBeforeDelete": result[key] = card.statusBeforeDelete.map(JSONValue.string) ?? .null
      case "titleAutoGenerated": result[key] = .bool(card.titleAutoGenerated)
      case "title": result[key] = .string(card.title)
      case "content": result[key] = .string(card.content)
      case "flagged": result[key] = .bool(card.flagged)
      case "addTagIds": result["removeTagIds"] = patch[key]
      case "removeTagIds": result["addTagIds"] = patch[key]
      case "lifecycleStatus": result[key] = .string((card.lifecycleStatus ?? .normal).rawValue)
      case "cardType": result[key] = .string((card.cardType ?? .task).rawValue)
      case "kind": result[key] = .string(card.kind)
      case "isDirectory": result[key] = .bool(card.isDirectory)
      case "availableAt": result[key] = card.availableAt.map(JSONValue.string) ?? .null
      case "dueAt": result[key] = card.dueAt.map(JSONValue.string) ?? .null
      case "triggerAt": result[key] = card.triggerAt.map(JSONValue.string) ?? .null
      case "status": result[key] = .string(card.status.rawValue)
      case "executionStatus": result[key] = .string((card.executionStatus ?? .inProgress).rawValue)
      case "statusChangedAt": result[key] = card.statusChangedAt.map(JSONValue.string) ?? .null
      default: break
      }
    }
    return result
  }

  public func loadSystemInboxPage(cursor: CardPageCursor? = nil, limit: Int64 = 40, statuses: [String] = IOSPageStatusDefaults.active) async -> CardPage? {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.loadSystemInboxPage", uiStart) }
    do {
      return try await client.listRootCards(request: CardPageRequest(independentChildren: true, kanbanId: "__yishankanban_inbox__",
        cursor: cursor, limit: limit, statuses: statuses,
        cardTypes: ["task", "directory", "recurrence_rule", "note"], now: Self.kernelTimestamp()))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadImportantPage(cursor: GlobalCardPageCursor? = nil,
                                limit: Int64 = 40, projectIds: [String] = [],
                                statuses: [String] = IOSPageStatusDefaults.active,
                                mergeRepeats: Bool = false) async -> GlobalCardPage? {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.loadImportantPage", uiStart) }
    do {
      return try await client.listImportantCards(request: ImportantCardQuery(projectIds: scopedProjectIds(projectIds),
        statuses: statuses, mergeRepeats: mergeRepeats,
        now: Self.kernelTimestamp(), cursor: cursor, limit: limit))
    } catch is CancellationError { return nil } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  struct TodayResult {
    let preferences: IOSNowPreferences
    let suggestions: TodaySuggestions
    let page: NowCardPage
  }

  func resolveToday(day: String, rotate: Bool = false, skip: String? = nil,
                    undo: String? = nil, reset: Bool = false) async -> TodayResult? {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.resolveToday", uiStart) }
    let generation = workspaceCacheGeneration
    func active() -> Bool { generation == workspaceCacheGeneration && !Task.isCancelled }
    do {
      guard var preferences = await loadNowPreferences(), active() else { return nil }
      if preferences.date != day {
        preferences.date = day
        preferences.cardIds = []
      }
      let now = Date()
      preferences.skippedUntil = preferences.skippedUntil.filter {
        Self.parseKernelDate($0.value).map { $0 > now } ?? false
      }
      let clock = ISO8601DateFormatter()
      clock.timeZone = .current
      let action: NowAction?
      if reset { action = NowAction(kind: "reset", cardId: "") }
      else if let undo { action = NowAction(kind: "undo", cardId: undo) }
      else if let skip { action = NowAction(kind: "skip", cardId: skip) }
      else { action = nil }
      // A batch action mutates device-local history. Never replay it after a refresh.
      let page = try await client.listNowCards(request: NowCardQuery(projectIds: scopedProjectIds([]),
        now: clock.string(from: now), focusCardId: focusState?.targetType == "card" ? focusState?.cardId : nil,
        todayCardIds: preferences.cardIds, skippedCardIds: Array(preferences.skippedUntil.keys),
        smartVisible: true, rotate: rotate, batchAction: action, limit: 36))
      guard active() else { return nil }
      let batch = TodaySuggestions(ids: page.smartIds ?? [], hasSkips: page.hasBatchSkips == true,
        undo: page.hasBatchSkips == true ? skip : nil)
      return TodayResult(preferences: preferences, suggestions: batch, page: page)
    } catch {
      if active() && !(error is CancellationError) { errorMessage = Self.safeMessage(for: error) }
      return nil
    }
  }

  func notifyTodayLimit() { importantNotice = "今天已选满 100 条任务，请先移出一条。" }

  func todaySuggestionsKey() -> String {
    "yishankanban.local.today." + (activeWorkspaceId ?? workspacePreferenceKey)
  }

  private func refreshCardCounts() async {
    guard let project = selectedProjectId else { return }
    let workspace = activeWorkspaceId
    guard let shells = try? await client.listKanbans(projectId: project).kanbans,
          project == selectedProjectId, workspace == activeWorkspaceId else { return }
    kanbans = shells
  }

  public func loadNowPreferences() async -> IOSNowPreferences? {
    let generation = workspaceCacheGeneration
    do {
      let value = try await client.loadAppState(key: "page_filter_settings")
      return IOSNowPreferences(date: value.stringValue(for: "nowTodayDate"),
        cardIds: Array(value.stringArrayValue(for: "nowTodayCardIds").prefix(100)),
        skippedUntil: value.stringDictionaryValue(for: "nowSkippedUntil"))
    } catch {
      if generation == workspaceCacheGeneration && !Task.isCancelled { errorMessage = Self.safeMessage(for: error) }
      return nil
    }
  }

  enum TodayEdit: Sendable {
    case add(String), remove(String), reorder(before: [String], after: [String])
    case skip(String, until: String), resetSkips
  }

  func editToday(_ edit: TodayEdit, day: String) async -> Bool {
    let generation = workspaceCacheGeneration
    let key = "page_filter_settings"
    do {
      for _ in 0..<3 {
        let current = try await client.loadAppState(key: key)
        guard generation == workspaceCacheGeneration, !Task.isCancelled else { return false }
        var patch: [String: JSONValue] = [:]
        switch edit {
        case .skip(let id, let until):
          var skips = current.stringDictionaryValue(for: "nowSkippedUntil").filter {
            Self.parseKernelDate($0.value).map { $0 > Date() } ?? false
          }
          skips[id] = until
          guard skips.count <= 1000 else {
            importantNotice = String(localized: "跳过名单已满，请先重置跳过。")
            return false
          }
          patch["nowSkippedUntil"] = .object(skips.mapValues(JSONValue.string))
        case .resetSkips:
          patch["nowSkippedUntil"] = .object([:])
        case .add, .remove, .reorder:
          let sameDay = current.stringValue(for: "nowTodayDate") == day
          var ids = sameDay ? current.stringArrayValue(for: "nowTodayCardIds") : []
          switch edit {
          case .add(let id):
            if ids.contains(id) { return true }
            guard ids.count < 100 else { notifyTodayLimit(); return false }
            ids.append(id)
          case .remove(let id):
            guard ids.contains(id) else { return true }
            ids.removeAll { $0 == id }
          case .reorder(let before, let after):
            let visible = Set(before)
            guard visible.count == before.count, before.count == after.count, Set(after) == visible,
                  ids.filter({ visible.contains($0) }) == before else {
              importantNotice = "今天的任务顺序已变化，请重新排序。"
              return false
            }
            var iterator = after.makeIterator()
            ids = ids.map { visible.contains($0) ? (iterator.next() ?? $0) : $0 }
          default: return false
          }
          patch["nowTodayDate"] = .string(day)
          patch["nowTodayCardIds"] = .array(ids.map(JSONValue.string))
        }
        let expected = Dictionary(uniqueKeysWithValues: patch.keys.map { ($0, current[$0] ?? .null) })
        let applied = try await client.patchAppState(key: key, patch: patch, expected: expected)
        guard generation == workspaceCacheGeneration else { return false }
        if !applied { continue }
        if let onLocalMutation { Task { await onLocalMutation() } }
        return true
      }
      importantNotice = "今天的任务正在同步，请稍后重试。"
    } catch {
      if generation == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) }
    }
    return false
  }

  func moveInTagView(_ card: BoardCard, config: IOSProjectTagView, targets: [String?]) async -> Bool {
    let workspace = todaySuggestionsKey()
    do {
      guard let card = await loadAuthoritativeCard(card.id), workspace == todaySuggestionsKey() else { return false }
      let tags = try await client.listTags().filter { $0.deletedAt == nil }
      let active = Set(tags.map(\.id))
      guard workspace == todaySuggestionsKey(), config.categoryTagIds.allSatisfy(active.contains) else { return false }
      let change = try await client.planTagMove(categories: config.categoryTagIds, targets: targets,
        current: card.tagIds, tags: tags, mappings: config.statusMappings ?? [:])
      guard workspace == todaySuggestionsKey(), !change.add.isEmpty || !change.remove.isEmpty else { return false }
      let next = card.tagIds.filter { !change.remove.contains($0) } + change.add
      return await updateCard(card.id, title: card.title, content: card.content,
        status: change.status.flatMap(CardStatus.init(rawValue:)) ?? card.status,
        flagged: card.flagged, tagIds: next, sourceCard: card)
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  @Published private(set) var savedTagFilters: [SavedTagFilter] = []

  @discardableResult
  func storeTagFilters(_ filters: [SavedTagFilter]) -> Bool {
    guard !workspacePreferenceKey.isEmpty, let data = try? JSONEncoder().encode(filters) else { return false }
    let names = filters.map { $0.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
    guard !names.contains(""), Set(names).count == filters.count else {
      errorMessage = "请使用不重复的筛选名称。"
      return false
    }
    UserDefaults.standard.set(data, forKey: preferenceKey("tagFilters"))
    savedTagFilters = filters
    return true
  }

  func tagUsage(tree: IOSTagTree, projects: [String], statuses: [String]) async throws -> [String:[Int64]] {
    let page = try await client.listTagCards(request: TagCardQuery(tagIds: [],
      projectIds: scopedProjectIds(projects), tagGroups: nil, includeTagSetCounts: true, taggedOnly: true,
      untagged: false, excludedTagGroups: nil, statuses: statuses, matchAll: false,
      now: Self.kernelTimestamp(), cursor: nil, limit: 1))
    try Task.checkCancellation()
    return tree.usage(page.tagSetCounts ?? [])
  }

  @Published private(set) var pinnedTags = Set<String>()
  @Published private(set) var recentTags: [String] = []
  func pinTag(_ id: String) {
    if !pinnedTags.insert(id).inserted { pinnedTags.remove(id) }
    UserDefaults.standard.set(Array(pinnedTags), forKey: preferenceKey("pinnedTags"))
  }
  func usedTag(_ id: String) {
    recentTags = Array(([id] + recentTags.filter { $0 != id }).prefix(6))
    UserDefaults.standard.set(recentTags, forKey: preferenceKey("recentTags"))
  }
  func tagColor(_ id: String) -> String {
    let value = tagPreferences[id] ?? ""
    return String((value.hasPrefix("#") ? value : tagPreferences[tagTree.roots[id] ?? id] ?? "#168578").prefix(7))
  }
  func tagMergeImpact(_ source: Tag, into target: Tag) async throws -> DeletionImpact {
    try await client.deletionImpact(type: "tag", id: source.id, mergeInto: target.id)
  }

  func changeTag(_ source: Tag, destination: Tag?, descendants: [String], approval: String? = nil) async -> Bool {
    let generation = workspaceCacheGeneration
    do {
      var patch: [String:JSONValue] = ["sourceTitle": .string(source.title)]
      if let destination {
        patch["mergeInto"] = .string(destination.id)
        if let approval { patch["mergeApproval"] = .string(approval) }
        patch["targetTitle"] = .string(destination.title)
      } else {
        patch["deleteBranch"] = .string(String(decoding: try JSONEncoder().encode(descendants), as: UTF8.self))
      }
      _ = try await client.patchTag(commandId: newKernelCommandID(), tagId: source.id, expectedRecordVersion: source.recordVersion, patch: patch)
      guard generation == workspaceCacheGeneration else { return false }
      tagCatalogRevision &+= 1
      await refreshCardTagTitles()
      hierarchyVersion += 1
      cardsChanged()
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = "标签或关联卡片已变化，请刷新后重试。"; return false }
  }
  func switchTag(_ card: BoardCard, from: String, to: String) async -> Bool {
    guard card.tagIds.contains(from), tagTree.roots[to] != nil else { return false }
    let ids = tagTree.adding(to, to: Set(card.tagIds).subtracting([from]), preferences: tagPreferences)
    let edit = TagChange(id: card.id, before: card.tagIds, after: ids.sorted())
    do {
      guard try await commitTags([edit], rows: [card], forward: true) else { return false }
      registerHistory(.tagBatch([edit]))
      usedTag(to)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = "卡片已变化，请刷新后重试。"; return false }
  }

  @Published private(set) var collapsedTags = Set<String>()

  func toggleTagBranch(_ id: String) {
    guard !workspacePreferenceKey.isEmpty else { return }
    if collapsedTags.contains(id) { collapsedTags.remove(id) } else { collapsedTags.insert(id) }
    UserDefaults.standard.set(collapsedTags.sorted(), forKey: preferenceKey("collapsedTags"))
  }

  private struct TagChange: Codable {
    let id: String
    let before: [String]
    let after: [String]
  }

  private func commitTags(_ edits: [TagChange], rows: [BoardCard], forward: Bool) async throws -> Bool {
    let generation = workspaceCacheGeneration
    var patches: [KernelClient.VersionedCardPatch] = []
    for edit in edits {
      let from = forward ? edit.before : edit.after
      guard let row = rows.first(where: { $0.id == edit.id }), let version = row.recordVersion,
        row.lifecycleStatus == .normal, Set(row.tagIds) == Set(from) else {
        errorMessage = "卡片标签已变化，请刷新后重试。"
        return false
      }
      var patch: [String:JSONValue] = [:]
      Self.applyTagChanges(from: from, to: forward ? edit.after : edit.before, patch: &patch)
      patches.append(.init(cardId: edit.id, expectedVersion: version, patch: patch))
    }
    let updated = try await client.replayCardGroup(patches, requireLeafTasks: false).0
    guard generation == workspaceCacheGeneration else { return false }
    for row in updated {
      if let i = cards.firstIndex(where: { $0.id == row.id }) { cards[i] = row }
    }
    hierarchyVersion += 1
    cardsChanged()
    return true
  }

  private func tagChanges(_ rows: [BoardCard], value: String, mode: String) -> [TagChange] {
    let tree = tagTree
    guard mode == "clear" || tree.roots[value] != nil else { return [] }
    return rows.compactMap { row -> TagChange? in
      var ids = Set(row.tagIds)
      switch mode {
      case "add": ids = tree.adding(value, to: ids, preferences: tagPreferences)
      case "remove": ids.remove(value)
      case "category": ids = tree.replacing(ids, with: value, categoryOnly: true)
      case "replace": ids = tree.replacing(ids, with: value)
      case "clear": ids = tree.replacing(ids, with: nil)
      default: return nil
      }
      return ids == Set(row.tagIds) ? nil : TagChange(id: row.id, before: row.tagIds, after: ids.sorted())
    }
  }

  func tagChangeCount(_ rows: [BoardCard], value: String, mode: String) -> Int {
    tagChanges(rows, value: value, mode: mode).count
  }

  func addDroppedTag(_ id: String, to card: BoardCard) async -> Bool {
    guard tagTree.roots[id] != nil, await editTags([card], value: id, mode: "add") else { return false }
    usedTag(id)
    return true
  }

  func editTags(_ rows: [BoardCard], value: String, mode: String) async -> Bool {
    let edits = tagChanges(rows, value: value, mode: mode)
    if edits.isEmpty { return true }
    do {
      guard try await commitTags(edits, rows: rows, forward: true) else { return false }
      registerHistory(.tagBatch(edits))
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  @Published private(set) var tagTree = IOSTagTree([])
  @Published private(set) var tagPreferences: [String:String] = [:]
  func setTagPreference(_ id: String, value: String) async -> Bool {
    let generation = workspaceCacheGeneration
    do {
      guard try await client.patchAppState(key: "tag_preferences", patch: [id:.string(value)]),
        generation == workspaceCacheGeneration else { return false }
      tagPreferences[id] = value
      tagCatalogRevision &+= 1
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  @Published private(set) var cardTagTitles: [String: String] = [:]
  @Published private(set) var tagCatalogRevision: UInt64 = 0

  nonisolated static func visibleTagTitles(_ tags: [Tag]) -> [String: String] {
    var titles: [String: String] = [:]
    for tag in tags where tag.deletedAt == nil { titles[tag.id] = tag.title }
    return titles
  }

  func refreshCardTagTitles() async {
    let generation = workspaceCacheGeneration
    let revision = tagCatalogRevision
    do {
      let tags = try await client.listTags()
      guard !Task.isCancelled, generation == workspaceCacheGeneration, revision == tagCatalogRevision else { return }
      let settings = try await client.loadAppState(key: "tag_preferences")
      guard !Task.isCancelled, generation == workspaceCacheGeneration, revision == tagCatalogRevision else { return }
      tagPreferences = settings.compactMapValues { if case .string(let value) = $0 { return value }; return nil }
      tagTree = IOSTagTree(tags)
      let titles = Self.visibleTagTitles(tags)
      if titles != cardTagTitles { cardTagTitles = titles }
    } catch {
      if !Task.isCancelled && generation == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) }
    }
  }

  public func loadTags() async -> [Tag] {
    let generation = workspaceCacheGeneration
    do {
      let tags = try await client.listTags()
      guard generation == workspaceCacheGeneration, !Task.isCancelled else { return [] }
      let titles = Self.visibleTagTitles(tags)
      if titles != cardTagTitles { cardTagTitles = titles }
      return IOSTagTree(tags).rows
    }
    catch { errorMessage = Self.safeMessage(for: error); return [] }
  }

  private func validTagName(_ title: String, parent: String?, id: String) -> Bool {
    if tagTree.rows.contains(where: { $0.id != id && $0.parentId == parent && $0.title.trimmingCharacters(in: .whitespacesAndNewlines).caseInsensitiveCompare(title) == .orderedSame }) {
      errorMessage = "同级标签已存在，请换个名称。"
      return false
    }
    return !title.isEmpty
  }

  public func createTag(title: String, parentId: String?, sort: Double, id: String = UUID().uuidString.lowercased()) async -> Bool {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return false }
    guard validTagName(value, parent: parentId, id: id) else { return false }
    let now = Self.kernelTimestamp()
    let tag = Tag(id: id, title: value, titleAutoGenerated: false,
      parentId: parentId, sort: sort, createdAt: now, updatedAt: now, deletedAt: nil,
      recordVersion: 1, syncRevision: 0)
    do {
      let generation = workspaceCacheGeneration
      let saved = try await client.createTag(commandId: newKernelCommandID(), tag: tag).tag
      guard generation == workspaceCacheGeneration else { return false }
      tagCatalogRevision &+= 1
      if let parentId, collapsedTags.contains(parentId) { toggleTagBranch(parentId) }
      registerHistory(.entity(EntityEdit(false, tag.id, "创建标签", saved.recordVersion,
        ["deletedAt": .string(now)], ["deletedAt": .null])))
      if generation == workspaceCacheGeneration { cardsChanged() }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  nonisolated static func tagBranch(_ id: String, tags: [Tag]) -> Set<String> {
    let children = Dictionary(grouping: tags.filter { $0.deletedAt == nil }, by: { $0.parentId })
    var seen = Set<String>(), stack = [id]
    while let next = stack.popLast() {
      guard seen.insert(next).inserted else { continue }
      stack += children[next]?.map(\.id) ?? []
    }
    return seen
  }

  func moveTag(_ tag: Tag, beside target: Tag, placement: String) async -> Bool {
    guard tag.id != target.id else { return false }
    guard validTagName(tag.title, parent: placement == "inside" ? target.id : target.parentId, id: tag.id) else { return false }
    do {
      let generation = workspaceCacheGeneration
      let saved = try await client.patchTag(commandId: newKernelCommandID(), tagId: tag.id,
        expectedRecordVersion: tag.recordVersion,
        patch: ["moveTargetId": .string(target.id), "movePlacement": .string(placement)]).tag
      guard generation == workspaceCacheGeneration else { return false }
      if placement == "inside", collapsedTags.contains(target.id) { toggleTagBranch(target.id) }
      guard saved.recordVersion != tag.recordVersion else { return true }
      func position(_ row: Tag) -> [String: JSONValue] {
        ["parentId": row.parentId.map(JSONValue.string) ?? .null, "sort": .number(row.sort)]
      }
      tagCatalogRevision &+= 1
      registerHistory(.entity(EntityEdit(false, tag.id, "移动标签", saved.recordVersion, position(tag), position(saved))))
      if generation == workspaceCacheGeneration { cardsChanged() }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = "无法移动标签，请检查层级或刷新后重试。"; return false }
  }

  public func renameTag(_ tag: Tag, title: String) async -> Bool {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return false }
    guard validTagName(value, parent: tag.parentId, id: tag.id) else { return false }
    do {
      let generation = workspaceCacheGeneration
      let patch: [String: JSONValue] = ["title": .string(value), "titleAutoGenerated": .bool(false)]
      let saved = try await client.patchTag(commandId: newKernelCommandID(), tagId: tag.id,
        expectedRecordVersion: tag.recordVersion, patch: patch).tag
      guard generation == workspaceCacheGeneration else { return false }
      if saved.recordVersion > tag.recordVersion {
        tagCatalogRevision &+= 1
        registerHistory(.entity(EntityEdit(false, tag.id, "重命名标签", saved.recordVersion,
          ["title": .string(tag.title), "titleAutoGenerated": .bool(tag.titleAutoGenerated)], patch)))
      }
      if generation == workspaceCacheGeneration { cardsChanged() }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func deleteTag(_ tag: Tag) async -> Bool {
    do {
      let generation = workspaceCacheGeneration
      let patch: [String: JSONValue] = ["deletedAt": .string(Self.kernelTimestamp())]
      let saved = try await client.patchTag(commandId: newKernelCommandID(), tagId: tag.id,
        expectedRecordVersion: tag.recordVersion, patch: patch).tag
      guard generation == workspaceCacheGeneration else { return false }
      tagCatalogRevision &+= 1
      registerHistory(.entity(EntityEdit(false, tag.id, "删除标签", saved.recordVersion, ["deletedAt": .null], patch)))
      if generation == workspaceCacheGeneration { cardsChanged() }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func loadTagCards(tagId: String, mode: String = "any", extra: [String] = [], descendants: Bool = true, projectId: String? = nil, projectIds: [String] = [],
                           statuses: [String] = ["waiting", "staged", "in_progress", "done", "abandoned"],
                           cursor: GlobalCardPageCursor? = nil,
                           limit: Int64 = 60) async -> GlobalCardPage? {
    do {
      let all = try await client.listTags()
      let live = Set(all.filter { $0.deletedAt == nil }.map(\.id))
      guard ["any","all","exclude"].contains(mode), Set([tagId] + extra).isSubset(of: live) else {
        errorMessage = "标签已失效，请重新选择。"
        return nil
      }
      let groups = ([tagId] + extra).map { descendants ? Self.tagBranch($0, tags: all).sorted() : [$0] }
      let excluded = mode == "exclude" ? groups : []
      let request = TagCardQuery(tagIds: mode == "any" ? groups.flatMap { $0 } : [],
        projectIds: scopedProjectIds(projectId.map { [$0] } ?? projectIds), tagGroups: mode == "all" ? groups : [], includeTagSetCounts: nil, taggedOnly: true, untagged: false, excludedTagGroups: excluded,
        statuses: statuses, matchAll: false,
        now: Self.kernelTimestamp(), cursor: cursor, limit: limit)
      let result = try await client.listTagCards(request: request)
      guard cursor == nil else { return result }
      var total = Int64(result.cards.count)
      if result.nextCursor != nil {
        try Task.checkCancellation()
        total = (try? await client.countTagCards(request: request)) ?? 0
      }
      return GlobalCardPage(cards: result.cards, boards: result.boards, total: total,
        nextCursor: result.nextCursor, statusCounts: result.statusCounts, tagSetCounts: result.tagSetCounts,
        calendarTriggerRuns: result.calendarTriggerRuns, calendarSlotCounts: result.calendarSlotCounts,
        calendarDayCounts: result.calendarDayCounts)
    } catch is CancellationError { return nil
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadTagCombinationCards(tagGroups: [[String]], excludedTagGroups: [[String]],
                                      projectId: String,
                                      statuses: [String], cursor: GlobalCardPageCursor? = nil,
                                      limit: Int64 = 60) async -> GlobalCardPage? {
    guard !tagGroups.isEmpty || !excludedTagGroups.isEmpty else { return nil }
    do {
      return try await client.listTagCards(request: TagCardQuery(tagIds: [],
        projectIds: [projectId], tagGroups: tagGroups, includeTagSetCounts: nil, taggedOnly: nil, untagged: nil, excludedTagGroups: excludedTagGroups,
        statuses: statuses, matchAll: false,
        now: Self.kernelTimestamp(), cursor: cursor, limit: limit))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  #if YISHAN_LIVE_TIMING
  @Published var liveTiming = false
  #endif
  @Published var planningMode: PlanningListMode = .today {
    didSet {
      #if YISHAN_LIVE_TIMING
      if liveTiming { return }
      #endif
      guard !workspacePreferenceKey.isEmpty else { return }
      UserDefaults.standard.set(planningMode.rawValue, forKey: planningKey(.today) + ".mode")
    }
  }

  func planningKey(_ mode: PlanningListMode) -> String {
    mode.filterKey(workspace: activeWorkspaceId ?? workspacePreferenceKey)
  }

  func forecast(_ cards: [BoardCard], interval: DateInterval, mode: PlanningListMode) async -> KernelClient.CalendarForecast? {
    let ids = cards.filter { $0.repeatEnabled && !$0.repeatPaused && $0.status == .inProgress }.map(\.id)
    guard !ids.isEmpty else { return nil }
    do {
      return try await client.calendarPreviews(ruleIds: ids, from: CalendarPlanning.boundary(interval.start),
        until: CalendarPlanning.boundary(interval.end), mode: mode.rawValue)
    } catch {
      if !Task.isCancelled { importantNotice = String(localized: "重复任务预览加载失败，请刷新重试。") }
      return nil
    }
  }

  public func loadCalendarPage(from start: Date, to end: Date, unscheduled: Bool = false, excludeRepeats: Bool = false,
                               monthPreview: Bool = false, detailDay: String? = nil, backlogSearch: String? = nil,
                               projectIds: [String] = [],
                               statuses: [String] = IOSPageStatusDefaults.calendar,
                               flaggedOnly: Bool = false,
                               cursor: GlobalCardPageCursor? = nil,
                               limit: Int64 = 60) async -> GlobalCardPage? {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.loadCalendarPage", uiStart) }
    do {
      return try await client.listCalendarCards(request: CalendarCardQuery(projectIds: calendarProjectIds(projectIds),
        statuses: statuses, flaggedOnly: flaggedOnly, now: Self.kernelTimestamp(),
        unscheduled: unscheduled, backlogSearch: unscheduled ? backlogSearch : nil, excludeRepeats: excludeRepeats,
        slotMode: monthPreview || detailDay != nil ? "month" : nil,
        slotLimit: monthPreview ? 2 : nil, detailSlot: detailDay,
        rangeStart: CalendarPlanning.boundary(start), rangeEnd: CalendarPlanning.boundary(end.addingTimeInterval(-0.001)),
        cursor: cursor, limit: limit))
    } catch is CancellationError { return nil } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  func calendarCreationKanban(projectIds: [String], selected: String? = nil) async -> String? {
    guard let id = CalendarPlanning.destination(projectIds: projectIds, selected: selected) else { return nil }
    if projectIds.isEmpty { return id }
    guard let project = selected ?? projectIds.first else { return nil }
    do {
      let shells = try await client.listKanbans(projectId: project).kanbans
      guard shells.contains(where: { $0.id == id && $0.projectId == project && $0.status == "active" }) else {
        errorMessage = Locale.current.language.languageCode?.identifier == "zh"
          ? "项目收件箱不可用，请刷新项目后重试。" : "The project inbox is unavailable. Refresh projects and try again."
        return nil
      }
      return id
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return nil
    }
  }

  public func loadSchedulePage(anchor: Date = Date(), projectIds: [String] = [],
                               statuses: [String] = IOSPageStatusDefaults.schedule,
                               flaggedOnly: Bool = false, mergeRepeats: Bool = false,
                               cursor: GlobalCardPageCursor? = nil,
                               limit: Int64 = 60) async -> GlobalCardPage? {
    do {
      return try await client.listScheduleCards(request: ScheduleCardQuery(projectIds: scopedProjectIds(projectIds),
        statuses: statuses, flaggedOnly: flaggedOnly, mergeRepeats: mergeRepeats,
        now: Self.kernelTimestamp(), anchorDate: Self.dayString(anchor), cursor: cursor, limit: limit))
    } catch is CancellationError { return nil } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadOverduePage(dueFrom: Date? = nil, dueThrough: Date? = nil, projectIds: [String] = [],
                              statuses: [String] = IOSPageStatusDefaults.active,
                              flaggedOnly: Bool = false, mergeRepeats: Bool = false,
                              cursor: GlobalCardPageCursor? = nil,
                              limit: Int64 = 60) async -> GlobalCardPage? {
    do {
      return try await client.listOverdueCards(request: OverdueCardQuery(projectIds: scopedProjectIds(projectIds),
        statuses: statuses, flaggedOnly: flaggedOnly, mergeRepeats: mergeRepeats,
        now: Self.kernelTimestamp(), dueFrom: dueFrom.map(Self.dayString), dueThrough: dueThrough.map(Self.dayString), cursor: cursor, limit: limit))
    } catch is CancellationError { return nil } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  var habitDisplayKey: String { "yishankanban.ios.habits." + (activeWorkspaceId ?? workspacePreferenceKey) }

  public func loadHabits(statisticsRange: IOSHabitStatisticsRange = .all,
                         statisticsEnd: Date = Date(), checkinAnchor: Date? = nil,
                         monthly: Bool = false, monday: Bool = false) async -> HabitPage? {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.loadHabits", uiStart) }
    if let checkinAnchor {
      let days = HabitDay.period(checkinAnchor, monthly: monthly, monday: monday)
      guard let first = days.first, let last = days.last else { return nil }
      do {
        return try await client.listHabits(start: first.id, end: last.id,
          statisticsRange: statisticsRange.rawValue, statisticsEnd: Self.dayString(statisticsEnd))
      } catch { errorMessage = Self.safeMessage(for: error); return nil }
    }
    let calendar = Calendar.current
    let start = calendar.date(byAdding: .day, value: -30, to: Date()) ?? Date()
    let end = calendar.date(byAdding: .day, value: 1, to: Date()) ?? Date()
    do {
      return try await client.listHabits(start: Self.dayString(start), end: Self.dayString(end),
        statisticsRange: statisticsRange.rawValue, statisticsEnd: Self.dayString(statisticsEnd))
    }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadWorkspaceSummary() async -> WorkspaceSummary? {
    do { return try await client.workspaceSummary() }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func descendantStatistics(_ id: String) async throws -> HierarchyStatistics? {
    try await client.hierarchyStatistics(cardIds: [id], now: Self.kernelTimestamp())[id]
  }

  func latestFreeFocus() async -> KernelClient.UnassignedFocus? {
    let generation = workspaceCacheGeneration
    let latest = try? await client.latestUnassignedFocus()
    return generation == workspaceCacheGeneration && !Task.isCancelled ? latest : nil
  }

  public func assignFocus(recordId: String, projectId: String) async {
    guard projects.contains(where: { $0.id == projectId }) else { return }
    let generation = workspaceCacheGeneration
    do {
      try await client.assignFocus(recordId: recordId, projectId: projectId)
      guard generation == workspaceCacheGeneration else { return }
      cardsChanged()
      await onLocalMutation?()
    } catch { if generation == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) } }
  }

  public func loadProjectStatistics(projectId: String) async -> IOSProjectStatistics? {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.loadProjectStatistics", uiStart) }
    guard projects.contains(where: { $0.id == projectId }) else { return nil }
    do {
      try Task.checkCancellation()
      let totals = try await client.projectFocusTotals(projectId)
      try Task.checkCancellation()
      let page = try await client.listProjectStatusCards(request: ProjectStatusCardQuery(projectId: projectId,
        now: Self.kernelTimestamp(), mergeWaitingRepeats: false, includeTagSetCounts: nil, statuses: Self.visibleStatuses,
        cardTypes: ["task"], cursor: nil, limit: 1))
      let counts = page.statusCounts ?? StatusCounts(waiting: 0, staged: 0, in_progress: 0, done: 0, abandoned: 0)
      let now = Date()
      var calendar = Calendar(identifier: .gregorian)
      calendar.firstWeekday = 2
      guard let week = calendar.dateInterval(of: .weekOfYear, for: now)?.start,
            let month = calendar.dateInterval(of: .month, for: now)?.start,
            let year = calendar.dateInterval(of: .year, for: now)?.start else { return nil }
      try Task.checkCancellation()
      let tasks = try await client.taskStatistics(projectId: projectId, now: Self.kernelTimestamp(now),
        start: Self.kernelTimestamp(calendar.startOfDay(for: now)), week: Self.kernelTimestamp(week),
        month: Self.kernelTimestamp(month), year: Self.kernelTimestamp(year))
      let day = DateFormatter()
      day.locale = Locale(identifier: "en_US_POSIX")
      day.calendar = calendar
      day.timeZone = calendar.timeZone
      day.dateFormat = "yyyy-MM-dd"
      try Task.checkCancellation()
      let habits = try await client.habitStatistics(projectId: projectId, today: day.string(from: now),
        week: day.string(from: week), month: day.string(from: month), year: day.string(from: year))
      try Task.checkCancellation()
      let shells = try await client.listKanbans(projectId: projectId).kanbans
      var boards: [(title: String, totals: KanbanStatistics)] = []
      for start in stride(from: 0, to: shells.count, by: 500) {
        try Task.checkCancellation()
        let group = shells[start..<min(start + 500, shells.count)]
        let statistics = try await client.kanbanStatistics(kanbanIds: group.map(\.id))
        for shell in group {
          if let totals = statistics[shell.id] { boards.append((shell.displayTitle, totals)) }
        }
      }
      let latest = try await client.latestUnassignedFocus()
      return IOSProjectStatistics(unassigned: latest, tasks: tasks, habits: habits, boards: boards,
        statusCounts: counts, focusMinutes: totals.totalMinutes, sessions: totals.totalSessions)
    } catch is CancellationError { return nil } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadProjectStatusCards(projectId: String,
                                     statuses: [String] = ["waiting", "staged", "in_progress", "done", "abandoned"],
                                     mergeWaitingRepeats: Bool = false,
                                     cursor: GlobalCardPageCursor? = nil,
                                     limit: Int64 = 60) async -> GlobalCardPage? {
    do {
      return try await client.listProjectStatusCards(request: ProjectStatusCardQuery(
        projectId: projectId, now: Self.kernelTimestamp(), mergeWaitingRepeats: mergeWaitingRepeats, includeTagSetCounts: nil,
        statuses: statuses,
        cardTypes: ["task"], cursor: cursor, limit: limit))
    } catch is CancellationError { return nil } catch {
      errorMessage = Self.safeMessage(for: error)
      return nil
    }
  }

  public func noteDestination(projectId: String, page: GlobalCardPage?) -> String? {
    let boards = (page?.boards ?? kanbans).filter { $0.projectId == projectId }
    return boards.first(where: { $0.id == "__yishankanban_project_inbox__:\(projectId)" })?.id
      ?? boards.first?.id
  }

  func noteSiblingPage(of entry: BoardCard, cursor: CardPageCursor?) async throws -> CardPage {
    try await noteOutlinePage(boardId: entry.boardId, parentId: entry.parentId, cursor: cursor)
  }

  func noteOutlinePage(boardId: String, parentId: String?, cursor: CardPageCursor?) async throws -> CardPage {
    let types = ["note", "directory"]
    if let parent = parentId {
      return try await client.listChildCards(cardId: parent, cursor: cursor, limit: 100,
        statuses: Self.visibleStatuses, cardTypes: types, now: Self.kernelTimestamp())
    }
    return try await client.listRootCards(request: CardPageRequest(independentChildren: false, kanbanId: boardId,
      cursor: cursor, limit: 100, statuses: Self.visibleStatuses, cardTypes: types, now: Self.kernelTimestamp()))
  }

  public func loadProjectNotes(projectId: String,
                               cursor: GlobalCardPageCursor? = nil,
                               limit: Int64 = 60) async -> GlobalCardPage? {
    do {
      let page = try await client.listProjectStatusCards(request: ProjectStatusCardQuery(
        projectId: projectId, now: Self.kernelTimestamp(), mergeWaitingRepeats: false, includeTagSetCounts: nil,
        statuses: Self.visibleStatuses, cardTypes: ["note", "directory"], cursor: cursor, limit: limit))
      // A status page only describes kanbans with matching cards on that page.
      // Seed the outline once in project order, including empty kanbans.
      guard cursor == nil else { return page }
      try Task.checkCancellation()
      let boards = try await noteTaskBoards(projectId)
      return GlobalCardPage(cards: page.cards, boards: boards, total: page.total, nextCursor: page.nextCursor,
        statusCounts: page.statusCounts, tagSetCounts: page.tagSetCounts, calendarTriggerRuns: page.calendarTriggerRuns,
        calendarSlotCounts: page.calendarSlotCounts, calendarDayCounts: page.calendarDayCounts)
    } catch is CancellationError { return nil } catch {
      errorMessage = Self.safeMessage(for: error)
      return nil
    }
  }

  public func loadDataManagement(lifecycle: String, limit: Int = 60,
                                 locateType: String = "", locateId: String = "",
                                 after: DataManagementRecord? = nil) async -> DataManagementPage? {
    do { return try await client.dataManagementPage(lifecycle: lifecycle, limit: limit,
      locateType: locateType, locateId: locateId, after: after) }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadDeletionImpact(type: String, id: String) async -> DeletionImpact? {
    do { return try await client.deletionImpact(type: type, id: id) }
    catch {
      errorMessage = "暂时无法确认删除范围，请重试。"
      return nil
    }
  }

  public func loadSyncConflicts() async -> IOSSyncConflictPage? {
    do { return try await client.syncConflicts(limit: 100) }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadSyncStatus() async -> IOSSyncStatus? {
    do {
      guard case .object(let value) = try await client.syncStatus() else { return nil }
      return IOSSyncStatus(configured: value.boolValue(for: "configured"),
        pendingUploadCount: value.intValue(for: "pendingUploadCount"),
        downloadedPendingCount: value.intValue(for: "downloadedPendingCount"),
        unresolvedConflictCount: value.intValue(for: "unresolvedConflictCount"),
        retryingCount: value.intValue(for: "retryingCount"),
        lastError: value.stringValue(for: "lastError"),
        lastCheckedAt: value.stringValue(for: "lastCheckedAt"))
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func resolveSyncConflict(id: String, useRemote: Bool) async -> Bool {
    do {
      let change = try await client.resolveSyncConflict(id: id, resolution: useRemote ? "use_remote" : "keep_local")
      if let change { await applyRemoteChanges([change]) }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func restoreDeletedCard(_ id: String) async -> Bool {
    let generation = workspaceCacheGeneration
    do {
      guard let card = try await client.cardEntities(cardIds: [id]).first else { return false }
      _ = try await client.restoreCard(commandId: newKernelCommandID(), cardId: id,
        expectedRecordVersion: card.recordVersion ?? 1)
      guard generation == workspaceCacheGeneration else { return false }
      cardsChanged(in: card.boardId)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func permanentlyDeleteCard(_ id: String) async -> Bool {
    let generation = workspaceCacheGeneration
    do {
      guard let card = try await client.cardEntities(cardIds: [id]).first else { return false }
      _ = try await client.permanentlyDeleteCard(commandId: newKernelCommandID(), cardId: id,
        expectedRecordVersion: card.recordVersion ?? 1)
      guard generation == workspaceCacheGeneration else { return false }
      cardsChanged(in: card.boardId)
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func restoreManagementRecord(_ record: DataManagementRecord) async -> Bool {
    let generation = workspaceCacheGeneration
    do {
      switch record.type {
      case "project":
        _ = try await client.patchProject(commandId: newKernelCommandID(), projectId: record.id,
          expectedRecordVersion: record.recordVersion, patch: ["archivedAt": .null, "deletedAt": .null], freeEdition: !isPro)
      case "board":
        _ = try await client.patchKanban(freeEdition: !isPro, commandId: newKernelCommandID(), kanbanId: record.id,
          expectedRecordVersion: record.recordVersion,
          patch: ["status": .string("active"), "statusChangedAt": .null, "deletedAt": .null])
      case "card":
        _ = try await client.restoreCard(commandId: newKernelCommandID(), cardId: record.id,
          expectedRecordVersion: record.recordVersion)
      case "tag":
        _ = try await client.patchTag(commandId: newKernelCommandID(), tagId: record.id,
          expectedRecordVersion: record.recordVersion, patch: ["deletedAt": .null])
      case "habit":
        _ = try await client.restoreHabit(freeEdition: !isPro, commandId: newKernelCommandID(), habitId: record.id,
          expectedRecordVersion: record.recordVersion)
      default:
        errorMessage = "当前版本暂时无法恢复这个数据类型。"
        return false
      }
      guard generation == workspaceCacheGeneration else { return false }
      if record.type == "habit" { habitListRevision &+= 1 }
      else {
        if record.type == "tag" { tagCatalogRevision &+= 1 }
        hierarchyVersion += 1
        cardsChanged()
      }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func permanentlyDeleteManagementRecord(_ record: DataManagementRecord) async -> Bool {
    let generation = workspaceCacheGeneration
    do {
      switch record.type {
      case "project":
        _ = try await client.permanentlyDeleteProject(commandId: newKernelCommandID(),
          projectId: record.id, expectedRecordVersion: record.recordVersion)
      case "board":
        _ = try await client.permanentlyDeleteKanban(commandId: newKernelCommandID(),
          kanbanId: record.id, expectedRecordVersion: record.recordVersion)
      case "card":
        _ = try await client.permanentlyDeleteCard(commandId: newKernelCommandID(),
          cardId: record.id, expectedRecordVersion: record.recordVersion)
      case "tag":
        _ = try await client.permanentlyDeleteTag(commandId: newKernelCommandID(),
          tagId: record.id, expectedRecordVersion: record.recordVersion)
      case "habit":
        _ = try await client.permanentlyDeleteHabit(commandId: newKernelCommandID(),
          habitId: record.id, expectedRecordVersion: record.recordVersion)
      default:
        errorMessage = "当前版本暂时无法永久删除这个数据类型。"
        return false
      }
      guard generation == workspaceCacheGeneration else { return false }
      if record.type == "habit" { habitListRevision &+= 1 }
      else {
        if record.type == "tag" { tagCatalogRevision &+= 1 }
        hierarchyVersion += 1
        cardsChanged()
      }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  func habitHistory(_ habit: HabitWithStats, days: [HabitDay], range: IOSHabitStatisticsRange = .sevenDays) async throws -> HabitPage {
    let generation = workspaceCacheGeneration
    guard let start = days.first, let end = days.last else { throw CancellationError() }
    let page = try await client.listHabits(start: start.id, end: end.id,
      statisticsRange: range.rawValue, statisticsEnd: end.id, habitId: habit.id)
    guard generation == workspaceCacheGeneration, !Task.isCancelled,
          let current = page.habits.first(where: { $0.id == habit.id }),
          !lockedFocusProjects.contains(current.projectId ?? "") else { throw CancellationError() }
    return page
  }

  func setHabitCheckin(_ habit: HabitWithStats, day: HabitDay, value: Double, note: String,
                       previous: HabitCheckin?) async -> Bool {
    let generation = workspaceCacheGeneration
    if let previous, previous.habitId != habit.id || previous.date != day.id { return false }
    guard allowFutureHabitCheckins || day.id <= HabitDay(Date()).id, day.scheduled(habit), value.isFinite, value >= 0,
          !applyingHistory, !lockedFocusProjects.contains(habit.projectId ?? "") else { return false }
    let before = KernelClient.CheckinState(previous, target: habit.targetValue)
    if before.value == value && before.note == note { return true }
    do {
      let result = try await client.setHabitCheckin(commandId: newKernelCommandID(), habitId: habit.id,
        date: day.id, value: value, note: note, expected: before)
      guard generation == workspaceCacheGeneration else { return false }
      let after = KernelClient.CheckinState(result.checkin, target: habit.targetValue)
      if after != before {
        habitListRevision &+= 1
        registerHistory(.habit(id: habit.id, date: day.id, before: before, after: after))
      }
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch {
      guard generation == workspaceCacheGeneration else { return false }
      errorMessage = Self.safeMessage(for: error)
      habitListRevision &+= 1
      return false
    }
  }

  public func createHabit(_ input: HabitInput) async -> Bool {
    let generation = workspaceCacheGeneration
    do {
      _ = try await client.createHabit(freeEdition: !isPro, commandId: newKernelCommandID(), input: input)
      guard generation == workspaceCacheGeneration else { return false }
      habitListRevision &+= 1
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func updateHabit(_ habit: HabitWithStats, input: HabitInput) async -> Bool {
    let generation = workspaceCacheGeneration
    do {
      _ = try await client.updateHabit(freeEdition: !isPro, commandId: newKernelCommandID(), habitId: habit.id,
        expectedRecordVersion: habit.recordVersion, input: input)
      guard generation == workspaceCacheGeneration else { return false }
      habitListRevision &+= 1
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func setHabitLifecycle(_ habit: HabitWithStats, archived: Bool) async -> Bool {
    let generation = workspaceCacheGeneration
    do {
      _ = try await client.setHabitLifecycle(freeEdition: !isPro, commandId: newKernelCommandID(), habitId: habit.id,
        expectedRecordVersion: habit.recordVersion, archived: archived)
      guard generation == workspaceCacheGeneration else { return false }
      habitListRevision &+= 1
      if let onLocalMutation { Task { await onLocalMutation() } }
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  var recentSearches: [String] {
    guard privacy?.configured != true, privacy?.pending != true, !workspacePreferenceKey.isEmpty else { return [] }
    return UserDefaults.standard.stringArray(forKey: preferenceKey("recentSearches")) ?? []
  }

  func rememberSearch(_ query: String) {
    guard privacy?.configured != true, privacy?.pending != true, !workspacePreferenceKey.isEmpty else { return }
    let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
    let updated = term.isEmpty ? [] : [term] + recentSearches.filter { $0 != term }
    UserDefaults.standard.set(Array(updated.prefix(20)), forKey: preferenceKey("recentSearches"))
  }

  public func searchPage(_ query: String, cursor: SearchPageCursor? = nil,
                         limit: Int64 = 50, filters: SearchFilters? = nil) async -> SearchPage? {
    let uiStart = InteractionMetrics.now
    defer { InteractionMetrics.shared.record("ui.searchPage", uiStart) }
    let value = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty || filters != nil else { return nil }
    let active = filters ?? SearchFilters(cardScope: nil, sortBy: nil, dateField: nil, dateFrom: nil, dateUntil: nil, tagIds: nil, kanbanId: nil, folderId: nil, noteTag: nil, projectIds: scopedProjectIds([]), resultTypes: [],
      lifecycles: ["active"], cardStatuses: [], flaggedOnly: false, mergeRepeats: false, projectId: nil)
    do {
      return try await client.searchWorkspace(request: SearchRequest(query: value,
        filters: active, cursor: cursor, limit: limit, now: Self.kernelTimestamp()))
    } catch is CancellationError { return nil } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  func noteCatalog(projects selected: Set<String>) async throws -> NoteCatalog {
    let generation = workspaceCacheGeneration
    var data = NoteCatalog()
    while canLoadMoreProjects {
      try Task.checkCancellation()
      try await loadMoreProjects()
      guard workspaceCacheGeneration == generation else { throw CancellationError() }
    }
    let scope = visibleProjects.filter { selected.isEmpty || selected.contains($0.id) }
    data.tags = try await client.listTags()
    for project in scope {
      var cursor: GlobalCardPageCursor?
      repeat {
        try Task.checkCancellation()
        guard workspaceCacheGeneration == generation else { throw CancellationError() }
        let page = try await client.listProjectStatusCards(request: ProjectStatusCardQuery(
          projectId: project.id, now: Self.kernelTimestamp(), mergeWaitingRepeats: false, includeTagSetCounts: nil,
          statuses: Self.visibleStatuses, cardTypes: ["note","directory"], cursor: cursor, limit: 250))
        let notes = page.cards.filter { $0.cardType == .note }.map(\.id)
        if !notes.isEmpty {
          let fields = try await client.noteSearchFields(notes)
          for (id, value) in fields {
            data.fields[id] = NoteCatalog.properties(value)
            if case .object(let entry) = value, case .object(let metadata)? = entry["fields"],
               case .array(let tags)? = metadata["tags"] {
              data.noteTags[id] = Set(tags.compactMap { if case .string(let title) = $0 { return title }; return nil })
            }
          }
        }
        for board in page.boards { data.boards[board.id] = board.title }
        for card in page.cards {
          data.cards[card.id] = card
          data.projects[card.boardId] = project.id
        }
        cursor = page.nextCursor
      } while cursor != nil
    }
    return data
  }

  public func search(_ query: String) async -> [SearchResult] {
    await searchPage(query)?.results ?? []
  }

  public func loadCardEntity(_ id: String) async -> BoardCard? {
    do { return try await client.cardEntities(cardIds: [id]).first }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadCardReferences(_ cardId: String) async -> [CardReference] {
    do { return try await client.cardReferences(cardId: cardId) }
    catch { errorMessage = Self.safeMessage(for: error); return [] }
  }

  public func loadBacklinks(targetType: String, targetId: String) async -> [EntityBacklink] {
    do { return try await client.backlinks(targetType: targetType, targetId: targetId) }
    catch { errorMessage = Self.safeMessage(for: error); return [] }
  }

  public func searchReferenceTargets(_ query: String) async -> [ReferenceTarget] {
    let value = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return [] }
    do { return try await client.searchReferenceTargets(query: value, limit: 40) }
    catch { errorMessage = Self.safeMessage(for: error); return [] }
  }

  public func setCardReference(cardId: String, target: ReferenceTarget, add: Bool, kind: String? = nil) async -> Bool {
    let generation = workspaceCacheGeneration
    do {
      let applied = try await client.setCardReference(cardId: cardId,
        targetType: target.targetType, targetId: target.targetId, add: add, kind: kind)
      guard generation == workspaceCacheGeneration else { return false }
      if applied { cardsChanged() }
      if applied, let onLocalMutation { Task { await onLocalMutation() } }
      return applied
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  func noteFolds(_ noteId: String) async -> [String] {
    let generation = workspaceCacheGeneration
    await foldWrite?.value
    guard generation == workspaceCacheGeneration else { return [] }
    let state = try? await client.loadAppState(key: "note_block_folds:" + noteId)
    return state?.stringArrayValue(for: "ids") ?? []
  }

  func saveNoteFolds(_ ids: [String], noteId: String, generation: UInt64) {
    let previous = foldWrite
    foldWrite = Task { [weak self] in
      await previous?.value
      guard let self, generation == self.workspaceCacheGeneration else { return }
      let saved = try? await self.client.patchAppState(key: "note_block_folds:" + noteId,
        patch: ["ids": .array(ids.map(JSONValue.string))])
      if saved != true && generation == self.workspaceCacheGeneration {
        self.errorMessage = "未能记住列表的折叠状态，请重新折叠或展开。"
      }
    }
  }
  func noteReadingKey(_ noteId: String) -> String {
    let workspace = activeWorkspaceId ?? workspacePreferenceKey
    return "yishankanban.local.reading.\(workspace.utf8.count).\(workspace).\(noteId)"
  }

  func referenceLocation(_ type: String, _ id: String) async -> ReferenceLocation? {
    let generation = workspaceCacheGeneration
    guard ["note", "note_block", "card"].contains(type), !id.isEmpty else { return nil }
    do {
      guard let location = try await client.resolveReference(targetType: type, targetId: id),
            generation == workspaceCacheGeneration, location.navigable,
            location.targetId == id, location.targetType == type else { return nil }
      return location
    } catch { return nil }
  }

  public func resolveReferenceCard(targetType: String, targetId: String) async -> BoardCard? {
    do {
      guard let location = try await client.resolveReference(targetType: targetType, targetId: targetId),
            location.navigable else { return nil }
      return try await client.cardEntities(cardIds: [location.cardId]).first
    } catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func loadWaitingReasons(_ card: BoardCard) async -> [String] {
    await loadWaitingBlockers(card).map(\.message)
  }

  func loadWaitingBlockers(_ card: BoardCard) async -> [IOSWaitingBlocker] {
    do {
      return Self.waitingBlockers(cardId: card.id,
        snapshot: try await loadExecutionSnapshot(cardId: card.id), now: Date())
    } catch {
      errorMessage = Self.safeMessage(for: error)
      return []
    }
  }

  public func enqueueWaitingReasonLoad(for card: BoardCard) {
    let version = card.recordVersion ?? 0
    if waitingReasonVersions[card.id] == version { return }
    pendingWaitingReasonCards[card.id] = card
    scheduleWaitingReasonBatch()
  }

  private func scheduleWaitingReasonBatch() {
    waitingReasonBatchTask?.cancel()
    let generation = workspaceCacheGeneration
    waitingReasonBatchTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(20))
      guard !Task.isCancelled else { return }
      await self?.flushWaitingReasonLoads(generation: generation)
    }
  }

  private func flushWaitingReasonLoads(generation: UInt64) async {
    guard generation == workspaceCacheGeneration else { return }
    let requestedIds = Self.boundedExecutionContextCardIds(Array(pendingWaitingReasonCards.keys))
    let requested = Dictionary(uniqueKeysWithValues: requestedIds.compactMap { id in
      pendingWaitingReasonCards.removeValue(forKey: id).map { (id, $0) }
    })
    guard !requested.isEmpty else { return }
    defer {
      if generation == workspaceCacheGeneration, !pendingWaitingReasonCards.isEmpty {
        scheduleWaitingReasonBatch()
      }
    }
    do {
      let revision = executionRevision
      let contexts = try await client.cardExecutionContexts(cardIds: Array(requested.keys), as: ExecutionPageItem.self)
      guard revision == executionRevision, generation == workspaceCacheGeneration else { return }
      let now = Date()
      for (id, card) in requested {
        let reasons: [IOSWaitingBlocker]
        if let contextValue = contexts[id] {
          let snapshot = contextValue.snapshot
          reasons = Self.waitingBlockers(cardId: id, snapshot: snapshot, now: now)
          if let details = Self.recurrenceDetails(card: card, snapshot: snapshot, projects: projects) {
            recurrenceDetailsByCardId[id] = details
          } else {
            recurrenceDetailsByCardId.removeValue(forKey: id)
          }
        } else {
          reasons = []
          recurrenceDetailsByCardId.removeValue(forKey: id)
        }
        blockersByCardId[id] = reasons
        waitingReasonsByCardId[id] = reasons.map(\.message)
        waitingReasonVersions[id] = card.recordVersion ?? 0
      }
    } catch {
      errorMessage = Self.safeMessage(for: error)
    }
  }

  static func boundedExecutionContextCardIds(_ ids: [String]) -> [String] {
    Array(ids.sorted().prefix(120))
  }

  func resetWorkspaceScopedCaches() {
    undoMutations.removeAll()
    redoMutations.removeAll()
    updateHistoryAvailability()
    statisticsRequest = UUID()
    columnStatistics.removeAll()
    detailFeedback = nil
    statusFeedback.removeAll()
    changingStatuses.removeAll()
    recurrenceEpoch &+= 1
    workspaceCacheGeneration &+= 1
    inlineSelection.clear()
    tagTree = IOSTagTree([])
    tagPreferences = [:]
    cardTagTitles = [:]
    savedTagFilters = []
    pinnedTags = []; recentTags = []
    collapsedTags = []
    locationOrigin = nil
    startResult = nil
    executionRevision &+= 1
    waitingReasonBatchTask?.cancel()
    waitingReasonBatchTask = nil
    pendingWaitingReasonCards.removeAll()
    waitingReasonVersions.removeAll()
    blockersByCardId.removeAll()
    waitingReasonsByCardId.removeAll()
    recurrenceDetailsByCardId.removeAll()
    remotelyChangedKanbanIds.removeAll()
    columnRevisions.removeAll()
    publishChanges()
    importantNotice = nil
  }

  func workspaceScopedCacheCounts() -> (waiting: Int, recurrence: Int, pending: Int, generation: UInt64) {
    (waitingReasonsByCardId.count, recurrenceDetailsByCardId.count,
      pendingWaitingReasonCards.count, workspaceCacheGeneration)
  }

  public func startCardNow(_ card: BoardCard) async -> Bool {
    let generation = workspaceCacheGeneration
    var wrote = false
    do {
      let snapshot = try await loadExecutionSnapshot(cardId: card.id)
      let plan = Self.startNowPlan(cardId: card.id, snapshot: snapshot, now: Date())
      let availableAt = Self.kernelTimestamp(Date().addingTimeInterval(-60))
      for id in plan.timeCardIds {
        guard generation == workspaceCacheGeneration else { return false }
        guard let source = snapshot.cards.first(where: { $0.id == id }) else { continue }
        let result = try await client.patchCard(commandId: newKernelCommandID(),
          cardId: id, expectedRecordVersion: source.recordVersion ?? 1,
          patch: ["availableAt": .string(availableAt)])
        guard generation == workspaceCacheGeneration else { return false }
        wrote = true
        if let index = cards.firstIndex(where: { $0.id == id }) { cards[index] = result.card }
      }
      guard generation == workspaceCacheGeneration else { return false }
      if !plan.positions.isEmpty {
        _ = try await client.reorderCards(commandId: newKernelCommandID(),
          positions: plan.positions)
        guard generation == workspaceCacheGeneration else { return false }
        wrote = true
      }
      let current = try await loadExecutionSnapshot(cardId: card.id)
      guard generation == workspaceCacheGeneration else { return false }
      if wrote {
        invalidateExecution()
        cardsChanged(in: card.boardId)
        hierarchyVersion += 1
        if let onLocalMutation { Task { await onLocalMutation() } }
      }
      let blockers = Self.waitingBlockers(cardId: card.id, snapshot: current, now: Date())
      blockersByCardId[card.id] = blockers
      let remaining = blockers.map(\.message)
      waitingReasonsByCardId[card.id] = remaining
      if let latest = current.cards.first(where: { $0.id == card.id }) {
        startResult = (UUID(), latest)
      }
      var notice = ""
      if plan.changedTime && plan.changedOrder {
        notice = "已将开始时间提前到一分钟前，并移到顺序队列第一位。"
      } else if plan.changedTime {
        notice = "已将开始时间提前到一分钟前。"
      } else if plan.changedOrder {
        notice = "已移到顺序队列第一位。"
      }
      if !remaining.isEmpty {
        notice += "仍在等待：" + remaining.joined(separator: "；")
      } else if notice.isEmpty {
        notice = "卡片已可以执行。"
      }
      importantNotice = notice
      return true
    } catch {
      guard generation == workspaceCacheGeneration else { return false }
      if wrote {
        invalidateExecution()
        cardsChanged(in: card.boardId)
        hierarchyVersion += 1
        if let onLocalMutation { Task { await onLocalMutation() } }
        errorMessage = "部分调整已保存，请重新打开卡片确认时间和顺序。"
        return false
      }
      errorMessage = Self.safeMessage(for: error)
      return false
    }
  }

  private func loadExecutionSnapshot(cardId: String) async throws -> IOSCardExecutionSnapshot {
    try Self.executionSnapshot(from: await client.cardExecutionContext(cardId: cardId))
  }

  static func executionSnapshot(from context: JSONValue) throws -> IOSCardExecutionSnapshot {
    guard case .object(let root) = context,
          case .object(let boardValue) = root["board"],
          case .array(let cardValues) = boardValue["cards"] else {
      throw NSError(domain: "YishanKanbanIOS", code: 1,
        userInfo: [NSLocalizedDescriptionKey: "卡片执行信息格式不正确"])
    }
    let kanban: KanbanShell = try decodeJSONValue(.object(boardValue))
    let contextCards: [BoardCard] = try cardValues.map { try decodeJSONValue($0) }
    let dependencies: [IOSUnfinishedDependency]
    if case .array(let values) = root["unfinishedDependencies"] {
      dependencies = values.compactMap { value -> IOSUnfinishedDependency? in
        guard case .object(let object) = value,
              case .string(let title) = object["title"] else { return nil }
        let repeatInstance = if case .bool(let value) = object["repeatInstance"] { value } else { false }
        let generatedByRuleId: String? = if case .string(let value) = object["generatedByRuleId"] { value } else { nil }
        let triggerAt: String? = if case .string(let value) = object["triggerAt"] { value } else { nil }
        let repeatCycleUnit: RepeatUnit? = if case .string(let value) = object["repeatCycleUnit"] {
          RepeatUnit(rawValue: value)
        } else { nil }
        return IOSUnfinishedDependency(id: object.stringValue(for: "id"), title: title.isEmpty ? "未命名" : title,
          repeatInstance: repeatInstance, generatedByRuleId: generatedByRuleId,
          triggerAt: triggerAt, repeatCycleUnit: repeatCycleUnit)
      }
    } else {
      dependencies = []
    }
    var snapshot = IOSCardExecutionSnapshot(kanban: kanban, cards: contextCards,
      unfinishedDependencies: dependencies)
    if let path = root["executionPath"] {
      snapshot.executionPath = try decodeJSONValue(path)
    }
    return snapshot
  }

  // Kernel returns the ancestor chain plus at most one queue head per level.
  // Its due-date and creation-time tie breaks cannot be reconstructed from sort and id.
  private static func serialBlocker(for item: BoardCard, in snapshot: IOSCardExecutionSnapshot) -> BoardCard? {
    snapshot.cards.first {
      $0.id != item.id && $0.boardId == item.boardId && $0.parentId == item.parentId
        && $0.cardType == .task && ($0.lifecycleStatus ?? .normal) == .normal
        && $0.status == .inProgress
    }
  }

  static func waitingReasons(cardId: String, snapshot: IOSCardExecutionSnapshot,
                             now: Date) -> [String] {
    waitingBlockers(cardId: cardId, snapshot: snapshot, now: now).map(\.message)
  }

  static func waitingBlockers(cardId: String, snapshot: IOSCardExecutionSnapshot,
                              now: Date) -> [IOSWaitingBlocker] {
    let cardsById = Dictionary(snapshot.cards.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let path = snapshot.executionPath?.first?.cardId == cardId ? snapshot.executionPath : nil
    let chain = path?.compactMap { cardsById[$0.cardId] } ?? ancestorChain(cardId: cardId, cardsById: cardsById)
    var reasons: [IOSWaitingBlocker] = []
    func append(_ message: String, _ id: String?) {
      reasons.append(IOSWaitingBlocker(message: message, targetId: id == cardId || id == "" ? nil : id))
    }
    for (index, item) in chain.enumerated() {
      let displayTitle = item.title.isEmpty ? "未命名" : item.title
      let step = path?.first { $0.cardId == item.id }
      let available = step == nil ? item.availableAt : step?.availableAt
      if let value = available, let date = parseKernelDate(value), date > now {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "yyyy年M月d日 HH:mm"
        append(index == 0
          ? "将在 \(formatter.string(from: date)) 开始"
          : "上级卡片“\(displayTitle)”将在 \(formatter.string(from: date)) 开始", item.id)
      }
      if let step {
        switch step.parentBlock {
        case "staged": append("上级卡片“\(displayTitle)”尚未开始", item.id)
        case "paused", "abandoned": append("上级卡片“\(displayTitle)”已暂停", item.id)
        case "done": append("上级卡片“\(displayTitle)”已完成", item.id)
        case "deleted": append("上级卡片已删除", item.id)
        case "cycle": append("卡片层级存在循环关系", item.id)
        default: break
        }
        if let id = step.previousId, let first = cardsById[id] {
          append("顺序队列需先完成\(recurrenceBlockerLabel(card: first))", first.id)
        }
        continue
      }
      if index > 0 {
        if item.status == .staged { append("上级卡片“\(displayTitle)”尚未开始", item.id) }
        if item.status == .abandoned { append("上级卡片“\(displayTitle)”已暂停", item.id) }
        if item.status == .done { append("上级卡片“\(displayTitle)”已完成", item.id) }
      }
      let parent = item.parentId.flatMap { cardsById[$0] }
      let sequential = parent?.childMode == "serial"
        || (parent == nil && snapshot.kanban.executionMode == "serial")
      if sequential {
        if let first = serialBlocker(for: item, in: snapshot) {
          append("顺序队列需先完成\(recurrenceBlockerLabel(card: first))", first.id)
        }
      }
    }
    for dependency in snapshot.unfinishedDependencies {
      append("依赖任务\(recurrenceBlockerLabel(dependency: dependency))尚未完成", dependency.id)
    }
    var seen = Set<IOSWaitingBlocker>()
    return reasons.filter { seen.insert($0).inserted }
  }

  static func recurrenceInstanceId(card: BoardCard) -> String? {
    recurrenceInstanceId(triggerAt: card.triggerAt ?? card.dueAt,
      cycleUnit: card.repeatCycleUnit ?? card.repeatUnit)
  }

  private static func recurrenceInstanceId(triggerAt: String?, cycleUnit: RepeatUnit?) -> String? {
    guard let triggerAt, let date = parseKernelDate(triggerAt) else { return nil }
    let components = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: date)
    guard let year = components.year, let month = components.month else { return nil }
    switch cycleUnit ?? .day {
    case .month:
      return String(format: "%04d%02d", year, month)
    case .week, .day:
      guard let day = components.day else { return nil }
      return String(format: "%04d%02d%02d", year, month, day)
    case .hour:
      guard let day = components.day, let hour = components.hour else { return nil }
      return String(format: "%04d%02d%02d%02d", year, month, day, hour)
    case .minute:
      guard let day = components.day, let hour = components.hour,
            let minute = components.minute else { return nil }
      return String(format: "%04d%02d%02d%02d%02d", year, month, day, hour, minute)
    }
  }

  private static func recurrenceBlockerLabel(card: BoardCard) -> String {
    let title = card.title.isEmpty ? "未命名" : card.title
    guard card.repeatInstance || card.generatedByRuleId != nil else { return "“\(title)”" }
    guard let instanceId = recurrenceInstanceId(card: card) else {
      return "重复任务实例“\(title)”"
    }
    return "重复任务实例“\(title)”（\(instanceId)）"
  }

  private static func recurrenceBlockerLabel(dependency: IOSUnfinishedDependency) -> String {
    guard dependency.repeatInstance || dependency.generatedByRuleId != nil else {
      return "“\(dependency.title)”"
    }
    guard let instanceId = recurrenceInstanceId(triggerAt: dependency.triggerAt,
      cycleUnit: dependency.repeatCycleUnit) else {
      return "重复任务实例“\(dependency.title)”"
    }
    return "重复任务实例“\(dependency.title)”（\(instanceId)）"
  }

  static func recurrenceDetails(card: BoardCard, snapshot: IOSCardExecutionSnapshot,
                                projects: [Project]) -> IOSRecurrenceInstanceDetails? {
    guard card.repeatInstance || card.generatedByRuleId != nil,
          let ruleId = card.generatedByRuleId ?? card.parentId,
          let rule = snapshot.cards.first(where: { $0.id == ruleId }) else { return nil }
    let projectTitle = projects.first(where: { $0.id == snapshot.kanban.projectId })?.title
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let kanbanTitle = snapshot.kanban.displayTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    let ruleTitle = rule.title.trimmingCharacters(in: .whitespacesAndNewlines)
    let components = [projectTitle?.isEmpty == false ? projectTitle! : "未命名项目",
      kanbanTitle.isEmpty ? "未命名看板" : kanbanTitle,
      ruleTitle.isEmpty ? "未命名规则" : ruleTitle]
    return IOSRecurrenceInstanceDetails(rulePath: components.joined(separator: " / "),
      triggerAt: card.triggerAt ?? card.dueAt)
  }

  static func startNowPlan(cardId: String, snapshot: IOSCardExecutionSnapshot,
                           now: Date) -> IOSStartNowPlan {
    let cardsById = Dictionary(uniqueKeysWithValues: snapshot.cards.map { ($0.id, $0) })
    if let path = snapshot.executionPath, path.first?.cardId == cardId {
      let times = path.compactMap { step -> String? in
        guard let value = step.availableAt, let date = parseKernelDate(value), date > now else { return nil }
        return step.cardId
      }
      let moves = path.compactMap { step -> CardPosition? in
        guard let item = cardsById[step.cardId], let sort = step.frontSort else { return nil }
        return CardPosition(id: item.id, boardId: item.boardId, parentId: item.parentId, sort: sort)
      }
      return IOSStartNowPlan(timeCardIds: times, positions: moves)
    }
    let chain = ancestorChain(cardId: cardId, cardsById: cardsById)
    var timeCardIds: [String] = []
    var positions: [CardPosition] = []
    for item in chain {
      if let value = item.availableAt, let date = parseKernelDate(value), date > now {
        timeCardIds.append(item.id)
      }
      guard !item.repeatInstance, item.generatedByRuleId == nil else { continue }
      let parent = item.parentId.flatMap { cardsById[$0] }
      let sequential = parent?.childMode == "serial"
        || (parent == nil && snapshot.kanban.executionMode == "serial")
      guard sequential else { continue }
      guard IOSCardActionPolicy.movable(item),
            let first = serialBlocker(for: item, in: snapshot) else { continue }
      positions.append(CardPosition(id: item.id, boardId: item.boardId,
        parentId: item.parentId, sort: first.sort - 1))
    }
    return IOSStartNowPlan(timeCardIds: timeCardIds, positions: positions)
  }

  private static func ancestorChain(cardId: String,
                                    cardsById: [String: BoardCard]) -> [BoardCard] {
    var result: [BoardCard] = []
    var currentId: String? = cardId
    var visited = Set<String>()
    while let id = currentId, visited.insert(id).inserted, let card = cardsById[id] {
      result.append(card)
      currentId = card.parentId
    }
    return result
  }

  private static func decodeJSONValue<T: Decodable>(_ value: JSONValue) throws -> T {
    try JSONDecoder().decode(T.self, from: JSONEncoder().encode(value))
  }

  public var canLoadMoreProjects: Bool { projectCursor != nil }
  public var canLoadMoreCards: Bool { cardCursor != nil }
  public func dismissError() { errorMessage = nil }

  public func recordPageVisit(page: String, label: String) {
    recordVisit(page: page, label: label)
  }

  public func recordCardVisit(_ card: BoardCard) {
    let projectTitle = projects.first(where: { $0.id == selectedProjectId })?.title
    let kanbanTitle = kanbans.first(where: { $0.id == card.boardId }).map {
      $0.displayTitle
    }
    recordVisit(page: "projects", label: [projectTitle, kanbanTitle, card.title.isEmpty ? "未命名" : card.title]
      .compactMap { $0 }.joined(separator: " > "), detail: card.cardType == .note ? "笔记" : "卡片",
      projectId: selectedProjectId, kanbanId: card.boardId, cardId: card.id)
  }

  public func clearVisitHistory() {
    visitHistory = []
    UserDefaults.standard.removeObject(forKey: preferenceKey("visit-history"))
  }

  public func loadRecentEvents() async -> [KernelChangeEvent] {
    do { return Array(try await client.recentEvents().reversed()) }
    catch { errorMessage = Self.safeMessage(for: error); return [] }
  }

  /// Refreshes only resident shells and the active kanban after remote changes.
  /// Global/page-local surfaces observe remoteChangeVersion and rerun their own bounded query.
  public func applyRemoteChanges(_ changes: [SyncEntityChange]) async {
    guard !changes.isEmpty else { return }
    let scope = workspaceCacheGeneration
    if changes.contains(where: { $0.entityType == "app_state" && $0.entityId == "project_privacy_access" }) {
      await changePrivacy("state")
    }
    if changes.contains(where: { $0.entityType == "tag" }) { tagCatalogRevision &+= 1 }
    if changes.contains(where: { ["card", "board", "card_relation", "card_dependency"].contains($0.entityType) }) {
      invalidateExecution()
    }
    do {
      if changes.contains(where: { $0.entityType == "app_state" && $0.entityId == "focus" }) {
        let generation = workspaceCacheGeneration
        let previous = focusState
        let incoming = try await client.focusState()
        guard generation == workspaceCacheGeneration else { return }
        if focusState == previous && !writingFocus && incoming != previous {
          focusState = incoming
          await scheduleFocusDeadline()
          await finishFocusIfNeeded()
        }
      }
      let selectedProject = selectedProjectId
      let selectedKanban = selectedKanbanId
      let residentKanbanIds = Set(kanbans.map(\.id))
      let selectedCardIds = Set(cards.map(\.id))
      let cardDefaultsChanged = changes.contains {
        $0.entityType == "app_state" && $0.entityId == "schedule_settings"
      }
      if changes.contains(where: { $0.entityType == "app_state" && $0.entityId == "tag_preferences" }) { tagCatalogRevision &+= 1 }
      let tagViewSettingsChanged = changes.contains {
        $0.entityType == "app_state" && $0.entityId == "tag_view_settings"
      }
      let projectShellChanged = changes.contains { $0.entityType == "project" }
      let selectedProjectChanged = changes.contains {
        ($0.entityType == "project" && $0.entityId == selectedProject)
          || ($0.entityType == "board" && ($0.projectId == selectedProject || residentKanbanIds.contains($0.entityId)))
      }
      let selectedKanbanChanged = changes.contains {
        guard $0.entityType == "card" || $0.entityType == "reminder_settings" || $0.entityType == "note_document"
          || $0.entityType == "card_relation" else { return false }
        // A move event describes the card's new owner. Refresh the selected kanban for
        // every card change in its project as well, so a card moved out of the current
        // kanban does not remain visible until the next full reload.
        return $0.boardId == selectedKanban || $0.projectId == selectedProject
          || selectedCardIds.contains($0.entityId) || ($0.noteId.map(selectedCardIds.contains) ?? false)
      }
      var changedKanbanIds = Set(changes.compactMap(\.boardId))
      changedKanbanIds.formUnion(changes.compactMap { $0.entityType == "board" ? $0.entityId : nil })
      if selectedKanbanChanged, let selectedKanban { changedKanbanIds.insert(selectedKanban) }
      guard scope == workspaceCacheGeneration else { return }
      remotelyChangedKanbanIds = changedKanbanIds
      columnRevisions = columnRevisions.filter { residentKanbanIds.contains($0.key) }
      for id in changedKanbanIds.intersection(residentKanbanIds) {
        columnRevisions[id, default: 0] &+= 1
      }
      if projectShellChanged {
        try await reloadResidentProjects()
        try await reloadProjectFocus()
        await selectVisibleProjectIfNeeded()
        if let selectedProject, !projects.contains(where: { $0.id == selectedProject }) {
          loadedProjectId = nil
          if let first = visibleProjects.first { await selectProject(first.id) }
          else {
            selectedProjectId = nil; selectedKanbanId = nil; kanbans = []; cards = []
          }
          publishChanges()
          return
        }
      }
      let countsChanged = changes.contains { change in
        change.entityType == "card" && (change.projectId == selectedProject ||
          change.boardId.map(residentKanbanIds.contains) == true || selectedCardIds.contains(change.entityId))
      }
      if selectedProjectChanged || countsChanged, let selectedProject {
        let shells = try await client.listKanbans(projectId: selectedProject).kanbans
        let hasNotes = try await client.hasActiveProjectNotes(projectId: selectedProject)
        guard scope == workspaceCacheGeneration else { return }
        guard selectedProject == selectedProjectId else { publishChanges(changes); return }
        kanbans = shells
        selectedProjectHasNotes = hasNotes
        if let selectedKanban, !kanbans.contains(where: { $0.id == selectedKanban }) {
          loadedKanbanId = nil
          if let first = kanbans.first { await selectKanban(first.id) }
          else { selectedKanbanId = nil; cards = []; cardCursor = nil }
        }
      }
      if selectedKanbanChanged && selectedKanbanId == selectedKanban { await refreshSelectedKanban() }
      if changes.contains(where: { $0.entityId == "focus_settings" }) { await reloadFocusDuration() }
      if cardDefaultsChanged { await reloadCardDefaults() }
      if tagViewSettingsChanged { await reloadProjectTagViewSettings() }
      await reconcileScheduledReminders(for: changes.compactMap {
        $0.entityType == "card" || $0.entityType == "reminder_settings" ? $0.entityId : nil
      })
      guard scope == workspaceCacheGeneration else { return }
      publishChanges(changes)
    } catch {
      if scope == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) }
    }
  }

  private func reloadResidentProjects() async throws {
    let targetCount = max(projects.count, 30)
    var items: [Project] = []
    var cursor: ProjectCursor?
    repeat {
      let page = try await client.listProjects(cursor: cursor, limit: 30)
      items.append(contentsOf: page.items)
      cursor = page.nextCursor
    } while cursor != nil && items.count < targetCount
    projects = items
    projectCursor = cursor
  }

  private func recordVisit(page: String, label: String, detail: String? = nil,
                           projectId: String? = nil, kanbanId: String? = nil, cardId: String? = nil) {
    guard !workspacePreferenceKey.isEmpty, !label.isEmpty else { return }
    let id = [page, projectId ?? "", kanbanId ?? "", cardId ?? ""].joined(separator: ":")
    let entry = IOSVisitHistoryEntry(id: id, label: label, detail: detail,
      visitedAt: Date().timeIntervalSince1970, page: page, projectId: projectId,
      kanbanId: kanbanId, cardId: cardId)
    visitHistory = [entry] + visitHistory.filter { $0.id != id }
    if visitHistory.count > 200 { visitHistory.removeLast(visitHistory.count - 200) }
    if let data = try? JSONEncoder().encode(visitHistory) {
      UserDefaults.standard.set(data, forKey: preferenceKey("visit-history"))
    }
  }

  private func loadVisitHistory() {
    guard let data = UserDefaults.standard.data(forKey: preferenceKey("visit-history")),
          let entries = try? JSONDecoder().decode([IOSVisitHistoryEntry].self, from: data) else {
      visitHistory = []; return
    }
    let hidden = Set(privacy?.unlocked == false ? privacy?.privateProjectIds ?? [] : [])
    visitHistory = Array(entries.filter { entry in
      if let project = entry.projectId { return !hidden.contains(project) }
      return hidden.isEmpty || (entry.cardId == nil && entry.kanbanId == nil)
    }.prefix(200))
  }

  public func loadReminderSettings(cardId: String) async -> [IOSReminderSpec]? {
    do { return try await client.cardReminderSettings(cardId: cardId) }
    catch { errorMessage = Self.safeMessage(for: error); return nil }
  }

  public func reloadReminderActivity() async {
    do {
      let page = try await client.reminderActivity(limit: 100)
      reminderActivity = page.items
      unreadReminderCount = page.unreadCount
    } catch {
      errorMessage = Self.safeMessage(for: error)
    }
  }

  public func reloadReminderAuthorization() async {
#if os(iOS)
    guard let status = await NotificationSettingsRead.authorization(.current()) else { return }
    reminderAuthorization = switch status {
    case .notDetermined: "not_determined"
    case .denied: "denied"
    case .authorized: "authorized"
    case .provisional: "provisional"
    case .ephemeral: "ephemeral"
    @unknown default: "unknown"
    }
#endif
  }

  public func requestReminderAuthorization() async {
#if os(iOS)
    do {
      _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
      await reloadReminderAuthorization()
    } catch {
      errorMessage = "无法启用提醒通知，请在系统设置中重试。"
    }
#endif
  }

  @discardableResult
  public func recordReminderActivity(_ input: IOSReminderActivityInput) async -> Bool {
    do {
      if input.kind == "snoozed" {
        _ = try await client.delayReminder(input)
        await replenishPendingReminders()
      } else {
        _ = try await client.recordReminderActivity(input)
      }
      await reloadReminderActivity()
      return true
    } catch {
      // A notification can be acted on while the workspace is still restoring.
      // The notification itself remains available in Notification Center; do not
      // replace the current screen with an internal persistence error.
      return false
    }
  }

  public func markReminderActivityRead() async {
    do {
      _ = try await client.markReminderActivityRead()
      unreadReminderCount = 0
      let readAt = ISO8601DateFormatter().string(from: Date())
      reminderActivity = reminderActivity.map { item in
        IOSReminderActivity(id: item.id, reminderId: item.reminderId, cardId: item.cardId,
          projectId: item.projectId, title: item.title, anchor: item.anchor,
          scheduledAt: item.scheduledAt, occurredAt: item.occurredAt, kind: item.kind,
          readAt: item.readAt ?? readAt)
      }
    } catch { errorMessage = Self.safeMessage(for: error) }
  }

  public func clearReminderActivity() async {
    do {
      _ = try await client.clearReminderActivity()
      reminderActivity = []
      unreadReminderCount = 0
    } catch { errorMessage = Self.safeMessage(for: error) }
  }

  public func saveReminderSettings(cardId: String, title: String,
                                   specs: [IOSReminderSpec], isRule: Bool = false) async -> Bool {
    do {
      let generation = workspaceCacheGeneration
      let reminders = try await client.saveCardReminderSettings(cardId: cardId, specs: specs)
      guard generation == workspaceCacheGeneration else { return false }
      cardsChanged()
#if os(iOS)
      // A rule schedules rows on its occurrences, never on its own ID.
      if isRule && specs.isEmpty {
        try await refillReminderQueue()
        return generation == workspaceCacheGeneration
      }
      guard isRule || !reminders.isEmpty else {
        await clearScheduledReminders(cardId: cardId)
        return generation == workspaceCacheGeneration
      }
      let center = UNUserNotificationCenter.current()
      let allowed = try await center.requestAuthorization(options: [.alert, .sound, .badge])
      await reloadReminderAuthorization()
      guard generation == workspaceCacheGeneration else { return false }
      if !allowed {
        errorMessage = "提醒权限未开启，请在系统设置中允许通知。"
        return false
      }
      try await refillReminderQueue()
#endif
      return true
    } catch { errorMessage = Self.safeMessage(for: error); return false }
  }

  public func clearScheduledReminders(cardId: String) async {
#if os(iOS)
    let center = UNUserNotificationCenter.current()
    deliveryRevision &+= 1
    let ticket = deliveryRevision
    let generation = workspaceCacheGeneration
    let pending = await center.pendingNotificationRequests()
    guard ticket == deliveryRevision, generation == workspaceCacheGeneration else { return }
    let identifiers = pending.filter { request in
      let info = request.content.userInfo
      return request.identifier.hasPrefix("yishankanban.reminder.")
        && info["cardId"] as? String == cardId
        && (info["workspaceId"] as? String ?? "") == (activeWorkspaceId ?? "")
    }.map(\.identifier)
    center.removePendingNotificationRequests(withIdentifiers: identifiers)
    // Completing or deleting a parent can invalidate registered children too.
    await replenishPendingReminders()
#endif
  }

  private var notificationPreferencesRevision: UInt64 = 0
  func updatePendingNotificationPreferences() async {
#if os(iOS)
    notificationPreferencesRevision &+= 1
    let revision = notificationPreferencesRevision
    let center = UNUserNotificationCenter.current()
    for item in await center.pendingNotificationRequests() {
      guard revision == notificationPreferencesRevision else { return }
      guard item.content.categoryIdentifier == "YISHANKANBAN_CARD_REMINDER",
            let stamp = item.content.userInfo["scheduledAt"] as? String,
            let date = Self.parseKernelDate(stamp),
            let content = item.content.mutableCopy() as? UNMutableNotificationContent else { continue }
      do {
        try await center.add(LocalReminderPolicy().request(id: item.identifier, content: content, date: date))
      } catch {
        errorMessage = "部分待发送通知未能更新，请检查通知权限后重试。"
      }
    }
#endif
  }

  /// Rebuilds this workspace's nearest native notifications after launch or foregrounding.
  /// Pending requests belonging to other workspaces are preserved within iOS's app-wide limit.
  private var deliveryRevision: UInt64 = 0
  public func replenishPendingReminders() async {
    try? await refillReminderQueue()
  }

  private func refillReminderQueue(changes: [IOSPendingReminder] = []) async throws {
#if os(iOS)
    guard let workspaceId = activeWorkspaceId, !workspaceId.isEmpty else { return }
    deliveryRevision &+= 1
    let ticket = deliveryRevision
    let generation = workspaceCacheGeneration
    func valid() -> Bool { ticket == deliveryRevision && generation == workspaceCacheGeneration && !Task.isCancelled }
    let center = UNUserNotificationCenter.current()
    let authorization = await NotificationSettingsRead.authorization(center)
    guard authorization == .authorized || authorization == .provisional || authorization == .ephemeral else {
      return
    }
    let existing = await center.pendingNotificationRequests()
    guard valid() else { return }
    let owned = existing.filter {
      $0.identifier.hasPrefix("yishankanban.reminder.") && ($0.content.userInfo["workspaceId"] as? String) == workspaceId
    }
    let available = 64 - (existing.count - owned.count)
    guard available > 0 else { return }
    var reminders = try await client.pendingReminders(limit: available)
    guard valid() else { return }
    let policy = LocalReminderPolicy()
    let now = Date()
    // Pending-list queries start at now. Revalidate deferred requests against
    // live cards before dropping anything, including a completed ancestor.
    var deferred: [String: Date] = [:]
    var deferredCards = Set<String>()
    for request in owned {
      let info = request.content.userInfo
      if let stamp = info["scheduledAt"] as? String, let date = Self.parseKernelDate(stamp),
         policy.awaitingQuietEnd(date, now: now), let id = info["reminderId"] as? String,
         let card = info["cardId"] as? String {
        deferred[id] = date
        deferredCards.insert(card)
      }
    }
    for item in changes where item.status == "missed" {
      if let date = Self.parseKernelDate(item.triggerAt), policy.awaitingQuietEnd(date, now: now) {
        deferred[item.id] = date
      }
    }
    if !deferred.isEmpty {
      var checked = changes
      if !deferredCards.isEmpty {
        checked += try await client.planReminders(cardIds: Array(deferredCards), now: Self.kernelTimestamp(now))
        guard valid() else { return }
      }
      var future = Set(reminders.map(\.id))
      let retained = checked.filter { item in
        guard let original = deferred[item.id], !future.contains(item.id) else { return false }
        return Self.parseKernelDate(item.triggerAt) == original && future.insert(item.id).inserted
      }
      let ordered = retained.sorted { ($0.triggerAt, $0.id) < ($1.triggerAt, $1.id) }
      reminders = Array((ordered + reminders).prefix(available))
    }
    let desired = Set(reminders.map { LocalDelivery.reminderID(workspace: workspaceId, id: $0.id) })
    let obsolete = owned.map(\.identifier).filter { !desired.contains($0) }
    if !obsolete.isEmpty { center.removePendingNotificationRequests(withIdentifiers: obsolete) }
    var failure: Error?
    for item in reminders {
      guard valid() else { return }
      do {
        try await scheduleReminders(cardId: item.cardId, title: item.title,
          reminders: [IOSReminder(anchor: item.anchor, offsetMinutes: item.offsetMinutes,
            id: item.id, cardId: item.cardId, triggerAt: item.triggerAt, status: "pending")], center: center)
      } catch { failure = error }
    }
    if let failure { throw failure }
#endif
  }

  /// Rebuilds only notifications affected by remotely applied card changes. Notification
  /// authorization is never requested from background sync; an existing grant is required.
  private func reconcileScheduledReminders(for cardIds: [String]) async {
#if os(iOS)
    let ids = Array(Set(cardIds))
    guard !ids.isEmpty else { return }
    deliveryRevision &+= 1
    let ticket = deliveryRevision
    let initial = workspaceCacheGeneration
    let center = UNUserNotificationCenter.current()
    let authorization = await NotificationSettingsRead.authorization(center)
    guard authorization == .authorized || authorization == .provisional || authorization == .ephemeral else {
      return
    }
    guard ticket == deliveryRevision, initial == workspaceCacheGeneration else { return }
    let generation = workspaceCacheGeneration
    let now = Self.kernelTimestamp()
    // Keep registrations intact on a failed read or a workspace switch.
    var items: [IOSPendingReminder] = []
    for offset in stride(from: 0, to: ids.count, by: 32) {
      guard ticket == deliveryRevision, generation == workspaceCacheGeneration, !Task.isCancelled else { return }
      let batch = Array(ids[offset..<min(offset + 32, ids.count)])
      guard let page = try? await client.planReminders(cardIds: batch, now: now) else { return }
      items.append(contentsOf: page)
    }
    let policy = LocalReminderPolicy()
    for item in items where item.status == "missed" {
      guard ticket == deliveryRevision, generation == workspaceCacheGeneration, !Task.isCancelled else { return }
      if let date = Self.parseKernelDate(item.triggerAt), policy.awaitingQuietEnd(date, now: Date()) { continue }
      _ = try? await client.recordReminderActivity(IOSReminderActivityInput(
          reminderId: item.id, cardId: item.cardId, title: item.title.isEmpty ? "未命名卡片" : item.title,
          anchor: item.anchor, scheduledAt: item.triggerAt, occurredAt: now, kind: "missed"))
    }
    guard ticket == deliveryRevision, generation == workspaceCacheGeneration, !Task.isCancelled else { return }
    try? await refillReminderQueue(changes: items)
    guard generation == workspaceCacheGeneration else { return }
    await reloadReminderActivity()
#endif
  }

#if os(iOS)
  private func scheduleReminders(cardId: String, title: String, reminders: [IOSReminder],
                                 center: UNUserNotificationCenter) async throws {
    let generation = workspaceCacheGeneration
    for reminder in reminders where reminder.status == "pending" {
      guard generation == workspaceCacheGeneration, !Task.isCancelled else { return }
      guard let date = Self.parseKernelDate(reminder.triggerAt), LocalReminderPolicy().delivery(date) > Date() else { continue }
      let content = UNMutableNotificationContent()
      content.title = title.isEmpty ? "未命名卡片" : title
      content.body = Self.reminderBody(anchor: reminder.anchor, offsetMinutes: reminder.offsetMinutes)
      content.sound = .default
      content.categoryIdentifier = "YISHANKANBAN_CARD_REMINDER"
      content.userInfo = [
        "reminderId": reminder.id,
        "cardId": cardId,
        "title": content.title,
        "anchor": reminder.anchor,
        "scheduledAt": reminder.triggerAt,
        "workspaceId": activeWorkspaceId ?? ""
      ]
      let request = LocalReminderPolicy().request(id: LocalDelivery.reminderID(workspace: activeWorkspaceId ?? "",
        id: reminder.id), content: content, date: date)
      try await center.add(request)
    }
  }

  private static func reminderBody(anchor: String, offsetMinutes: Int64) -> String {
    if anchor == "at" { return "任务提醒" }
    guard offsetMinutes > 0 else {
      return anchor == "start" ? "卡片开始时间已到" : "卡片截止时间已到"
    }
    let interval: String
    if offsetMinutes == 1440 { interval = "1 天" }
    else if offsetMinutes % 60 == 0 { interval = "\(offsetMinutes / 60) 小时" }
    else { interval = "\(offsetMinutes) 分钟" }
    return anchor == "start" ? "卡片将在 \(interval)后开始" : "卡片将在 \(interval)后截止"
  }
#endif

  private func reloadFocusDuration() async {
    let generation = workspaceCacheGeneration
    focusSettingsRevision &+= 1
    let revision = focusSettingsRevision
    do {
      let settings = try await client.loadAppState(key: "focus_settings")
      guard generation == workspaceCacheGeneration, revision == focusSettingsRevision else { return }
      switch settings["durationMinutes"] {
      case .number(let value): focusMinutesPerSession = FocusDuration.minutes(value)
      case .string(let value): focusMinutesPerSession = FocusDuration.minutes(Double(value))
      default: focusMinutesPerSession = FocusDuration.minutes(nil)
      }
    } catch {
      if generation == workspaceCacheGeneration && revision == focusSettingsRevision {
        errorMessage = "无法读取推进时长，请重新打开工作空间。"
      }
    }
  }

  func saveFocusDuration(_ minutes: Int) async {
    guard !savingFocusDuration, FocusDuration.choices.contains(minutes), minutes != focusMinutesPerSession else { return }
    let generation = workspaceCacheGeneration
    savingFocusDuration = true
    defer { if generation == workspaceCacheGeneration { savingFocusDuration = false } }
    do {
      let applied = try await client.patchAppState(key: "focus_settings", patch: ["durationMinutes": .number(Double(minutes))])
      guard generation == workspaceCacheGeneration else { return }
      guard applied else { errorMessage = "推进时长未保存，请重试。"; return }
      focusSettingsRevision &+= 1
      focusMinutesPerSession = minutes
      if let onLocalMutation { Task { await onLocalMutation() } }
    } catch {
      if generation == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) }
    }
  }

  func previewTriggers(start: Date, unit: RepeatUnit, interval: Int, weekdays: Set<Int64>,
                       monthDays: Set<Int64>, policy: IOSRepeatPolicy) async throws -> [String] {
    try await client.previewTriggers(start: WorkspaceTime.encode(start, original: nil), unit: unit.rawValue,
      interval: interval, weekdays: weekdays.sorted(), monthDays: monthDays.sorted(), policy: policy.encoded())
  }

  func cardInformation(_ card: BoardCard) async throws -> (String, HierarchySummary) {
    let generation = workspaceCacheGeneration
    let snapshot = try await loadExecutionSnapshot(cardId: card.id)
    guard generation == workspaceCacheGeneration else { throw CancellationError() }
    let summary = try await client.hierarchySummary(cardId: card.id)
    let project = projects.first { $0.id == snapshot.kanban.projectId }?.title
    var seen = Set<String>(), path = [String](), next: BoardCard? = card
    while let item = next, seen.insert(item.id).inserted {
      path.append(item.title)
      next = item.parentId.flatMap { id in snapshot.cards.first { $0.id == id } }
    }
    path.append(card.boardId == "__yishankanban_inbox__" ? "系统收件箱" : snapshot.kanban.displayTitle)
    if let project { path.append(project) }
    return (path.reversed().joined(separator: " → "), summary)
  }

  func focusPreferenceKey(_ id: String) -> String {
    "yishankanban.cardFocus." + (activeWorkspaceId ?? workspacePreferenceKey) + "." + id
  }

  public func startFocus(targetId: String, targetType: String, durationMinutes: Int? = nil, countUp: Bool = false, untimed: Bool = false) async {
    guard !untimed || targetType == "card" else { return }
    guard !startingFocus, !writingFocus else { return }
    let targetId = targetType == "global" ? "__global_focus__" : targetId
    startingFocus = true
    defer { startingFocus = false }
    let generationAtStart = workspaceCacheGeneration
    await finishFocusIfNeeded()
    guard generationAtStart == workspaceCacheGeneration else { return }
    let previous = focusState
    if let previous, previous.targetKey != targetType + ":" + targetId,
       let waiting = previous.pausedSessions, waiting.count >= IOSFocusState.limit - 1,
       !waiting.contains(where: { $0.targetKey == targetType + ":" + targetId }) {
      importantNotice = String(localized: "最多保留 60 个推进，请先结束一个。")
      return
    }
    if targetType == "card" {
      do {
        let snapshot = try await loadExecutionSnapshot(cardId: targetId)
        guard generationAtStart == workspaceCacheGeneration, focusState == previous,
              let card = snapshot.cards.first(where: { $0.id == targetId }),
              IOSCardActionPolicy.canStartFocus(card) else { return }
        let reasons = Self.waitingReasons(cardId: targetId, snapshot: snapshot, now: Date())
        guard reasons.isEmpty else {
          errorMessage = reasons.joined(separator: "\n")
          return
        }
        if card.status == .staged {
          guard await updateCard(targetId, title: card.title, content: card.content,
                                 status: .inProgress, flagged: card.flagged, sourceCard: card),
                generationAtStart == workspaceCacheGeneration, focusState == previous else { return }
        }
      } catch {
        if generationAtStart == workspaceCacheGeneration { errorMessage = Self.safeMessage(for: error) }
        return
      }
    }
    let now = (Date().timeIntervalSince1970 * 1_000).rounded(.down)
    if untimed {
      guard focusState == previous, generationAtStart == workspaceCacheGeneration else { return }
      await persistFocusState(IOSFocusState.addingUntimed(targetId, to: previous, at: now))
      return
    }
    let duration = Double(max(1, durationMinutes ?? focusMinutesPerSession)) * 60_000
    let state = IOSFocusState(cardId: targetId, targetType: targetType, startedAt: now,
      endsAt: countUp ? now : now + duration, remainingMs: countUp ? 0 : duration, durationMs: duration, running: true, elapsedMs: countUp ? 0 : nil, sessionId: UUID().uuidString.lowercased())
    guard focusState == previous, generationAtStart == workspaceCacheGeneration else { return }
    if let previous {
      guard let next = previous.switching(to: state, at: now), next != previous else { return }
      await persistFocusState(next)
    } else {
      await persistFocusState(state)
    }
  }

  public func toggleFocusPause() async {
    guard let current = focusState else { return }
    let now = Date().timeIntervalSince1970 * 1_000
    if current.running && current.elapsedMs == nil && current.endsAt <= now {
      await finishFocusIfNeeded()
    } else {
      await persistFocusState(current.toggled(at: now))
    }
  }

  public func cancelFocus() async {
    guard let current = focusState else { return }
    await persistFocusState(current.nextPaused)
  }

  private var writingFocus = false
  public func focusChoices(kind: String, parent: String, offset: Int = 0) async throws -> [IOSFocusChoice] {
    try await client.focusChoices(kind: kind, parent: parent, offset: offset)
  }

  func journal(for item: IOSFocusState) -> String {
    item.targetKey == focusState?.targetKey ? focusJournal : pausedJournals[item.targetKey] ?? ""
  }

  public func completeFocus(allocation: IOSFocusAllocation? = nil, paused: IOSFocusState? = nil, journalOverride: String? = nil) async {
    _ = await settleFocus(allocation: allocation, paused: paused, journalOverride: journalOverride)
  }

  private enum FocusSettlement { case recorded, short, failed }

  private func settleFocus(allocation: IOSFocusAllocation?, paused: IOSFocusState?, journalOverride: String?) async -> FocusSettlement {
    guard let head = focusState else { return .failed }
    if let paused, head.pausedSessions?.contains(paused) != true { return .failed }
    let current = paused ?? head
    guard !writingFocus else { return .failed }
    writingFocus = true
    defer { writingFocus = false }
    let generation = workspaceCacheGeneration
    do {
      let formatter = ISO8601DateFormatter()
      formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
      let journal = (journalOverride ?? self.journal(for: current)).trimmingCharacters(in: .whitespacesAndNewlines)
      let completion = IOSFocusCompletion(recordId: current.sessionId ?? UUID().uuidString.lowercased(), cardId: current.cardId, targetType: current.targetType,
        endsAt: current.endsAt, durationMs: current.durationMs, completedAt: formatter.string(from: LocalDelivery.completionTime(current, now: Date())), allocation: allocation, journal: journal.isEmpty ? nil : journal, paused: paused == nil ? nil : true)
      let result = try await client.completeFocus(commandId: newKernelCommandID(), completion: completion)
      guard generation == workspaceCacheGeneration else { return .failed }
      if result.applied {
        if let paused {
          focusState = head.attaching((head.pausedSessions ?? []).filter { $0 != paused })
          pausedJournals[paused.targetKey] = nil
        } else { focusState = current.nextPaused }
        await scheduleFocusDeadline()
        guard generation == workspaceCacheGeneration else { return .failed }
        if result.belowMinimum == true {
          importantNotice = "实际推进未满 1 分钟，本次未计入推进次数和时长。"
          return .short
        }
        if let onLocalMutation { Task { await onLocalMutation() } }
        cardsChanged()
        await refreshCardCounts()
        await refreshColumnStatistics()
        return .recorded
      }
    } catch where generation != workspaceCacheGeneration { return .failed }
    catch { errorMessage = Self.safeMessage(for: error) }
    return .failed
  }

  public func finishFocusIfNeeded(at date: Date = Date()) async {
    guard let current = focusState, current.elapsedMs == nil, current.running,
          current.endsAt <= date.timeIntervalSince1970 * 1_000 else { return }
    await completeFocus()
  }

  func refreshFocusCardTitle(_ state: IOSFocusState) async {
    let generation = workspaceCacheGeneration
    let ids = ([state] + (state.pausedSessions ?? [])).filter { $0.targetType == "card" }.map(\.cardId)
    guard !ids.isEmpty else { return }
    do {
      let targets = try await client.cardEntities(cardIds: ids)
      guard generation == workspaceCacheGeneration, !Task.isCancelled, focusState == state else { return }
      pausedTitles = Dictionary(uniqueKeysWithValues: targets.map { ($0.id,$0.title) })
      focusCardTitle = pausedTitles[state.cardId]
    } catch { return }
  }

  func discardPaused(_ item: IOSFocusState) async {
    guard let head = focusState, let queue = head.pausedSessions, queue.contains(item) else { return }
    await persistFocusState(head.attaching(queue.filter { $0 != item }))
    if focusState?.pausedSessions?.contains(item) != true { pausedJournals[item.targetKey] = nil }
  }

  public func focusTargetTitle(_ state: IOSFocusState) -> String {
    switch state.targetType {
    case "global": return String(localized: "快速推进")
    case "project": return projects.first(where: { $0.id == state.cardId })?.title ?? "项目"
    case "board":
      guard let kanban = kanbans.first(where: { $0.id == state.cardId }) else { return "看板" }
      return kanban.displayTitle
    default:
      let resolved = state.cardId == focusState?.cardId ? focusCardTitle : nil
      return resolved ?? pausedTitles[state.cardId] ?? cards.first(where: { $0.id == state.cardId })?.title ?? "卡片"
    }
  }

  private func persistFocusState(_ state: IOSFocusState?) async {
    guard !writingFocus else { return }
    writingFocus = true
    defer { writingFocus = false }
    let generation = workspaceCacheGeneration
    do {
      let saved = try await client.saveFocusState(commandId: newKernelCommandID(), state: state)
      guard saved.applied, generation == workspaceCacheGeneration else { return }
      focusState = state
      await scheduleFocusDeadline()
      if generation == workspaceCacheGeneration, let onLocalMutation { Task { await onLocalMutation() } }
    } catch where generation != workspaceCacheGeneration { return }
    catch { errorMessage = Self.safeMessage(for: error) }
  }

  private static let taskViewTypes = ["task", "directory", "recurrence_rule"]
  private static let visibleStatuses = ["waiting", "staged", "in_progress", "done", "abandoned"]
  private static let palette = ["#4f9688", "#668fbb", "#a07eb5", "#c48765", "#6f9b67", "#b47878"]
  private static let defaultFilter = CardFilter(waiting: true, staged: true, in_progress: true,
    done: false, abandoned: false, deleted: false)
  private static let inboxFilter = CardFilter(waiting: true, staged: true, in_progress: true,
    done: false, abandoned: false, deleted: false)

  private static func kernelTimestamp(_ date: Date = Date()) -> String {
    ISO8601DateFormatter().string(from: date)
  }

  private static func parseKernelDate(_ value: String) -> Date? {
    return WorkspaceTime.parse(value)
  }

  private static func dayString(_ date: Date) -> String {
    let formatter = DateFormatter()
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = .current
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter.string(from: date)
  }

  // Timers remain local. A suspended app relies on the system notification,
  // then reconciles the persisted deadline on the next launch or foreground.
  public func recoverFocusClock() async {
    let generation = workspaceCacheGeneration
    await finishFocusIfNeeded()
    if generation == workspaceCacheGeneration { await scheduleFocusDeadline() }
  }

  private static let focusNotifications = DispatchQueue(label: "yishankanban.focus.notifications")

  private func scheduleFocusDeadline() async {
#if os(iOS)
    guard let workspace = activeWorkspaceId, !workspace.isEmpty else { return }
    let id = "yishankanban.focus." + workspace
    let center = UNUserNotificationCenter.current()
    guard let deadline = LocalDelivery.deadline(focusState), deadline > Date() else {
      Self.focusNotifications.async {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id])
      }
      return
    }
    let generation = workspaceCacheGeneration
    let access = await NotificationSettingsRead.authorization(center)
    guard access == .authorized || access == .provisional || access == .ephemeral,
          generation == workspaceCacheGeneration, deadline == LocalDelivery.deadline(focusState),
          deadline > Date() else { return }
    Self.focusNotifications.async {
      guard deadline > Date() else { return }
      let content = UNMutableNotificationContent()
      content.title = String(localized: "推进时间到")
      content.sound = .default
      let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, deadline.timeIntervalSinceNow), repeats: false)
      let request = UNNotificationRequest(identifier: id, content: content, trigger: trigger)
      UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
    }
#endif
  }

  func outlineFoldsKey(_ projectID: String) -> String {
    preferenceKey("notes.outline." + projectID)
  }

  private func preferenceKey(_ suffix: String) -> String {
    "yishankanban.ios.navigation.\(workspacePreferenceKey).\(suffix)"
  }

  private static func executionStatus(for status: CardStatus) -> String {
    switch status {
    case .staged: return CardExecutionStatus.staged.rawValue
    case .inProgress: return CardExecutionStatus.inProgress.rawValue
    case .done: return CardExecutionStatus.done.rawValue
    case .abandoned: return CardExecutionStatus.paused.rawValue
    case .deleted: return CardExecutionStatus.paused.rawValue
    }
  }

  private static func safeMessage(for error: Error, line: Int = #line) -> String {
    #if YISHAN_LIVE_TIMING
    LiveTiming.shared.log("message \(line) \(String(describing: type(of: error)))")
    #endif
    if let remote = error as? KernelRemoteError {
      if remote.error.messageKey == "kernel.error.kanbanLimit" { return String(localized: "免费版每个项目最多支持 5 个看板，含已归档看板。") }
      if remote.error.messageKey == "kernel.error.habitLimit" { return String(localized: "免费版每个工作空间最多支持 3 个活跃习惯。可先归档一个习惯。") }
      if remote.error.messageKey == "kernel.error.projectLimit" { return "免费版最多支持 3 个项目，已归档的项目也计入数量。" }
      if remote.error.messageKey == "kernel.error.earlyCompletionLimit" {
        return "已达到提前结束重复卡片的上限，请等待下个实例或调整重复卡片设置。"
      }
      if remote.error.messageKey == "kernel.error.unsupportedOperation" {
        return "手机中的应用内核与界面版本不一致，请删除旧版本后重新编译安装。"
      }
      switch remote.error.code {
      case .invalidRequest:
        return "工作空间请求格式不正确，请更新应用后重试。"
      case .workspaceNotOpen:
        return "工作空间尚未打开，请重新选择工作空间。"
      case .notFound:
        return "这个项目、看板或卡片已不存在，请刷新后重试。"
      case .conflict:
        return "数据已在其他设备上发生变化，请同步后重试。"
      default:
        return "工作空间暂时无法完成这个操作，请刷新后重试。"
      }
    }
    return "无法打开或读取工作空间，请确认文件仍然可访问。"
  }
}

struct NoteDocumentHeading: Identifiable, Equatable {
  let id: String
  let level: Int
  let title: String

  static func collect(_ blocks: JSONValue?) -> [Self] {
    guard case .array(let roots) = blocks else { return [] }
    var pending = Array(roots.reversed())
    var headings: [Self] = []
    var seen = Set<String>()
    while let value = pending.popLast() {
      guard case .object(let block) = value else { continue }
      if case .array(let children) = block["children"] {
        pending.append(contentsOf: children.reversed())
      }
      guard block.stringValue(for: "type") == "heading",
            let id = block.stringValue(for: "id"), !id.isEmpty, seen.insert(id).inserted else { continue }
      var level = 1
      if case .object(let props) = block["props"], case .number(let n) = props["level"], n.isFinite {
        level = Int(min(6, max(1, n)))
      }
      var text = ""
      if case .array(let content) = block["content"] {
        for case .object(let item) in content {
          switch item.stringValue(for: "type") {
          case "text": text += item.stringValue(for: "text") ?? ""
          case "entity_reference": text += item.stringValue(for: "label") ?? ""
          case "line_break": text += " "
          default: break
          }
        }
      }
      text = text.trimmingCharacters(in: .whitespacesAndNewlines)
      headings.append(Self(id: id, level: level, title: text.isEmpty ? "未命名标题" : text))
    }
    return headings
  }
}

struct NoteOutlineFolds: Codable, Equatable {
  var boards = Set<String>()
  var entries = Set<String>()

  mutating func reveal(board: String, parent: String?, cards: [BoardCard]) {
    boards.remove(board)
    var current = parent
    var seen = Set<String>()
    while let id = current, seen.insert(id).inserted {
      entries.remove(id)
      current = cards.first { $0.id == id }?.parentId
    }
  }

  func ordered(_ cards: [BoardCard], searching: Bool) -> [BoardCard] {
    let sorted = cards.sorted { $0.sort == $1.sort ? $0.id < $1.id : $0.sort < $1.sort }
    let ids = Set(sorted.map(\.id))
    let children = Dictionary(grouping: sorted, by: \.parentId)
    var visited = Set<String>()
    var result: [BoardCard] = []
    func visit(_ root: BoardCard) {
      var stack = [(root, true)]
      while let (card, visible) = stack.popLast() {
        guard visited.insert(card.id).inserted else { continue }
        if visible { result.append(card) }
        // Visit hidden descendants too so the cycle fallback cannot reinsert them.
        let showChildren = visible && (searching || !entries.contains(card.id))
        for child in (children[card.id] ?? []).reversed() { stack.append((child, showChildren)) }
      }
    }
    for root in sorted where root.parentId.map(ids.contains) != true { visit(root) }
    for orphan in sorted where !visited.contains(orphan.id) { visit(orphan) }
    return result
  }
}

struct SettingsPagePosition: Equatable {
  let section: Int
  let child: Int

  func next(_ step: Int, counts: [Int]) -> Self? {
    guard step == 1 || step == -1, counts.indices.contains(section) else { return nil }
    let candidate = child + step
    if (0..<counts[section]).contains(candidate) {
      return Self(section: section, child: candidate)
    }
    let target = section + step
    guard counts.indices.contains(target) else { return nil }
    return Self(section: target, child: step > 0 ? 0 : counts[target] - 1)
  }
}

// Only movement after a pause at the boundary counts toward switching pages.
struct SettingsEdgeGesture {
  private var last: CGPoint?
  private var lastMotion: TimeInterval = 0
  private var origin: CGPoint?

  mutating func move(_ point: CGPoint, direction: Int, atEdge: Bool, time: TimeInterval) -> Bool {
    let sign = CGFloat(direction)
    guard atEdge, -point.y * sign >= 10, abs(point.y) > abs(point.x) * 1.5 else {
      self = Self()
      return false
    }
    guard let previous = last else {
      last = point
      lastMotion = time
      return false
    }
    let dy = (previous.y - point.y) * sign
    let dx = abs(point.x - previous.x)
    if dy < -4 || dx > max(5, abs(dy)) {
      origin = nil
      last = point
      lastMotion = time
      return false
    }
    if time - lastMotion >= 0.20 { origin = previous }
    if abs(dy) >= 3 || dx >= 3 {
      last = point
      lastMotion = time
    }
    guard let origin, (origin.y - point.y) * sign >= 26,
          abs(point.y - origin.y) > abs(point.x - origin.x) * 1.5 else { return false }
    self = Self()
    return true
  }
}

enum PagePanMotion {
  // Do not let velocity alone switch pages, or commit a deliberate reversal.
  static func release(dx: CGFloat, dy: CGFloat, velocity: CGFloat) -> CGFloat {
    guard abs(dx) >= 16, abs(dx) > abs(dy) * 1.5 else { return 0 }
    let forward = dx < 0 ? -velocity : velocity
    guard forward > -240 else { return 0 }
    let extra = forward >= 400 ? min(52, forward * 0.08) : 0
    return dx < 0 ? dx - extra : dx + extra
  }

  static func offset(dx: CGFloat, width: CGFloat, atEdge: Bool) -> CGFloat {
    guard width > 0 else { return 0 }
    if atEdge { return dx / (3 + abs(dx) / 32) }
    return min(width, max(-width, dx))
  }
}

enum ProjectSwipeRoute: Equatable {
  case project(Int), kanban(Int)
  static func resolve(y: CGFloat, height: CGFloat, dx: CGFloat, dy: CGFloat) -> Self? {
    guard height > 0, abs(dx) >= 48, abs(dx) > abs(dy) * 1.5 else { return nil }
    let step = dx < 0 ? 1 : -1
    return y < height / 2 ? .project(step) : .kanban(step)
  }
}

enum NoteLibraryOrder {
  static func visiting(_ id: String, in ids: [String]) -> [String] {
    guard !id.hasPrefix("ys-home-v1:") else { return ids }
    return [id] + ids.filter { $0 != id }.prefix(29)
  }

  static func replacingVisible(in ids: [String], with visible: [String]) -> [String] {
    let keys = Set(visible)
    guard keys.count == visible.count, ids.filter(keys.contains).count == visible.count else { return ids }
    var values = visible.makeIterator()
    return ids.map { keys.contains($0) ? values.next() ?? $0 : $0 }
  }
}

struct NoteTextDiff: Sendable {
  struct Row: Sendable {
    let old: Int?
    let new: Int?
    let text: String
    let highlights: [Range<String.Index>]
    let group: Int?
  }
  private(set) var rows: [Row] = []
  private(set) var changes: [Int] = []

  private static func lines(_ text: String) -> [(number: Int, text: String)] {
    let normalized = text.replacingOccurrences(of: "\r\n", with: "\n")
      .replacingOccurrences(of: "\r", with: "\n")
      .replacingOccurrences(of: #"&(?:amp;)*(?:nbsp|#0*160|#x0*a0);|\x{00a0}"#,
        with: " ", options: [.regularExpression, .caseInsensitive])
    return normalized.components(separatedBy: "\n").enumerated().compactMap { index, value in
      var line = value[...]
      while line.last?.isWhitespace == true { line.removeLast() }
      return line.isEmpty ? nil : (index + 1, String(line))
    }
  }

  // Both line and grapheme alignment share one bounded LCS budget.
  private static func edits<T: Equatable>(_ a: [T], _ b: [T], budget: inout Int) -> [(Range<Int>, Range<Int>)] {
    var start = 0, n = a.count, m = b.count
    while start < n && start < m && a[start] == b[start] { start += 1 }
    while n > start && m > start && a[n-1] == b[m-1] { n -= 1; m -= 1 }
    if start == n && start == m { return [] }
    let width = m - start + 1, height = n - start + 1
    guard width > 1, height > 1, height <= budget / width else {
      return [(start..<n, start..<m)]
    }
    budget -= width * height
    var table = [Int32](repeating: 0, count: width * height)
    func index(_ x: Int, _ y: Int) -> Int { (x - start) * width + y - start }
    for x in (start..<n).reversed() {
      for y in (start..<m).reversed() {
        let k = index(x, y)
        table[k] = a[x] == b[y] ? table[k+width+1] + 1 : max(table[k+width], table[k+1])
      }
    }
    var result: [(Range<Int>, Range<Int>)] = []
    var i = start, j = start, x = start, y = start
    while x < n && y < m {
      if a[x] == b[y] {
        if i != x || j != y { result.append((i..<x, j..<y)) }
        x += 1; y += 1; i = x; j = y
      } else if table[index(x+1,y)] >= table[index(x,y+1)] { x += 1 }
      else { y += 1 }
    }
    if i != n || j != m { result.append((i..<n, j..<m)) }
    return result
  }

  init(before: String, after: String) {
    let a = Self.lines(before), b = Self.lines(after)
    var budget = 2_000_000
    var i = 0, j = 0
    func ranges(_ text: String, _ offsets: [Range<Int>]) -> [Range<String.Index>] {
      let indices = Array(text.indices) + [text.endIndex]
      return offsets.filter { !$0.isEmpty }.map { indices[$0.lowerBound]..<indices[$0.upperBound] }
    }
    func unchanged() -> Row {
      Row(old: a[i].number, new: b[j].number, text: a[i].text, highlights: [], group: nil)
    }
    for (left, right) in Self.edits(a.map(\.text), b.map(\.text), budget: &budget) {
      while i < left.lowerBound { rows.append(unchanged()); i += 1; j += 1 }
      let group = changes.count
      changes.append(rows.count)
      for offset in 0..<max(left.count, right.count) {
        let old = offset < left.count ? a[i+offset] : nil
        let new = offset < right.count ? b[j+offset] : nil
        var removed: [Range<String.Index>] = [], added: [Range<String.Index>] = []
        if let old, let new, budget > 0, old.text.utf16.count + new.text.utf16.count <= 32_000 {
          let edits = Self.edits(Array(old.text), Array(new.text), budget: &budget)
          removed = ranges(old.text, edits.map { $0.0 })
          added = ranges(new.text, edits.map { $0.1 })
        }
        if let old { rows.append(Row(old: old.number, new: nil, text: old.text, highlights: removed, group: group)) }
        if let new { rows.append(Row(old: nil, new: new.number, text: new.text, highlights: added, group: group)) }
      }
      i = left.upperBound; j = right.upperBound
    }
    while i < a.count { rows.append(unchanged()); i += 1; j += 1 }
  }
}

enum NoteHomeOwner {
  static func directoryID(_ id: String) -> String? {
    let prefix = "ys-home-v1:directory:"
    guard id.hasPrefix(prefix), id.count > prefix.count else { return nil }
    return String(id.dropFirst(prefix.count))
  }
}

enum NoteHistoryPeriod: Int, CaseIterable {
  case today, yesterday, earlier

  static func classify(_ date: Date?, now: Date, calendar: Calendar = .current) -> Self {
    guard let date else { return .earlier }
    if calendar.isDate(date, inSameDayAs: now) { return .today }
    if let previous = calendar.date(byAdding: .day, value: -1, to: now),
       calendar.isDate(date, inSameDayAs: previous) { return .yesterday }
    return .earlier
  }
}

enum NoteTaskLink {
  enum Change {
    case detach, create
    case manual(id: String, title: String, status: String)
  }

  static func change(_ action: Change, blockId: String, in document: [String: JSONValue]) -> [String: JSONValue]? {
    var changed = false
    func visit(_ value: JSONValue) -> JSONValue {
      guard case .object(var block) = value, !changed else { return value }
      if case .string(blockId) = block["id"], case .string("task_list_item") = block["type"],
         case .object(var props) = block["props"] {
        switch action {
        case .detach:
          guard case .string = props["boundTaskId"] else { return value }
          props["boundTaskId"] = nil
          props["boundTaskTitle"] = nil
          props["bindingState"] = .string("detached")
          props["reopenStatus"] = .string("staged")
        case .create, .manual:
          if case .string = props["boundTaskId"] { return value }
          props["boundTaskTitle"] = nil
          props["bindingState"] = .string("active")
          if case let .manual(id, title, status) = action {
            guard !id.isEmpty else { return value }
            props["boundTaskId"] = .string(id)
            props["boundTaskTitle"] = .string(title)
            props["bindingState"] = .string("manual")
            props["checked"] = .bool(status == "done")
            props["reopenStatus"] = .string(status == "done" ? "staged" : status)
          }
        }
        block["props"] = .object(props)
        changed = true
      } else if case .array(let children) = block["children"] {
        block["children"] = .array(children.map(visit))
      }
      return .object(block)
    }
    guard !blockId.isEmpty, case .array(let blocks) = document["blocks"] else { return nil }
    var next = document
    next["blocks"] = .array(blocks.map(visit))
    return changed ? next : nil
  }

  static func parentTask(_ blockId: String, in document: [String: JSONValue]) -> String? {
    func walk(_ value: JSONValue?, parent: String?) -> String? {
      guard case .array(let blocks) = value else { return nil }
      for case .object(let block) in blocks {
        if case .string(blockId) = block["id"] { return parent }
        var next = parent
        if case .string("task_list_item") = block["type"], case .object(let p) = block["props"],
           case .string(let task) = p["boundTaskId"], !task.isEmpty { next = task }
        if let found = walk(block["children"], parent: next) { return found }
      }
      return nil
    }
    return walk(document["blocks"], parent: nil)
  }

  static func target(blockId: String, document: [String: JSONValue]) -> String? {
    guard !blockId.isEmpty, case .array(let roots) = document["blocks"] else { return nil }
    var pending = roots
    while let value = pending.popLast() {
      guard case .object(let block) = value else { continue }
      if case .array(let children) = block["children"] { pending.append(contentsOf: children) }
      guard case .string(blockId) = block["id"],
            case .string("task_list_item") = block["type"],
            case .object(let props) = block["props"],
            case .string(let task) = props["boundTaskId"], !task.isEmpty else { continue }
      if case .string(let state) = props["bindingState"], ["deleted", "detached"].contains(state) { return nil }
      return task
    }
    return nil
  }
}

enum NaturalReportPeriod: Int {
  case thisWeek = -1, lastWeek = -2, thisMonth = -3, lastMonth = -4

  var unit: Calendar.Component {
    switch self {
    case .thisWeek, .lastWeek: return .weekOfYear
    case .thisMonth, .lastMonth: return .month
    }
  }

  func range(today: Date, monday: Bool, calendar: Calendar) -> DateInterval? {
    var cal = calendar
    cal.firstWeekday = monday ? 2 : 1
    guard let current = unit == .weekOfYear ? cal.civilWeek(containing: today) : cal.dateInterval(of: unit, for: today) else { return nil }
    switch self {
    case .thisWeek, .thisMonth:
      guard let tomorrow = cal.civilBoundary(adding: 1, to: today) else { return nil }
      return DateInterval(start: current.start, end: tomorrow)
    case .lastWeek, .lastMonth:
      guard let start = cal.civilBoundary(unit, adding: -1, to: current.start) else { return nil }
      return DateInterval(start: start, end: current.start)
    }
  }
}

struct FocusReport {
  typealias Project = IOSFocusBreakdown.Project
  struct Bucket: Identifiable {
    let id: Date
    var last: Date
    var minutes = 0.0
    var sessions = 0
  }
  let projects: [Project]
  let unassigned: Project?
  let minutes: Double
  let sessions: Int
  private let days: [String: IOSFocusBreakdown.Day]

  static func intensity(_ value: Double, peak: Double) -> Int {
    guard value > 0, peak > 0 else { return 0 }
    return Int(ceil(4 * min(1, value / peak)))
  }

  init(_ report: IOSFocusBreakdown) {
    let rows = report.projectTotals ?? []
    projects = rows.filter { !$0.projectId.isEmpty }.sorted {
      $0.minutes == $1.minutes ? $0.projectId < $1.projectId : $0.minutes > $1.minutes
    }
    unassigned = rows.first { $0.projectId.isEmpty }
    minutes = rows.reduce(0) { $0 + $1.minutes }
    sessions = rows.reduce(0) { $0 + $1.sessions }
    days = Dictionary((report.days ?? []).map { ($0.date, $0) }, uniquingKeysWith: { _, last in last })
  }

  static func range(days: Int, from: Date, through: Date, now: Date, calendar: Calendar = .current, monday: Bool = false) -> DateInterval? {
    let today = calendar.startOfDay(for: now)
    if let period = NaturalReportPeriod(rawValue: days) {
      return period.range(today: today, monday: monday, calendar: calendar)
    }
    guard let earliest = calendar.civilBoundary(adding: -364, to: today) else { return nil }
    let last = days == 0 ? calendar.startOfDay(for: through) : today
    let start = days == 0 ? calendar.startOfDay(for: from) : calendar.civilBoundary(adding: 1-days, to: today)
    guard let start, start >= earliest, start <= last, last <= today,
          let end = calendar.civilBoundary(adding: 1, to: last) else { return nil }
    return DateInterval(start: start, end: end)
  }

  // Resolve each local date once. Switching units or opening a sheet can
  // then reuse all three ordered series without formatting the year again.
  struct Series {
    let daily, weekly, monthly: [Bucket]
    func values(unit: Int) -> [Bucket] { unit == 1 ? weekly : unit == 2 ? monthly : daily }
  }

  func series(interval: DateInterval, monday: Bool, zone: TimeZone = .current) -> Series {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = calendar
    formatter.timeZone = zone
    formatter.dateFormat = "yyyy-MM-dd"
    var daily: [Bucket] = [], weekly: [Bucket] = [], monthly: [Bucket] = []
    func append(_ day: Bucket, to result: inout [Bucket], boundary: Bool) {
      if result.isEmpty || boundary { result.append(day); return }
      let index = result.count - 1
      result[index].last = day.id
      result[index].minutes += day.minutes
      result[index].sessions += day.sessions
    }
    var date = interval.start
    while date < interval.end {
      let value = days[formatter.string(from: date)]
      let day = Bucket(id: date, last: date, minutes: value?.minutes ?? 0, sessions: value?.sessions ?? 0)
      daily.append(day)
      let components = calendar.dateComponents([.weekday, .day], from: date)
      append(day, to: &weekly, boundary: components.weekday == (monday ? 2 : 1))
      append(day, to: &monthly, boundary: components.day == 1)
      guard let next = calendar.civilBoundary(adding: 1, to: date), next > date else { break }
      date = next
    }
    return Series(daily: daily, weekly: weekly, monthly: monthly)
  }

  func buckets(interval: DateInterval, unit: Int, monday: Bool, zone: TimeZone = .current) -> [Bucket] {
    series(interval: interval, monday: monday, zone: zone).values(unit: unit)
  }
}

struct PeriodReportDocument {
  let title, scope: String
  let lines: [(String, String)]

  static func plain(_ text: String) -> String {
    text.split(whereSeparator: { $0.isNewline }).joined(separator: " ").map {
      "\\\u{60}*_[]<>|".contains($0) ? "\\" + String($0) : String($0)
    }.joined()
  }

  var markdown: String {
    let rows = lines.map { "- **" + Self.plain($0.0) + "**  " + Self.plain($0.1) }
    return ["## " + Self.plain(title), Self.plain(scope), rows.joined(separator: "\n")].joined(separator: "\n\n")
  }

  static func comparison(current: Int, previous: Int, minutes: Double, priorMinutes: Double,
                         includesToday: Bool) -> String {
    if includesToday {
      return String(format: String(localized: "上期完成 %lld 项，推进 %.1f 分钟。本期含未结束的今天。"), previous, priorMinutes)
    }
    return String(format: String(localized: "完成变化 %+lld 项，推进变化 %+.1f 分钟"), current - previous, minutes - priorMinutes)
  }

  static func make(title: String, projects: String, previousSpan: String, includesToday: Bool,
                   query: TaskReportQuery, tasks: IOSTaskReport, review: IOSTaskReport.Review,
                   groups: [IOSTaskReport.Comparison], focus: IOSPeriodFocus,
                   breakdown: IOSFocusBreakdown, habits: KernelClient.PeriodHabits) -> Self? {
    guard let now = focus.period(0), let prior = focus.period(1) else { return nil }
    let type = query.scope == "ordinary" ? String(localized: "普通任务") :
      query.scope == "recurring" ? String(localized: "重复任务") : String(localized: "全部任务")
    var filters = [projects, type]
    if !query.scope.isEmpty { filters.append(String(localized: "推进和习惯不按任务类型筛选")) }
    let days = tasks.trend.days ?? []
    let completed = tasks.weekCompletedCards - tasks.todayCompletedCards
    let previous = tasks.monthCompletedCards - tasks.weekCompletedCards
    var lines: [(String, String)] = []
    lines.append((String(localized: "任务"), String(format: String(localized: "新增 %lld 项，其中自动生成 %lld 项，完成 %lld 项"),
      days.reduce(0) { $0 + $1.created }, days.reduce(0) { $0 + $1.generated }, completed)))
    let active = (breakdown.days ?? []).filter { $0.minutes > 0 }.count
    lines.append((String(localized: "推进"), String(format: String(localized: "%lld 次，共 %.1f 分钟，活跃 %lld 天"),
      now.sessions, now.minutes, active)))
    lines.append((String(localized: "对比"), previousSpan + " · " + comparison(current: completed, previous: previous,
      minutes: now.minutes, priorMinutes: prior.minutes, includesToday: includesToday)))
    let counts = review.counts
    let median = (counts["duration"] ?? 0) > 0 ? String(format: String(localized: "%.1f 分钟"), review.medianMinutes) : "—"
    var quality = [String(localized: "按时完成率") + " " + TaskReportQuery.rate(counts["onTime"] ?? 0, other: counts["late"] ?? 0),
                   String(localized: "处理周期中位数") + " " + median]
    if query.scope != "ordinary" {
      quality.append(String(localized: "重复任务完成率") + " " + TaskReportQuery.rate(counts["instanceDone"] ?? 0, other: counts["instanceOpen"] ?? 0))
    }
    lines.append((String(localized: "完成质量"), quality.joined(separator: " · ")))
    let top = groups.filter { $0.completed > 0 }.sorted { $0.completed > $1.completed }.prefix(3)
    if !top.isEmpty {
      lines.append((String(localized: "完成最多"), top.map {
        ($0.title.isEmpty ? String(localized: "未分配") : $0.title) + " × " + String($0.completed)
      }.joined(separator: " · ")))
    }
    let minutes = (breakdown.projectTotals ?? []).filter { $0.minutes > 0 }.sorted { $0.minutes > $1.minutes }.prefix(3)
    if !minutes.isEmpty {
      lines.append((String(localized: "推进最多"), minutes.map { row in
        let fallback = row.projectId.isEmpty ? String(localized: "未分配") : String(localized: "已移除的项目")
        return (row.title.isEmpty ? fallback : row.title) + " " + String(format: String(localized: "%.1f 分钟"), row.minutes)
      }.joined(separator: " · ")))
    }
    if habits.planned > 0 {
      lines.append((String(localized: "习惯完成率"), TaskReportQuery.rate(Int(habits.completed), other: Int(habits.planned - habits.completed))))
    }
    lines.append((String(localized: "当前待跟进"), String(format: String(localized: "当前过期 %lld 项，其中重要 %lld 项"), tasks.overdue, tasks.importantOverdue)))
    return Self(title: title, scope: filters.joined(separator: " · "), lines: lines)
  }
}

struct TaskReportQuery {
  static func rate(_ value: Int, other: Int) -> String {
    guard value + other > 0 else { return "—" }
    return (Double(value) / Double(value + other)).formatted(.percent.precision(.fractionLength(0...1)))
  }

  let projects: [String]
  let scope, now: String
  let boundaries: [Date]
  let bounds, windows: [String]
  let comparisons: [Date]
  let calendar: Calendar

  init?(interval: DateInterval, projects: [String], scope: String, clock: Date = Date(), calendar: Calendar = .current, period: NaturalReportPeriod? = nil) {
    var days = [interval.start]
    while let last = days.last, last < interval.end {
      guard days.count <= 365, let next = calendar.civilBoundary(adding: 1, to: last), next > last else { return nil }
      days.append(next)
    }
    guard days.count > 1, days.last == interval.end else { return nil }
    let length = days.count - 1
    self.projects = Array(Set(projects)).sorted()
    self.scope = scope
    self.calendar = calendar
    let local = DateFormatter()
    local.locale = Locale(identifier: "en_US_POSIX")
    local.calendar = Calendar(identifier: .gregorian)
    local.timeZone = calendar.timeZone
    local.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
    now = local.string(from: clock)
    let utc = ISO8601DateFormatter()
    utc.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let periods = [interval.end, interval.start] + (1...2).compactMap {
      calendar.civilBoundary(period?.unit ?? .day, adding: -$0 * (period == nil ? length : 1), to: interval.start)
    }
    guard periods.count == 4 else { return nil }
    boundaries = days
    comparisons = periods
    bounds = days.map(utc.string(from:))
    windows = periods.map(utc.string(from:))
  }

  struct Bucket: Identifiable {
    let id: Int
    var end: Int
    var created = 0, completed = 0, generated = 0
  }

  func buckets(_ days: [IOSTaskReport.Day], unit: Int, monday: Bool) -> [Bucket] {
    let values = Dictionary(days.map { ($0.index, $0) }, uniquingKeysWith: { _, last in last })
    var result: [Bucket] = []
    for index in 0..<(boundaries.count - 1) {
      let day = boundaries[index]
      let split = unit == 1 ? calendar.component(.weekday, from: day) == (monday ? 2 : 1)
        : unit == 2 ? calendar.component(.day, from: day) == 1 : true
      if result.isEmpty || split { result.append(Bucket(id: index, end: index + 1)) }
      let last = result.count - 1
      result[last].end = index + 1
      if let value = values[index] {
        result[last].created += value.created
        result[last].completed += value.completed
        result[last].generated += value.generated
      }
    }
    return result
  }
}

enum StatisticsTab: Int, CaseIterable {
  case overview, tasks, focus, projects, tags, review

  static func tab(for mode: String) -> Self {
    switch mode {
    case "trend", "backlog": return .tasks
    case "focus": return .focus
    case "project", "board": return .projects
    case "tag": return .tags
    case "review": return .review
    default: return .overview
    }
  }

  func adjacent(dx: CGFloat, dy: CGFloat) -> Self? {
    guard abs(dx) >= 52, abs(dx) > abs(dy) * 1.6 else { return nil }
    return Self(rawValue: rawValue + (dx < 0 ? 1 : -1))
  }
}

func statisticsBoardTitle(_ title: String) -> String {
  let inbox = String(localized: "收件箱")
  if title.lowercased().hasPrefix("__yishankanban_project_inbox__:") { return inbox }
  return title.replacingOccurrences(of: "__YISHANKANBAN_INBOX__", with: inbox, options: [.caseInsensitive, .anchored, .backwards])
}

struct TaskComparisonRow: Identifiable {
  let id: String
  let title: String
  let counts: IOSTaskReport.Comparison?
  let minutes: Double

  func value(_ metric: String) -> Double {
    switch metric {
    case "minutes": return minutes
    case "created": return Double(counts?.created ?? 0)
    case "started": return Double(counts?.started ?? 0)
    case "important": return Double(counts?.important ?? 0)
    case "overdue": return Double(counts?.overdue ?? 0)
    default: return Double(counts?.completed ?? 0)
    }
  }

  static func rows(_ groups: [IOSTaskReport.Comparison], focus: [IOSFocusBreakdown.Project],
                   tags: Bool, boards: Bool = false, search: String, metric: String, descending: Bool) -> [Self] {
    let tasks = Dictionary(groups.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    let credits = Dictionary(focus.map { ($0.projectId, $0) }, uniquingKeysWith: { _, last in last })
    let keys = tags ? Set(tasks.keys) : Set(tasks.keys).union(credits.keys)
    let text = search.trimmingCharacters(in: .whitespacesAndNewlines)
    var result: [Self] = []
    for id in keys {
      let item = tasks[id]
      let time = tags ? nil : credits[id]
      var name = item?.title ?? time?.title ?? ""
      if boards { name = statisticsBoardTitle(name) }
      if name.isEmpty {
        if tags { name = String(localized: "未打标签") }
        else { name = id.isEmpty ? String(localized: "未分配") : String(localized: "已移除的项目") }
      }
      if text.isEmpty || name.localizedCaseInsensitiveContains(text) {
        result.append(Self(id: id, title: name, counts: item, minutes: time?.minutes ?? 0))
      }
    }
    return result.sorted { a, b in
      let x = a.value(metric), y = b.value(metric)
      if x != y { return descending ? x > y : x < y }
      let order = a.title.localizedStandardCompare(b.title)
      return order == .orderedSame ? a.id < b.id : order == .orderedAscending
    }
  }
}
