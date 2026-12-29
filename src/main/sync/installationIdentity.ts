import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Independent of provider credentials. Keep a legacy stream's name when it
// already exists. Never infer that a different stream belongs to this machine.
export async function stableSyncIdentity(profile: string, localWorkspace?: string, legacy?: string): Promise<string> {
  const directory = join(profile, 'sync-identities')
  const key = localWorkspace === undefined ? 'installation' : createHash('sha256').update(localWorkspace).digest('hex')
  const file = join(directory, key)
  const valid = (id: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(id)
  const load = async () => {
    const id = await readFile(file, 'utf8')
    if (!valid(id) || (legacy !== undefined && legacy !== id)) throw new Error('Sync identity mismatch')
    return id
  }
  try { return await load() } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const id = legacy ?? randomUUID().replaceAll('-', '')
  if (!valid(id)) throw new Error('Invalid sync identity')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, randomUUID())
  await writeFile(temporary, id, { flag: 'wx', mode: 0o600, flush: true })
  try {
    // Exclusive publish: a racing initializer cannot replace the winner.
    await link(temporary, file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  } finally { await unlink(temporary) }
  return load()
}
