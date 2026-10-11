export interface SyncObjectPage {
  keys: string[]
  nextCursor: string | null
}

/** Minimal capability set shared by local folders, S3 and future WebDAV. */
export interface SyncObjectStore {
  list(prefix: string, cursor?: string | null, limit?: number): Promise<SyncObjectPage>
  get(key: string): Promise<Uint8Array | null>
  put(key: string, data: Uint8Array, options?: { ifNoneMatch?: '*' }): Promise<void>
  delete(key: string): Promise<void>
}
