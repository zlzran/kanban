package protocol

const Version = 1

type Feature string

const (
	FeatureWorkspaceShellRead Feature = "workspace.shell_read"
	FeatureWorkspaceRead      Feature = "workspace.read"
	FeatureWorkspaceWrite     Feature = "workspace.write"
	FeatureTagWrite           Feature = "tag.write"
	FeatureProjectWrite       Feature = "project.write"
	FeatureKanbanWrite        Feature = "kanban.write"
	FeatureCardWrite          Feature = "card.write"
	FeatureEvents             Feature = "events"
	FeatureSync               Feature = "sync"
	FeatureHabitWrite         Feature = "habit.write"
	FeatureNoteBlocks         Feature = "note_blocks"
)

type Health struct {
	ProtocolVersion int       `json:"protocolVersion"`
	KernelVersion   string    `json:"kernelVersion"`
	SchemaVersion   int       `json:"schemaVersion"`
	Capabilities    []Feature `json:"capabilities"`
	WorkspaceOpen   bool      `json:"workspaceOpen"`
}

type Error struct {
	Code       string         `json:"code"`
	MessageKey string         `json:"messageKey"`
	Parameters map[string]any `json:"parameters,omitempty"`
	Retryable  bool           `json:"retryable"`
}

type Success[T any] struct {
	OK   bool `json:"ok"`
	Data T    `json:"data"`
}

type Failure struct {
	OK    bool  `json:"ok"`
	Error Error `json:"error"`
}
