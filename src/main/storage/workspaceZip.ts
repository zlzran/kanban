import { portableWorkspaceComponent } from '../../shared/workspaceOrigin'
import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, open, rename, rm, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable, Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createDeflateRaw, createInflateRaw } from 'node:zlib'
import { mainLocalize } from '../system/localize'

const maxBytes = 2 * 1024 * 1024 * 1024
const tooLarge = () => new Error(mainLocalize('工作空间超过 ZIP 备份的 2 GB 解压大小限制', 'The workspace exceeds the 2 GB uncompressed ZIP backup limit'))
const damaged = () => new Error(mainLocalize('ZIP 备份内容已损坏', 'The ZIP backup contents are damaged'))

function measure(limit: number) {
  const result = { size: 0, crc: 0 }
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      result.size += chunk.length
      if (result.size > limit) return done(tooLarge())
      result.crc = crc32(chunk, result.crc)
      done(null, chunk)
    }
  })
  return { result, stream }
}

export async function writeZipBackup(target: string, files: Map<string, Buffer | string>, createdAt: Date, stagingDirectory = dirname(target)): Promise<void> {
  // The sandbox save panel can grant just the destination, without sibling access.
  const temp = join(stagingDirectory, `.backup-${randomUUID()}.tmp`)
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await createZip(file, files, createdAt)
      await file.sync()
    } finally { await file.close() }
    // Re-read every entry before replacing the user's previous backup.
    const staged = await open(temp, 'r')
    try { await extractEntries(staged, null, files.size) } finally { await staged.close() }
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

function zipDosDateTime(value: Date): { date: number; time: number } {
  const year = Math.max(1980, value.getFullYear())
  return {
    date: ((year - 1980) << 9) | ((value.getMonth() + 1) << 5) | value.getDate(),
    time: (value.getHours() << 11) | (value.getMinutes() << 5) | Math.floor(value.getSeconds() / 2)
  }
}
async function createZip(file: FileHandle, files: Map<string, Buffer | string>, createdAt: Date): Promise<void> {
  if (files.size > 65_535) throw new Error(mainLocalize('工作空间文件过多，无法导出 ZIP 备份', 'The workspace contains too many files to export as a ZIP backup'))
  let remaining = maxBytes
  const centralParts: Buffer[] = []
  let offset = 0
  const timestamp = zipDosDateTime(createdAt)
  for (const [name, data] of files) {
    const fileName = Buffer.from(name.replaceAll('\\', '/'), 'utf8')
    const method = 8
    const { result, stream } = measure(remaining)
    const headerSize = 30 + fileName.length
    let compressedSize = 0
    await file.writeFile(Buffer.alloc(headerSize))
    const source = typeof data === 'string' ? createReadStream(data) : Readable.from([data])
    await pipeline(source, stream, createDeflateRaw(), async chunks => {
      for await (const chunk of chunks) {
        await file.writeFile(chunk)
        compressedSize += chunk.length
      }
    })
    const { size, crc } = result
    remaining -= size
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(timestamp.time, 10)
    local.writeUInt16LE(timestamp.date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressedSize, 18)
    local.writeUInt32LE(size, 22)
    local.writeUInt16LE(fileName.byteLength, 26)
    local.writeUInt16LE(0, 28)
    const header = Buffer.concat([local, fileName])
    const written = await file.write(header, 0, header.length, offset)
    if (written.bytesWritten !== header.length) throw new Error(mainLocalize('无法写入备份文件', 'Could not write the backup file'))

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(timestamp.time, 12)
    central.writeUInt16LE(timestamp.date, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressedSize, 20)
    central.writeUInt32LE(size, 24)
    central.writeUInt16LE(fileName.byteLength, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, fileName)
    offset += local.byteLength + fileName.byteLength + compressedSize
  }
  const centralDirectory = Buffer.concat(centralParts)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.size, 8)
  end.writeUInt16LE(files.size, 10)
  end.writeUInt32LE(centralDirectory.byteLength, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  await file.writeFile(centralDirectory)
  await file.writeFile(end)
}

interface ZipEntry { name: string; method: number; crc: number; compressedSize: number; size: number; localOffset: number }
async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset)
    if (!bytesRead) throw damaged()
    offset += bytesRead
  }
  return buffer
}

