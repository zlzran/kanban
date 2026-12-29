import type { RemoteSyncWorkspace, S3SyncSettings, SyncConnectionInfo, SyncProviderSettings, WorkspaceSyncSetting } from '../../../shared/types'

/** Account/transport configuration is app-level and intentionally separate
 * from the workspace persistence repository. Tokens never enter renderer state
 * after the one configure call. */
export const syncService = {
  onState: (callback: Parameters<typeof window.api.onSyncStateChanged>[0]) => window.api.onSyncStateChanged(callback),
  connection: (): Promise<SyncConnectionInfo> => window.api.getSyncConnection(),
  configureProvider: (configuration: SyncProviderSettings): Promise<SyncConnectionInfo> =>
    window.api.configureS3Sync(configuration.settings),
  configureS3: (settings: S3SyncSettings): Promise<SyncConnectionInfo> => window.api.configureS3Sync(settings),
  remoteWorkspaces: (): Promise<RemoteSyncWorkspace[]> => window.api.listRemoteSyncWorkspaces(),
  importRemoteWorkspace: (workspaceId: string): Promise<string> => window.api.importRemoteSyncWorkspace(workspaceId),
  deleteRemoteWorkspace: (workspaceId: string): Promise<boolean> => window.api.deleteRemoteSyncWorkspace(workspaceId),
  workspaceSettings: (): Promise<WorkspaceSyncSetting[]> => window.api.loadWorkspaceSyncSettings(),
  setWorkspaceEnabled: (workspaceId: string, enabled: boolean): Promise<boolean> => window.api.setWorkspaceSyncEnabled(workspaceId, enabled),
  runNow: (): Promise<boolean> => window.api.requestSyncNow(),
  disconnect: (): Promise<SyncConnectionInfo> => window.api.disconnectSyncConnection()
}
