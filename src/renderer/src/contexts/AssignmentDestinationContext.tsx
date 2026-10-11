import { createContext, useContext } from 'react'

export interface AssignmentDestinationMemory {
  systemInbox?: { projectId: string; boardId: string }
  projects: Record<string, string>
}

interface AssignmentDestinationContextValue {
  memory: AssignmentDestinationMemory
  remember: (scopeProjectId: string | null, projectId: string, boardId: string) => void
}

const AssignmentDestinationContext = createContext<AssignmentDestinationContextValue>({
  memory: { projects: {} },
  remember: () => undefined
})

export const AssignmentDestinationProvider = AssignmentDestinationContext.Provider
export function useAssignmentDestinations(): AssignmentDestinationContextValue {
  return useContext(AssignmentDestinationContext)
}