async function readZipEntries(file: FileHandle): Promise<ZipEntry[]> {
  const { size } = await file.stat()
  const start = Math.max(0, size - 65_557)
  const tail = await readAt(file, start, size - start)
  let endOffset = tail.length - 22
  while (endOffset >= 0 && tail.readUInt32LE(endOffset) !== 0x06054b50) endOffset--
  if (endOffset < 0) throw damaged()
  const entryCount = tail.readUInt16LE(endOffset + 10)
  const centralSize = tail.readUInt32LE(endOffset + 12)
  const centralOffset = tail.readUInt32LE(endOffset + 16)
  if (centralSize > 64 * 1024 * 1024 || centralOffset + centralSize > start + endOffset) throw damaged()
  const archive = await readAt(file, centralOffset, centralSize)
  const entries: ZipEntry[] = []
  let offset = 0
  let totalSize = 0
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > archive.byteLength || archive.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(mainLocalize('ZIP 备份目录已损坏', 'The ZIP backup directory is damaged'))
    }
    const flags = archive.readUInt16LE(offset + 8)
    const method = archive.readUInt16LE(offset + 10)
    const crc = archive.readUInt32LE(offset + 16)
    const compressedSize = archive.readUInt32LE(offset + 20)
    const size = archive.readUInt32LE(offset + 24)
    const nameLength = archive.readUInt16LE(offset + 28)
    const extraLength = archive.readUInt16LE(offset + 30)
    const commentLength = archive.readUInt16LE(offset + 32)
    const localOffset = archive.readUInt32LE(offset + 42)
    const nextOffset = offset + 46 + nameLength + extraLength + commentLength
    if (nextOffset > archive.byteLength || (flags & 0x0001) !== 0 || (method !== 0 && method !== 8)) {
      throw new Error(mainLocalize('ZIP 备份使用了不支持的压缩格式', 'The ZIP backup uses an unsupported compression format'))
    }
    const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8').replaceAll('\\', '/')
    totalSize += size
    if (totalSize > maxBytes) throw tooLarge()
    entries.push({ name, method, crc, compressedSize, size, localOffset })
    offset = nextOffset
  }
  return entries
}

function safeZipParts(name: string): string[] {
  if (!name || name.includes('\0') || name.startsWith('/')) throw new Error(mainLocalize('ZIP 备份包含无效路径', 'The ZIP backup contains an invalid path'))
  const parts = name.split('/').filter(Boolean)
  if (parts.some((part) => part === '.' || part === '..')) throw new Error(mainLocalize('ZIP 备份包含不安全路径', 'The ZIP backup contains an unsafe path'))
  return parts
}

export async function extractZipBackup(sourceFile: string, targetDirectory: string): Promise<void> {
  const file = await open(sourceFile, 'r')
  try {
    await extractEntries(file, targetDirectory)
  } finally { await file.close() }
}

async function extractEntries(file: FileHandle, targetDirectory: string | null, expectedCount?: number): Promise<void> {
  const entries = await readZipEntries(file)
  if (expectedCount !== undefined && entries.length !== expectedCount) throw damaged()
  if (!entries.length) throw new Error(mainLocalize('ZIP 备份是空的', 'The ZIP backup is empty'))
  for (const entry of entries) {
    const parts = safeZipParts(entry.name)
    if (!parts.length) continue
    // Older Mac exports can use a Windows device name for the workspace wrapper.
    // Never rename an attachment or change a path stored in the database.
    if (process.platform === 'win32' && targetDirectory && (parts.length > 1 || entry.name.endsWith('/'))) {
      parts[0] = portableWorkspaceComponent(parts[0])
    }
    const target = targetDirectory === null ? null : join(targetDirectory, ...parts)
    if (entry.name.endsWith('/')) {
      if (target) await mkdir(target, { recursive: true })
      continue
    }
    const header = await readAt(file, entry.localOffset, 30)
    if (header.readUInt32LE(0) !== 0x04034b50) throw damaged()
    const start = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
    if (target) await mkdir(dirname(target), { recursive: true })
    const source = entry.compressedSize
      ? createReadStream('', { fd: file.fd, autoClose: false, start, end: start + entry.compressedSize - 1 })
      : Readable.from([])
    const { stream, result } = measure(entry.size)
    const output = target ? createWriteStream(target, { flags: 'wx' })
      : new Writable({ write(_data, _encoding, done) { done() } })
    if (entry.method === 8) await pipeline(source, createInflateRaw(), stream, output)
    else await pipeline(source, stream, output)
    if (result.size !== entry.size || result.crc !== entry.crc) throw damaged()
  }
}
