// Public storage facade — exactly the 9 named exports required by
// src/main/index.ts. Old import `import { … } from './storage'` keeps working
// because TS/node resolve this `storage/index.ts` for the `storage/` directory.

export { initializeStorage, closeStorage, createWorkspace, switchWorkspace, renameWorkspace, importWorkspace, exportCurrentWorkspace, suggestedBackupName, getDatabaseInfo } from './databaseManager'
export { addQuickInboxCard, saveBoardState, saveFocusState } from './writer'
export { loadBoardState } from './reader'
