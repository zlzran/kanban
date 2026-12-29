import { createServer } from 'node:http'
import { once } from 'node:events'
import { test, expect } from './fixtures'

test.use({ freeEdition: false })

test('S3 provider preserves the working binding and object namespace after a failed switch', async ({ mainPage: page, electronApp }) => {
  const files = new Map<string, Buffer>()
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://localhost')
    if (url.pathname.startsWith('/denied')) {
      response.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>')
      return
    }
    const key = decodeURIComponent(url.pathname.slice('/fixture/'.length))
    if (url.searchParams.has('list-type')) {
      const keys = [...files.keys()].filter(k => k.startsWith(url.searchParams.get('prefix') ?? ''))
      response.setHeader('Content-Type', 'application/xml')
      response.end('<ListBucketResult><IsTruncated>false</IsTruncated>' +
        keys.map(k => '<Contents><Key>' + k + '</Key></Contents>').join('') + '</ListBucketResult>')
    } else if (request.method === 'PUT') {
      const parts: Buffer[] = []
      for await (const chunk of request) parts.push(chunk)
      files.set(key, Buffer.concat(parts))
      response.end()
    } else if (request.method === 'DELETE') {
      files.delete(key)
      response.writeHead(204).end()
    } else if (files.has(key)) response.end(files.get(key))
    else response.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    // The ephemeral process uses test bytes only. Never prompt the system keychain.
    await electronApp.evaluate(({ safeStorage }) => {
      safeStorage.isEncryptionAvailable = () => true
      safeStorage.encryptString = text => Buffer.from(text)
      safeStorage.decryptString = bytes => bytes.toString()
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('No loopback port')
    const config = { endpoint: 'http://127.0.0.1:' + address.port, region: 'us-east-1', bucket: 'fixture',
      pathStyle: true, prefix: 'existing', accessKeyId: 'fixture', secretAccessKey: 'test-only', sessionToken: '' }
    const before = await page.evaluate(c => window.api.configureS3Sync(c), config)
    const id = await page.evaluate(async () => (await window.api.getDatabaseInfo()).workspaceId)
    await page.evaluate(id => window.api.setWorkspaceSyncEnabled(id, true), id)
    await expect(page.evaluate(c => window.api.configureS3Sync(c), { ...config, bucket: 'denied' })).rejects.toThrow()
    const after = await page.evaluate(() => window.api.getSyncConnection())
    expect(after.location).toBe(before.location)
    expect((await page.evaluate(() => window.api.loadWorkspaceSyncSettings())).find(x => x.workspaceId === id)?.enabled).toBe(true)
    await page.evaluate(() => window.api.requestSyncNow())
    expect([...files.keys()].some(k => k.startsWith('existing/yishankanban-sync/catalog/'))).toBe(true)
    expect([...files.keys()].every(k => k.startsWith('existing/yishankanban-sync/'))).toBe(true)
    await page.evaluate(id => window.api.setWorkspaceSyncEnabled(id, false), id)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
