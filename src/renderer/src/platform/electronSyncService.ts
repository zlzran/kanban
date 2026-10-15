import type { RemoteSyncWorkspace, S3SyncSettings, SyncConnectionInfo, SyncProviderSettings, WorkspaceSyncSetting } from '../../../shared/types'

/** Account/transport configuration is app-level and intentionally separate
 * from the workspace persistence repository. Tokens never enter renderer state
 * after the one configure call. */
export const syncService = {
  connection: (): Promise<SyncConnectionInfo> => window.api.getSyncConnection(),
  configureProvider: (configuration: SyncProviderSettings): Promise<SyncConnectionInfo> => {
    switch (configuration.provider) {
      case 's3': return window.api.configureS3Sync(configuration.settings)
      case 'icloud': return window.api.configureICloudSync()
    }
  },
  configureS3: (settings: S3SyncSettings): Promise<SyncConnectionInfo> => window.api.configureS3Sync(settings),
  configureICloud: (): Promise<SyncConnectionInfo> => window.api.configureICloudSync(),
  remoteWorkspaces: (): Promise<RemoteSyncWorkspace[]> => window.api.listRemoteSyncWorkspaces(),
  importRemoteWorkspace: (workspaceId: string): Promise<string> => window.api.importRemoteSyncWorkspace(workspaceId),
  deleteRemoteWorkspace: (workspaceId: string): Promise<boolean> => window.api.deleteRemoteSyncWorkspace(workspaceId),
  workspaceSettings: (): Promise<WorkspaceSyncSetting[]> => window.api.loadWorkspaceSyncSettings(),
  setWorkspaceEnabled: (workspaceId: string, enabled: boolean): Promise<boolean> => window.api.setWorkspaceSyncEnabled(workspaceId, enabled),
  runNow: (): Promise<boolean> => window.api.requestSyncNow(),
  disconnect: (): Promise<SyncConnectionInfo> => window.api.disconnectSyncConnection()
}
