import { localize } from '../contexts/LanguageContext'
import { SearchIcon } from '../components/icons/AppIcons'
import { ProjectBar, ProjectInfoBar } from '../features/projects/ProjectComponents'
import { AppSidebar, FocusPanel, type AppView } from './AppSidebar'
import { formatDuration as _formatDuration } from '../../../shared/utils'

export interface AppLayoutSurfaceBrightness {
  project: number
  board: number
  card: number
}

export interface AppLayoutProps {
  view: AppView
  fontSize: BoardState['displaySettings']['fontSize']
  surfaceThemeColor: string
  surfaceBrightness: AppLayoutSurfaceBrightness
  surfacePalette: { cornerRadius: number }
  activeProjects: Project[]
  activeProjectId: string | null
  requestedProjectRenameId: string | null
  selectedProject: Project | null
  visibleProjectCardCount: number
  projectFocusMinutes: number
  projectPomodoroCount: number
  visibleBoards: Board[]
  activeTags: CardTag[]
  tagViewSettings?: ProjectTagViewSettings
  focus: BoardState['focus']
  focusTargetTitle: string | null
  focusRemainingMs: number
  inAppFocusBannerEnabled: boolean
  onViewChange: (view: AppView) => void
  onSelectActiveProject: (projectId: string) => void
  onAddProject: () => string | null
  onRenameProject: (projectId: string, title: string) => void
  onReorderProjects: (draggedId: string, targetId: string) => void
  onRenameRequestHandled: () => void
  onTagViewChange: (projectId: string, settings: ProjectTagViewSettings) => void
  onRenameRequest: (projectId: string) => void
  onArchiveProject: (projectId: string) => void
  onDeleteProject: (projectId: string) => void
  onStartProjectFocus: (projectId: string) => void
  onToggleFocusRun: () => void
  onStopFocus: () => void
  onOpenSearch: () => void
  onFocusTargetPointerDown: (event: React.PointerEvent<HTMLElement>) => void
  children: React.ReactNode
  overlays?: React.ReactNode
}

export function AppLayout(props: AppLayoutProps): React.JSX.Element {
  const {
    view, fontSize, surfaceThemeColor, surfaceBrightness, surfacePalette,
    activeProjects, activeProjectId, requestedProjectRenameId,
    selectedProject, visibleProjectCardCount, projectFocusMinutes, projectPomodoroCount, visibleBoards,
    activeTags, tagViewSettings,
    focus, focusTargetTitle, focusRemainingMs, inAppFocusBannerEnabled,
    onViewChange, onSelectActiveProject, onAddProject, onRenameProject, onReorderProjects,
    onRenameRequestHandled, onTagViewChange, onRenameRequest, onArchiveProject, onDeleteProject, onStartProjectFocus,
    onToggleFocusRun, onStopFocus, onOpenSearch, onFocusTargetPointerDown,
    children, overlays
  } = props

  return (
    <div
      className={`app-shell font-${fontSize} surface-preview-enabled`}
      style={{
        '--primary': surfaceThemeColor,
        '--primary-hover': `color-mix(in srgb, ${surfaceThemeColor} 82%, black)`,
        '--primary-soft': `color-mix(in srgb, ${surfaceThemeColor} 14%, white)`,
        '--preview-project-surface': `color-mix(in srgb, ${surfaceThemeColor} ${100 - surfaceBrightness.project}%, white)`,
        '--preview-board-surface': `color-mix(in srgb, ${surfaceThemeColor} ${100 - surfaceBrightness.board}%, white)`,
        '--preview-card-surface': `color-mix(in srgb, ${surfaceThemeColor} ${100 - surfaceBrightness.card}%, white)`,
        '--preview-card-hover-surface': `color-mix(in srgb, ${surfaceThemeColor} ${Math.min(35, 103 - surfaceBrightness.card)}%, white)`,
        '--surface-radius': `${surfacePalette.cornerRadius}px`
      } as React.CSSProperties}
    >
      <AppSidebar view={view} onViewChange={onViewChange} />
      <main className={`workspace page-workspace ${view}-workspace`} onPointerDownCapture={onFocusTargetPointerDown}>
        <div className={`page-frame ${view}-page-frame`}>
          {view === 'boards' && (
            <>
              <ProjectBar
                projects={activeProjects}
                activeProjectId={activeProjectId}
                requestedRenameId={requestedProjectRenameId}
                onRenameRequestHandled={onRenameRequestHandled}
                onSelect={onSelectActiveProject}
                onAdd={() => onAddProject()}
                onRename={onRenameProject}
                onReorder={onReorderProjects}
              />
              <ProjectInfoBar
                project={selectedProject}
                projectCount={activeProjects.length}
                boardCount={visibleBoards.length}
                cardCount={visibleProjectCardCount}
                focusMinutes={projectFocusMinutes}
                pomodoroCount={projectPomodoroCount}
                focusActive={focus?.targetType === 'project' && focus.cardId === selectedProject?.id}
                tags={activeTags}
                tagViewSettings={tagViewSettings}
                onTagViewChange={onTagViewChange}
                onRenameRequest={onRenameRequest}
                onArchive={onArchiveProject}
                onDelete={onDeleteProject}
                onStartFocus={onStartProjectFocus}
              />
            </>
          )}
          {children}
          {inAppFocusBannerEnabled && focus && focusTargetTitle !== null && (
            <div className="page-focus-region">
              <FocusPanel
                running={focus.running}
                title={focusTargetTitle}
                remainingMs={focusRemainingMs}
                formatDuration={_formatDuration}
                onToggleRun={onToggleFocusRun}
                onStop={onStopFocus}
              />
            </div>
          )}
        </div>
      </main>
      <button
        type="button"
        className="global-search-trigger"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={onOpenSearch}
        aria-label={localize("搜索", "Search")}
        title={localize("搜索", "Search")}
      >
        <SearchIcon />
      </button>
      {overlays}
    </div>
  )
}

export default AppLayout
