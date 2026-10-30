import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import vm from 'node:vm'
import { randomUUID } from 'node:crypto'

const view = readFileSync(new URL('../native/ios/YishanKanbanKernelContract/Sources/YishanKanbanIOSFeatures/YishanKanbanWorkspaceView.swift', import.meta.url), 'utf8')
const sync = readFileSync(new URL('../native/ios/YishanKanbanKernelContract/Sources/YishanKanbanIOSFeatures/YishanKanbanS3Sync.swift', import.meta.url), 'utf8')
assert(view.includes('.interactiveDismissDisabled(card.cardType == .note)'), 'Notes must not bypass draft capture through swipe dismissal')
function swift(code) {
  const result = spawnSync('swift', ['-module-cache-path', '/tmp/yishankanban-review-swift-cache', '-'], { input: code, encoding: 'utf8', timeout: 60000 })
  assert.equal(result.status, 0, result.stderr || String(result.error))
  return result.stdout
}
const start = view.indexOf('    private static func html(payload: String) -> String {')
assert(start >= 0)
const htmlFunction = view.slice(start, view.indexOf('\n    }', start) + 6).replace('private static func', 'func')
const original = { version: 1, documentId: 'note', blocks: [
  { id: 'todo', type: 'task_list_item', props: { checked: true, boundTaskId: 'task' }, content: [{ type: 'text', text: '中文待办' }] },
  { id: 'paragraph', type: 'paragraph', content: [{ type: 'text', text: '第一行' }, { type: 'line_break' }, { type: 'text', text: '第二行' }] }
] }
const payload = Buffer.from(JSON.stringify(original)).toString('base64')
const html = swift(`${htmlFunction}\nprint(html(payload: "${payload}"))`)
const js = html.match(/<script>([\s\S]*?)<\/script>/)[1]
new vm.Script(js)
const elements = []
function element() {
  const el = { children: [], dataset: {}, classList: { add() {} }, appendChild(child) { this.children.push(child) }, replaceChildren() { this.children = [] } }
  elements.push(el)
  return el
}
const root = element()
const context = vm.createContext({ atob, Uint8Array, TextDecoder, crypto: { randomUUID }, setTimeout: () => 1, clearTimeout() {},
  document: { createElement: element, getElementById: () => root, body: { addEventListener() {} } },
  window: { webkit: { messageHandlers: { yishankanbanDocument: { postMessage() {} } } } } })
vm.runInContext(js, context)
assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(doc)', context)), original)
const checkbox = elements.find((el) => el.type === 'checkbox')
assert.equal(checkbox.checked, true)
checkbox.checked = false
checkbox.onchange()
const saved = JSON.parse(vm.runInContext('JSON.stringify(doc)', context))
assert.deepEqual(saved.blocks[0].props, { checked: false, boundTaskId: 'task' })
const paragraph = elements.find((el) => el.textContent === '第一行\n第二行')
paragraph.innerText = '修改后\n第二行'
paragraph.oninput()
vm.runInContext("addBlock('heading'); addBlock('task_list_item')", context)
const edited = JSON.parse(vm.runInContext('JSON.stringify(doc)', context))
assert.equal(edited.blocks[1].content[1].type, 'line_break')
assert.equal(edited.blocks[2].props.level, 2)
assert.equal(edited.blocks[3].props.checked, false)

const captureStart = view.indexOf('  @MainActor private func captureLatestNoteDraft()')
const captureEnd = view.indexOf('\n  private static func focusDuration', captureStart)
const methods = view.slice(captureStart, captureEnd).replaceAll('@MainActor private func', 'func').replace('#if os(iOS)', '#if true')
const publicationStart = sync.indexOf('enum IOSBootstrapPublication {')
const publication = sync.slice(publicationStart, sync.indexOf('\npublic struct YishanKanbanS3Settings', publicationStart))
swift(`import Foundation
${publication}
@MainActor final class Harness {
  enum CardType { case note }
  struct Card { var cardType: CardType = .note }
  struct Bridge { var value: [String: String]?; func snapshot() async -> [String: String]? { value } }
  var card = Card(), noteEditorBridge = Bridge(value: nil)
  var noteDraft: [String: String]? = nil
  var noteSaveTask: Task<Void, Never>? = nil
  var noteSaveStatus = "", noteSaveInFlight = false, noteIsDirty = false
  var confirmingDiscardNote = false, presented = true, saves = 0
  func saveNoteDraftIfNeeded() async { saves += 1 }
  func ready() { noteEditorBridge = Bridge(value: ["text": "latest draft"]) }
${methods}
}
enum Failure: Error { case interrupted }
func check() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
  defer { try? FileManager.default.removeItem(at: root) }
  let temporary = root.appendingPathComponent("download"), destination = root.appendingPathComponent("data.sqlite")
  let database = Data("original".utf8), metadata = Data("metadata".utf8), cursor = Data("cursor".utf8)
  try database.write(to: temporary)
  do {
    try await IOSBootstrapPublication.publish(temporary: temporary, destination: destination, metadata: metadata, cursor: cursor) { throw Failure.interrupted }
    fatalError("Interrupted restoration was published")
  } catch Failure.interrupted {}
  precondition(!FileManager.default.fileExists(atPath: destination.path))
  try await IOSBootstrapPublication.publish(temporary: temporary, destination: destination, metadata: metadata, cursor: cursor) {}
  let storedDatabase = try Data(contentsOf: destination)
  let storedCursor = try Data(contentsOf: root.appendingPathComponent(IOSBootstrapPublication.cursorFilename))
  precondition(storedDatabase == database && storedCursor == cursor)
  // An existing user database must never be overwritten by another attempt.
  try Data("replacement".utf8).write(to: temporary)
  do {
    try await IOSBootstrapPublication.publish(temporary: temporary, destination: destination, metadata: metadata, cursor: cursor) {}
    fatalError("Overwrote an existing database")
  } catch {}
  let preserved = try Data(contentsOf: destination)
  precondition(preserved == database)
}
try await check()
let harness = await Harness()
await harness.flushNoteAndDismiss()
let failed = await (harness.presented, harness.confirmingDiscardNote, harness.saves)
precondition(failed.0 && failed.1 && failed.2 == 0)
await harness.ready()
await harness.flushNoteAndDismiss()
let retried = await (harness.presented, harness.saves, harness.noteDraft)
precondition(!retried.0 && retried.1 == 1 && retried.2?["text"] == "latest draft")
print("Bootstrap interruption and failed snapshot checks passed")
`)
console.log('iOS note HTML, block properties, failed-close capture and bootstrap publication checks passed.')
