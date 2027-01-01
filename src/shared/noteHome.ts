// Stable shared document identities. They travel as ordinary block notes so
// existing sync, attachment, version and reference consumers retain the data.
export type HomeKind = 'directory' | 'kanban'
export function homeDocumentId(kind: HomeKind, id: string): string {
  return `ys-home-v1:${kind}:${id}`
}

export function homeOwner(id: string): { kind: HomeKind; id: string } | null {
  if (!id.startsWith('ys-home-v1:')) return null
  const match = /^ys-home-v1:(directory|kanban):(.+)$/.exec(id)
  return match ? { kind: match[1] as HomeKind, id: match[2] } : null
}
