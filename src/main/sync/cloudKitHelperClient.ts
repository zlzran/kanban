import { createRequire } from 'node:module'
import { join } from 'node:path'
import { app } from 'electron'

interface HelperResponse<T> { ok: boolean; result?: T; error?: string }
interface CloudKitNativeBridge { request: (request: string) => Promise<string> }
let nativeBridge: CloudKitNativeBridge | null | undefined

export interface CloudKitWorkspaceDescriptor {
  id: string
  name: string
  zoneName: string
  updatedAt: string
}

export interface CloudKitChangePack {
  workspaceId: string
  deviceId: string
  sequence: number
  createdAt: string
  payloadBase64: string
  sha256: string
}

export interface CloudKitChangePage {
  packs: CloudKitChangePack[]
  deletedRecordNames: string[]
  tokenBase64: string
  moreComing: boolean
}

export interface CloudKitDeviceHead {
  workspaceId: string
  deviceId: string
  latestSequence: number
  updatedAt: string
}

export interface CloudKitBootstrapDescriptor {
  workspaceId: string
  checkpointId: string
  createdAt: string
  byteLength: number
  sha256: string
  throughData: string
  chunkCount: number
  chunkBytes: number
}

/** Main-process-only bridge to the Swift CloudKit N-API module. Running in the
 * signed app process lets CloudKit use the app's own container entitlement. */
export class CloudKitHelperClient {
  async accountStatus(): Promise<string> {
    return (await this.request<{ status: string }>('account-status')).status
  }

  listWorkspaces(): Promise<CloudKitWorkspaceDescriptor[]> {
    return this.request('list-workspaces')
  }

  prepareWorkspace(workspaceId: string, name: string): Promise<CloudKitWorkspaceDescriptor> {
    return this.request('prepare-workspace', { workspaceId, name })
  }

  async putChangePack(pack: CloudKitChangePack): Promise<void> {
    await this.request('put-change-pack', { ...pack })
  }

  async commitChangePack(pack: CloudKitChangePack): Promise<void> {
    await this.request('commit-change-pack', { ...pack })
  }

  async updateDeviceHead(workspaceId: string, deviceId: string, sequence: number): Promise<void> {
    await this.request('update-device-head', { workspaceId, deviceId, sequence })
  }

  listDeviceHeads(workspaceId: string): Promise<CloudKitDeviceHead[]> {
    return this.request('list-device-heads', { workspaceId })
  }

  fetchChanges(workspaceId: string, tokenBase64: string | null, limit = 200): Promise<CloudKitChangePage> {
    return this.request('fetch-changes', { workspaceId, ...(tokenBase64 ? { tokenBase64 } : {}), limit })
  }

  async ensureSubscription(workspaceId: string): Promise<void> {
    await this.request('ensure-subscription', { workspaceId })
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    await this.request('delete-workspace', { workspaceId })
  }

  async uploadBootstrap(workspaceId: string, checkpointId: string, createdAt: string,
    filePath: string, byteLength: number, sha256: string, throughBase64: string): Promise<void> {
    await this.request('upload-bootstrap', { workspaceId, checkpointId, createdAt, filePath,
      byteLength, sha256, throughBase64 })
  }

  downloadBootstrap(workspaceId: string, filePath: string): Promise<{
    found: boolean
    bootstrap?: CloudKitBootstrapDescriptor
  }> {
    return this.request('download-bootstrap', { workspaceId, filePath })
  }

  async uploadAttachment(workspaceId: string, attachmentName: string, filePath: string,
    byteLength: number, sha256: string): Promise<void> {
    await this.request('upload-attachment', { workspaceId, attachmentName, filePath, byteLength, sha256 })
  }

  async downloadAttachment(workspaceId: string, attachmentName: string, filePath: string): Promise<boolean> {
    return (await this.request<{ found: boolean }>('download-attachment',
      { workspaceId, attachmentName, filePath })).found
  }

  destroy(): void { /* Native module lifetime follows the Electron main process. */ }

  private async request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const bridge = loadNativeBridge()
    if (!bridge) throw new Error('当前安装包缺少 iCloud 同步模块，请重新安装或更新应用。')
    let response: HelperResponse<T>
    try { response = JSON.parse(await bridge.request(JSON.stringify({ method, ...params }))) as HelperResponse<T> }
    catch { throw new Error('iCloud 同步响应格式不正确，请更新应用后重试。') }
    if (!response || typeof response.ok !== 'boolean') throw new Error('iCloud 同步响应格式不正确，请更新应用后重试。')
    if (!response.ok) throw new Error(response.error || 'iCloud 同步操作失败，请稍后重试。')
    return response.result as T
  }
}

function loadNativeBridge(): CloudKitNativeBridge | null {
  if (nativeBridge !== undefined) return nativeBridge
  try {
    const path = app.isPackaged
      ? join(process.resourcesPath, 'native', 'cloudkit-sync.node')
      : join(app.getAppPath(), 'build', 'native', 'cloudkit-sync.node')
    nativeBridge = createRequire(__filename)(path) as CloudKitNativeBridge
  } catch { nativeBridge = null }
  return nativeBridge
}
