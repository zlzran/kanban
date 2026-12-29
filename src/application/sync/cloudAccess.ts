// In-memory routing only. No account, entitlement or credential enters the workspace.
export type CloudDestination =
  | { provider: 's3'; endpoint: string; bucket: string; prefix: string }
  | { provider: 'official'; accountId: string }
export type CloudSubscription = 'none' | 'trial' | 'active' | 'grace' | 'expired'
export interface CloudBinding {
  destination: CloudDestination
  registrationId: string
  workspaceId: string
  generation: string | null
  epoch: number
}

export function permitsCloudSync(destination: CloudDestination, subscription: CloudSubscription): boolean {
  return destination.provider === 's3' || (!!destination.accountId.trim() &&
    (subscription === 'trial' || subscription === 'active' || subscription === 'grace'))
}

export function sameBinding(a: CloudBinding, b: CloudBinding): boolean {
  if (a.epoch !== b.epoch || a.registrationId !== b.registrationId || a.workspaceId !== b.workspaceId ||
    a.generation !== b.generation) return false
  const x = a.destination, y = b.destination
  return x.provider === 's3'
    ? y.provider === 's3' && x.endpoint === y.endpoint && x.bucket === y.bucket && x.prefix === y.prefix
    : y.provider === 'official' && x.accountId === y.accountId
}

export type CloudWake = 'localEdit' | 'foreground' | 'networkRestored' | 'poll' | 'manual' | 'remoteNotification'
export interface CredentialSource<T> { resolve(): Promise<T> }
