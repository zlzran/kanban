export function countWorkspaceProjects(state: { projects: ReadonlyArray<{ deletedAt: string | null }> }): number {
  return state.projects.filter((project) => !project.deletedAt).length
}
