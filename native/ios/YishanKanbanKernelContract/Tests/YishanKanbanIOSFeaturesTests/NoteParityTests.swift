@testable import YishanKanbanIOSFeatures
import YishanKanbanKernelContract
import XCTest

final class NoteParityTests: XCTestCase {
  func testCrashRecoveryRequiresExactBaseAndIsolatedNote() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let alias = root.appendingPathComponent("alias")
    try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: root)
    let history = root.appendingPathComponent("a.json")
    try Data().write(to: history)
    XCTAssertEqual(NoteCrashDraft.workspaceKey(path: alias.appendingPathComponent("a.json").path, root: root),
                   NoteCrashDraft.workspaceKey(path: history.path, root: root))
    XCTAssertNotEqual(NoteCrashDraft.workspaceKey(path: root.appendingPathComponent("other.json").path, root: root),
                      NoteCrashDraft.workspaceKey(path: history.path, root: root))
    let file = NoteCrashDraft.file(history: history, note: "one")
    let base: [String: JSONValue] = ["text": .string("原文")]
    let next: [String: JSONValue] = ["text": .string("新内容")]
    let draft = NoteCrashDraft(revision: 3, baseHash: try NoteCrashDraft.hash(base), document: next)
    NoteCrashDraft.write(draft, at: file)
    let saved = try XCTUnwrap(NoteCrashDraft.load(at: file))
    XCTAssertTrue(saved.matches(base, revision: 3))
    XCTAssertFalse(saved.matches(next, revision: 3))
    XCTAssertFalse(saved.matches(base, revision: 4))
    XCTAssertNil(try NoteCrashDraft.load(at: NoteCrashDraft.file(history: history, note: "two")))
    XCTAssertNil(try NoteCrashDraft.load(at: NoteCrashDraft.file(history: root.appendingPathComponent("b.json"), note: "one")))
    NoteCrashDraft.write(draft, at: file)
    NoteCrashDraft.write(nil, at: file)
    XCTAssertNil(try NoteCrashDraft.load(at: file))
  }

  func testContinuousInputNeverDefersPastThreeSeconds() {
    var plan = NoteSavePlan(now: 0, deadline: nil)
    XCTAssertEqual(plan.nanoseconds, 1_000_000_000)
    for index in 1...18 {
      let now = Double(index) * 0.17
      plan = NoteSavePlan(now: now, deadline: plan.deadline)
      XCTAssertEqual(plan.deadline, 3)
      XCTAssertLessThanOrEqual(Double(plan.nanoseconds) / 1e9, max(0, 3 - now))
    }
    XCTAssertEqual(plan.nanoseconds, 0)
    XCTAssertEqual(NoteSavePlan(now: 4, deadline: nil).deadline, 7)
  }

  func testDesktopFieldsAndUnknownData() throws {
    let root = (0..<6).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    let fixture = try Data(contentsOf: root.appendingPathComponent("tests/fixtures/note-parity-fields.json"))
    let raw = try JSONDecoder().decode(JSONValue.self, from: fixture)
    let doc: [String:JSONValue] = ["blocks": .array([.object([
      "id":.string("first"), "props":.object(["noteFields":raw, "future":.bool(true)])
    ])])]
    let original = try XCTUnwrap(MobileNoteFields.read(doc))
    XCTAssertEqual(Set(original.properties.map(\.type)), Set(MobileNoteFields.types))
    var edited = original
    edited.tags.append("新增")
    let result = try XCTUnwrap(edited.applying(to: doc, expected: original))
    XCTAssertEqual(MobileNoteFields.read(result), edited)
    XCTAssertNil(edited.applying(to: result, expected: original))
    guard case .array(let roots) = result["blocks"], case .object(let first) = roots.first,
          case .object(let props) = first["props"], case .bool(true) = props["future"] else { return XCTFail() }
    guard case .object(var newer) = raw else { return XCTFail() }
    newer["unknown"] = .bool(true)
    XCTAssertNil(MobileNoteFields.read(["blocks":.array([.object(["props":.object(["noteFields":.object(newer)])])])]))
  }

  func testNestedMentionsAndAssets() throws {
    let data = Data(#"""
    {"blocks":[{"id":"a","children":[{"id":"b","content":[
      {"type":"text","text":"今天复盘结果"},
      {"type":"image","id":"pic","props":{"src":"asset"}},
      {"type":"entity_reference","targetType":"note","targetId":"other","label":"复盘"}
    ]}]}]}
    """#.utf8)
    let doc = try JSONDecoder().decode([String:JSONValue].self, from: data)
    func scan(_ payload: [String:JSONValue], images: Bool = false) -> [NoteDiscoveryHit] {
      NoteDiscoveryHit.scan(payload, noteId: "n", title: "来源", terms: ["复盘"], images: images)
    }
    XCTAssertEqual(scan(doc).map(\.block), ["b"])
    XCTAssertEqual(NoteCatalog.firstBlock(doc, matching: "复盘结果"), "b")
    XCTAssertNil(NoteCatalog.firstBlock(doc, matching: "没有匹配"))
    let hit = try XCTUnwrap(scan(doc).first)
    let updated = try XCTUnwrap(hit.linking(doc, to: "target"))
    XCTAssertNil(hit.linking(updated, to: "target"))
    XCTAssertTrue(scan(updated).isEmpty)
    XCTAssertEqual(scan(updated, images: true).map(\.asset), ["asset"])
    let text = String(decoding: try JSONEncoder().encode(updated), as: UTF8.self)
    for part in ["今天","结果","target","other","pic"] { XCTAssertTrue(text.contains(part)) }
  }

  func testVirtualGroupOnlyForActiveOrigins() {
    let roots = ["one", "ordinary", "two", "detached"]
    func sections(_ active: Set<String>) -> [NoteTaskSection<String>] {
      NoteTaskSection.ordered(roots, active: active, identity: { $0 },
        origin: { ["one","two"].contains($0) ? "n" : nil })
    }
    XCTAssertEqual(sections(["n"]).map(\.items), [["one","two"],["ordinary"],["detached"]])
    XCTAssertEqual(sections([]).flatMap(\.items), roots)
    XCTAssertTrue(sections([]).compactMap(\.note).isEmpty)
  }
}
