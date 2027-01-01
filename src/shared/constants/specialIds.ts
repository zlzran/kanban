export const INBOX_BOARD_ID = '__yishankanban_inbox__'
export const INBOX_BOARD_TITLE = '__YISHANKANBAN_INBOX__'
export const PROJECT_INBOX_BOARD_PREFIX = '__yishankanban_project_inbox__:'
export const projectInboxBoardId = (projectId: string): string => `${PROJECT_INBOX_BOARD_PREFIX}${projectId}`
export const isProjectInboxBoardId = (boardId: string): boolean => boardId.startsWith(PROJECT_INBOX_BOARD_PREFIX)
export const isInboxBoardId = (boardId: string): boolean => boardId === INBOX_BOARD_ID || isProjectInboxBoardId(boardId)
export const LEGACY_DEFAULT_BOARDS = ['收集箱', '本周', '进行中', '等待中', '已完成']

/** Only translate reserved location segments, never arbitrary note or task content. */
export function displayLocationPath(path: string, inbox: string): string {
  return path.split(/( \/ | > )/).map(segment =>
    isInboxBoardId(segment.trim().toLowerCase()) ? inbox : segment
  ).join('')
}
