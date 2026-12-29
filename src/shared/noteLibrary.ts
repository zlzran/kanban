export interface LibraryEntry {
  id: string
  title: string
  board: string
  boardId: string
  path: string
  parentId: string | null
  kind: 'task' | 'note' | 'directory'
  updated: string
  fields: unknown
  blocks: { id: string; text: string; aliases: string[] }[]
  assets: { name: string; size: number | null }[]
}
export type LibraryQuery = { projectId: string; mode: 'index' | 'search' | 'assets' }
export type NoteExport = { projectId: string; ids: string[]; format: 'md' | 'html' | 'pdf' }
