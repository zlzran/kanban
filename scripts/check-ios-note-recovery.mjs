import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import vm from 'node:vm'
import { randomUUID } from 'node:crypto'

const view = readFileSync(new URL('../native/ios/YishanKanbanKernelContract/Sources/YishanKanbanIOSFeatures/YishanKanbanWorkspaceView.swift', import.meta.url), 'utf8')
const sync = readFileSync(new URL('../native/ios/YishanKanbanKernelContract/Sources/YishanKanbanIOSFeatures/YishanKanbanS3Sync.swift', import.meta.url), 'utf8')
assert(view.includes('.interactiveDismissDisabled(card.cardType == .note || busy || panelDirty || needsConfirmation || panelFailed)'), 'Notes must not bypass draft capture through swipe dismissal')
function swift(code) {
  const result = spawnSync('swift', ['-module-cache-path', '/tmp/yishankanban-review-swift-cache', '-'], { input: code, encoding: 'utf8', timeout: 60000 })
  assert.equal(result.status, 0, result.stderr || String(result.error))
  return result.stdout
}
const start = view.indexOf('    private static func html(payload: String, folds: String, reading: String) -> String {')
assert(start >= 0)
const htmlFunction = view.slice(start, view.indexOf('\n    }', start) + 6).replace('private static func', 'func')
const original = { version: 1, documentId: 'note', blocks: [
  { id: 'todo', type: 'task_list_item', props: { checked: true, boundTaskId: 'task' }, content: [{ type: 'text', text: '中文待办' }] },
  { id: 'paragraph', type: 'paragraph', content: [{ type: 'text', text: '第一行' }, { type: 'line_break' }, { type: 'text', text: '第二行' }] }
] }
const imageSource = 'yishankanban-attachment://image/' + 'a'.repeat(64) + '.png'
const mixed = { id: 'nested', type: 'paragraph', metadata: { name: '来源' }, content: [
  { type: 'text', text: '富文本', marks: [{ type: 'bold' }], future: { color: 'blue' } },
  { type: 'image', id: 'image-1', props: { src: imageSource, ratio: 0.5 }, metadata: { memo: '图' } },
  { type: 'entity_reference', targetType: 'note_block', targetId: 'todo', label: '打开待办' },
  { type: 'text', text: '尾部', future: 1 }
] }
original.blocks[0].children = [mixed]
const payload = Buffer.from(JSON.stringify(original)).toString('base64')
const html = swift(`${htmlFunction}\nprint(html(payload: "${payload}", folds: "${Buffer.from('[]').toString('base64')}", reading: "bnVsbA=="))`)
const js = html.match(/<script>([\s\S]*?)<\/script>/)[1]
new vm.Script(js)
const elements = []
function element() {
  const el = { children: [], dataset: {}, style: {}, scrollIntoView() { this.revealed = true },
    classList: { add() {}, remove() {} }, appendChild(child) { this.children.push(child) }, replaceChildren() { this.children = [] } }
  elements.push(el)
  return el
}
const root = element()
const followed = []
const events = {}, messages = [], timers = new Map()
let tick = 0
const context = vm.createContext({ atob, Uint8Array, TextDecoder, crypto: { randomUUID }, setTimeout(fn, ms) { timers.set(++tick, { fn, ms }); return tick }, clearTimeout(id) { timers.delete(id) },
  document: { addEventListener(name, fn) { events[name] = fn }, createElement: element, getElementById: () => root, body: { addEventListener() {} } },
  window: { webkit: { messageHandlers: { yishankanbanDocument: { postMessage(x) { messages.push(x) } }, yishankanbanReference: { postMessage(x) { followed.push(x) } } } } } })
