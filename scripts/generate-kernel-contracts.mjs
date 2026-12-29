import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const sourcePath = path.join(root, 'contracts/kernel/v1/schema.json')
const schema = JSON.parse(fs.readFileSync(sourcePath, 'utf8'))
const definitions = schema.$defs
const operations = schema['x-operations']
const generatedNotice = '// Generated from contracts/kernel/v1/schema.json. Do not edit.\n'

function refName(ref) { return ref.split('/').at(-1) }
function nullableType(value) { return Array.isArray(value.type) && value.type.includes('null') }
function tsType(value) {
  if (value.$ref) return refName(value.$ref)
  if (value.anyOf) return value.anyOf.map(tsType).join(' | ')
  if (value.enum) return value.enum.map((item) => JSON.stringify(item)).join(' | ')
  const types = Array.isArray(value.type) ? value.type : [value.type]
  const mapped = types.map((type) => type === 'string' ? 'string' : type === 'integer' || type === 'number' ? 'number'
    : type === 'boolean' ? 'boolean' : type === 'null' ? 'null' : type === 'array' ? (() => {
      const item = tsType(value.items)
      return `${item.includes(' | ') ? `(${item})` : item}[]`
    })()
      : type === 'object' ? (value.properties ? objectTs(value) : 'Record<string, unknown>') : 'unknown')
  return mapped.join(' | ')
}
function objectTs(value) {
  const required = new Set(value.required || [])
  return `{ ${Object.entries(value.properties || {}).map(([key, item]) => `${JSON.stringify(key)}${required.has(key) ? '' : '?'}: ${tsType(item)}`).join('; ')} }`
}
function swiftType(value) {
  if (value.$ref) return refName(value.$ref)
  if (value.anyOf) {
    const concrete = value.anyOf.find((item) => item.type !== 'null')
    return `${swiftType(concrete)}?`
  }
  const nullable = nullableType(value)
  const type = Array.isArray(value.type) ? value.type.find((item) => item !== 'null') : value.type
  const mapped = type === 'string' ? 'String' : type === 'integer' ? 'Int64' : type === 'number' ? 'Double'
    : type === 'boolean' ? 'Bool' : type === 'array' ? `[${swiftType(value.items)}]`
      : type === 'object' ? '[String: JSONValue]' : 'JSONValue'
  return mapped + (nullable ? '?' : '')
}

let ts = generatedNotice
ts += `export const KERNEL_PROTOCOL_VERSION = ${schema['x-protocol-version']} as const\n\n`
ts += `export const KERNEL_V1_OPERATIONS = ${JSON.stringify(operations, null, 2)} as const\n\n`
ts += 'export type KernelV1OperationId = typeof KERNEL_V1_OPERATIONS[number]["id"]\n\n'
for (const [name, definition] of Object.entries(definitions)) {
  if (definition.enum) ts += `export type ${name} = ${tsType(definition)}\n\n`
  else ts += `export interface ${name} ${objectTs(definition)}\n\n`
}

