import type { SyncObjectStore } from './objectStore'

const encoder = new TextEncoder(), decoder = new TextDecoder()

/** Verify the exact capabilities required by the immutable-pack protocol.
 * The probe is used only for an explicit Connect action, never on startup. */
export async function probeObjectStore(store: SyncObjectStore, deviceId: string): Promise<void> {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(deviceId)) throw new TypeError('Invalid sync device id')
  const token = crypto.randomUUID().replaceAll('-', '')
  const prefix = `yishankanban-sync/probes/${deviceId}`
  const key = `${prefix}/${token}.txt`
  const body = encoder.encode(token)
  let created = false
  try {
    await store.put(key, body, { ifNoneMatch: '*' })
    created = true
    const loaded = await store.get(key)
    if (!loaded || decoder.decode(loaded) !== token) throw new Error('Sync storage read verification failed')
    const page = await store.list(prefix, null, 100)
    if (!page.keys.includes(key)) throw new Error('Sync storage listing verification failed')
  } finally {
    if (created) await store.delete(key)
  }
}
