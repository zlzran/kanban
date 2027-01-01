/**
 * 项目重命名弹窗占位组件。
 *
 * 说明：原 App.tsx 中 `requestedProjectRenameId` 的重命名交互实际上由
 * `features/projects/ProjectComponents.tsx` 内的 `ProjectBar` 组件内置处理
 * （通过 `requestedRenameId` / `onRenameRequestHandled` props 直接在项目标签
 * 行内原地进入编辑态），因此不存在独立的 modal-backdrop 弹窗。
 *
 * 为了保持与结构拆分任务的命名约定一致，这里导出一个空的占位组件，便于
 * App.tsx 按统一模式渲染 `{ requestedProjectRenameId && <ProjectRenameModal .../> }`
 * 而无额外副作用；实际渲染内容保持为空，不改变原有行为。
 */
export interface ProjectRenameModalProps {
  requestedProjectId: string
}

export function ProjectRenameModal(_props: ProjectRenameModalProps): React.JSX.Element | null {
  return null
}

export default ProjectRenameModal