let swift = generatedNotice
swift += 'import Foundation\n\n'
swift += `public let kernelProtocolVersion: Int = ${schema['x-protocol-version']}\n\n`
const mobileOperations = [...operations, ...schema['x-embedded-operations']]
for (const field of ['id', 'mobile']) {
  const values = mobileOperations.map(op => op[field])
  if (values.some(value => !value) || new Set(values).size !== values.length) throw Error('Invalid kernel operation ' + field)
}
swift += 'public enum KernelOperation: String, Sendable {\n'
for (const op of mobileOperations) swift += `  case ${op.id} = ${JSON.stringify(op.mobile)}\n`
swift += '}\n\n'
swift += `public indirect enum JSONValue: Codable, Sendable {
  case string(String), number(Double), bool(Bool), object([String: JSONValue]), array([JSONValue]), null
  public init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() { self = .null }
    else if let value = try? container.decode(Bool.self) { self = .bool(value) }
    else if let value = try? container.decode(Double.self) { self = .number(value) }
    else if let value = try? container.decode(String.self) { self = .string(value) }
    else if let value = try? container.decode([String: JSONValue].self) { self = .object(value) }
    else { self = .array(try container.decode([JSONValue].self)) }
  }
  public func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .string(let value): try container.encode(value)
    case .number(let value): try container.encode(value)
    case .bool(let value): try container.encode(value)
    case .object(let value): try container.encode(value)
    case .array(let value): try container.encode(value)
    case .null: try container.encodeNil()
    }
  }
}

`
for (const [name, definition] of Object.entries(definitions)) {
  if (definition.enum) {
    swift += `public enum ${name}: String, Codable, Sendable {\n`
    for (const item of definition.enum) {
      const caseName = item.replace(/[^a-zA-Z0-9]+(.)?/g, (_, next) => next ? next.toUpperCase() : '').replace(/^[0-9]/, '_$&')
      swift += `  case ${caseName} = ${JSON.stringify(item)}\n`
    }
    swift += '}\n\n'
    continue
  }
  swift += `public struct ${name}: Codable, Sendable {\n`
  const required = new Set(definition.required || [])
  const fields = []
  for (const [key, value] of Object.entries(definition.properties || {})) {
    let type = swiftType(value)
    if (!required.has(key) && !type.endsWith('?')) type += '?'
    swift += `  public let ${key}: ${type}\n`
    fields.push({ key, type, defaultNil: value["x-swift-default-nil"] === true && !required.has(key) })
  }
  swift += `  public init(${fields.map(({ key, type, defaultNil }) => `${key}: ${type}${defaultNil ? " = nil" : ""}`).join(', ')}) {\n`
  for (const { key } of fields) swift += `    self.${key} = ${key}\n`
  swift += '  }\n'
  swift += '}\n\n'
}
swift += 'public struct KernelSuccess<Value: Codable & Sendable>: Codable, Sendable { public let ok: Bool; public let data: Value }\n'
swift += 'public struct KernelFailure: Codable, Sendable { public let ok: Bool; public let error: KernelError }\n'

const version = schema['x-workspace-version']
const localFields = schema['x-local-page-fields']
if (!Array.isArray(localFields) || !localFields.length || localFields.some(k => !/^[a-zA-Z]+$/.test(k))) throw Error('Invalid local page policy')
ts += `\nexport const localPageFields = ${JSON.stringify(localFields)} as const\n`
const keys = schema['x-shared-preferences']
if (!Number.isSafeInteger(version) || version <= 0 || !Array.isArray(keys) || !keys.length ||
    keys.some(key => typeof key !== 'string' || !/^[a-z_]+$/.test(key)) || new Set(keys).size !== keys.length) {
  throw new Error('Invalid workspace policy')
}
ts += `\nexport const workspaceSchemaVersion = ${version}\nexport const sharedPreferenceKeys = ${JSON.stringify(keys)} as const\n`
swift += `\npublic enum WorkspacePolicy {\n  public static let schemaVersion = ${version}\n  public static let sharedPreferences = ${JSON.stringify(keys)}\n}\n`
const go = generatedNotice + `package workspace\n\nconst workspaceSchemaVersion = ${version}\nconst localPageFields = "${localFields.join(',')}"\nconst sharedPreferenceKeys = "${keys.join(',')}"\n`
const calendarSQL = fs.readFileSync(path.join(root, 'kernel/internal/workspace/calendar_slots.sql'), 'utf8')
const outputs = new Map([
  [path.join(root, 'src/main/storage/calendarSlots.generated.ts'), generatedNotice + 'export const calendarSlotsSQL = `' + calendarSQL + '`\n'],
  [path.join(root, 'kernel/internal/workspace/policy_generated.go'), go],
  [path.join(root, 'src/application/kernel/generated/v1.ts'), ts],
  [path.join(root, 'native/ios/YishanKanbanKernelContract/Sources/YishanKanbanKernelContract/KernelV1.generated.swift'), swift]
])
if (process.argv.includes('--check')) {
  const stale = [...outputs].filter(([filename, value]) => !fs.existsSync(filename) || fs.readFileSync(filename, 'utf8') !== value)
  if (stale.length) {
    console.error(`Generated Kernel contracts are stale: ${stale.map(([filename]) => path.relative(root, filename)).join(', ')}`)
    process.exit(1)
  }
  console.log('Generated Kernel contracts are current.')
} else {
  for (const [filename, value] of outputs) {
    fs.mkdirSync(path.dirname(filename), { recursive: true })
    fs.writeFileSync(filename, value)
  }
  console.log(`Generated ${[...outputs.keys()].map((filename) => path.relative(root, filename)).join(' and ')}`)
}