vm.runInContext(js, context)
events.compositionstart()
vm.runInContext('emit()', context)
assert.equal(vm.runInContext('composing', context), true)
events.compositionend()
const pendingTimer = vm.runInContext('timer', context)
vm.runInContext('for(let i=0;i<60;i++) emit()', context)
assert.equal(vm.runInContext('timer', context), pendingTimer)
assert.equal(timers.get(pendingTimer).ms, 100)
timers.get(pendingTimer).fn()
assert.deepEqual(JSON.parse(messages.at(-1)), original)
assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(doc)', context)), original)
assert.equal(vm.runInContext("revealBlock('nested')", context), true)
assert.equal(elements.find(el => el.dataset.id === 'nested').revealed, true)
assert.equal(vm.runInContext("revealBlock('missing')", context), false)
assert.equal(elements.find(el => el.src === imageSource).style.width, '50%')
assert.equal(vm.runInContext("imageNode({props:{src:'https://example.org/test.png'}}).src", context), undefined)
elements.find(el => el.textContent === '打开待办').onclick()
assert.deepEqual({ ...followed[0] }, { type: 'note_block', id: 'todo' })
const marked = elements.find(el => el.textContent === '富文本')
marked.innerText = '更新富文本'
marked.oninput()
const adjacent = elements.find(el => el.textContent === '尾部')
adjacent.innerText = '修改后'
adjacent.oninput()
const expected = structuredClone(mixed)
expected.content[0].text = '更新富文本'
expected.content[3].text = '修改后'
assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(doc.blocks[0].children[0])', context)), expected)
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
context.source = imageSource
vm.runInContext('insertImage(source)', context)
const withImage = JSON.parse(vm.runInContext('JSON.stringify(doc)', context))
const inserted = withImage.blocks.pop()
assert.deepEqual(withImage, edited)
assert.equal(inserted.type, 'image')
assert.ok(inserted.id)
assert.equal(inserted.props.src, imageSource)
assert.equal(inserted.props.ratio, 1)
assert.equal(vm.runInContext('hasTodo({children: [doc.blocks[3]]})', context), true)
assert.equal(vm.runInContext('hasTodo(doc.blocks[2])', context), false)
const pending = structuredClone(edited)
pending.blocks[3].props = { checked: true, boundTaskId: 'created', bindingState: 'active' }
context.pending = pending
events.compositionstart()
vm.runInContext("doc.blocks[3].content[0].text='continued typing'; receiveBindings(pending)", context)
assert.equal(vm.runInContext('doc.blocks[3].props?.boundTaskId', context), undefined)
events.compositionend()
timers.get(tick - 1).fn()
const live = JSON.parse(vm.runInContext('JSON.stringify(doc.blocks[3])', context))
assert.equal(live.content[0].text, 'continued typing')
assert.equal(live.props.checked, false)
assert.equal(live.props.boundTaskId, 'created')
const originalTodo = JSON.parse(vm.runInContext('JSON.stringify(doc.blocks[0])', context))
vm.runInContext('changeBlock(doc.blocks,0,2)', context)
const copy = JSON.parse(vm.runInContext('JSON.stringify(doc.blocks[1])', context))
assert.notEqual(copy.id, originalTodo.id)
assert.equal(copy.props.boundTaskId, undefined)
assert.notEqual(copy.children[0].id, 'nested')
assert.notEqual(copy.children[0].content[1].id, 'image-1')
assert.equal(copy.children[0].content[1].props.src, imageSource)
assert.deepEqual(copy.children[0].metadata, originalTodo.children[0].metadata)
assert.equal(copy.children[0].content[2].targetId, 'todo')
vm.runInContext('changeBlock(doc.blocks,1,-1)', context)
assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(doc.blocks[1])', context)), originalTodo)
vm.runInContext("insertReference('card','c-1','关联任务',false)", context)
assert.equal(vm.runInContext("doc.blocks.at(-1).content[0].targetId", context), 'c-1')
const requests = []
context.window.webkit.messageHandlers.yishankanbanEmbed = { postMessage(item) { requests.push(item.id) } }
vm.runInContext("insertReference('note_block','nested','嵌入块',true)", context)
assert.deepEqual(requests, ['nested'])
vm.runInContext("showEmbed('note_block','nested','来源','最新内容')", context)
assert.ok(elements.some(e => e.className === 'embed' && e.textContent.includes('最新内容')))
assert.equal(vm.runInContext("doc.blocks.at(-1).props.preview", context), undefined)

const captureStart = view.indexOf('  @MainActor private func captureLatestNoteDraft()')
const captureEnd = view.indexOf('\n  private static func focusDuration', captureStart)
const switchStart = view.indexOf('  @MainActor private func switchNote(', captureStart)
const flushStart = view.indexOf('  @MainActor private func flushNoteAndDismiss(', switchStart)
assert.ok(captureStart >= 0 && captureStart < switchStart && switchStart < flushStart && flushStart < captureEnd)
const methods = (view.slice(captureStart, switchStart) + view.slice(flushStart, captureEnd))
  .replaceAll('@MainActor private func', 'func').replace('#if os(iOS)', '#if true')
const publicationStart = sync.indexOf('enum IOSBootstrapPublication {')
const publication = sync.slice(publicationStart, sync.indexOf('\npublic struct YishanKanbanS3Settings', publicationStart))
swift(`import Foundation
${publication}
@MainActor final class Harness {
  enum CardType { case note }
  struct Card { var cardType: CardType = .note }
  struct Bridge { var value: [String: String]?; func snapshot() async -> [String: String]? { value } }
  var card = Card(), noteEditorBridge = Bridge(value: nil)
  var leaving = false
${view.slice(view.indexOf('  private func finishPresentation()'), view.indexOf('  private func closePanel()', view.indexOf('  private func finishPresentation()')))}
  var noteDraft: [String: String]? = nil
  var noteSaveTask: Task<Void, Never>? = nil
  var noteSaveStatus = "", noteSaveInFlight = false, noteIsDirty = false
  var confirmingDiscardNote = false, presented = true, saves = 0
  func saveNoteDraftIfNeeded() async { saves += 1 }
  func ready() { noteEditorBridge = Bridge(value: ["text": "latest draft"]) }
  func attemptSwitch(dirtyAfterSave: Bool) async -> Bool {
    noteIsDirty = dirtyAfterSave
    confirmingDiscardNote = false
    var switched = false
    await flushNoteAndDismiss { switched = true }
    precondition(presented && confirmingDiscardNote == dirtyAfterSave)
    return switched
  }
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
let drawer = await Harness()
await drawer.ready()
let blocked = await drawer.attemptSwitch(dirtyAfterSave: true)
let switched = await drawer.attemptSwitch(dirtyAfterSave: false)
precondition(!blocked && switched)
print("Bootstrap interruption and failed snapshot checks passed")
`)
console.log('iOS note HTML, block properties, failed-close capture and bootstrap publication checks passed.')
