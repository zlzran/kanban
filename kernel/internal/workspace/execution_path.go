package workspace

// ExecutionStep contains only snapshot facts. Consumers compare availableAt
// against their live clock, so a cached path expires without another SQL read.
type ExecutionStep struct {
	CardID      string   `json:"cardId"`
	AvailableAt *string  `json:"availableAt,omitempty"`
	ParentBlock string   `json:"parentBlock,omitempty"`
	PreviousID  string   `json:"previousId,omitempty"`
	FrontSort   *float64 `json:"frontSort,omitempty"`
}

func executionPath(id string, cards map[string]Card, previous map[string]string) []ExecutionStep {
	result := []ExecutionStep{}
	seen := map[string]bool{}
	for id != "" {
		item, ok := cards[id]
		if !ok {
			break
		}
		if seen[id] {
			result = append(result, ExecutionStep{CardID: id, ParentBlock: "cycle"})
			break
		}
		seen[id] = true
		step := ExecutionStep{CardID: id, AvailableAt: item.AvailableAt}
		if len(result) > 0 {
			switch item.Status {
			case "done", "staged", "deleted", "abandoned", "paused":
				step.ParentBlock = item.Status
				step.AvailableAt = nil
				return append(result, step)
			}
		}
		parent, found := cards[valueOrEmpty(item.ParentID)]
		inherits := found && item.CardType == "task" && (parent.CardType == "task" || parent.CardType == "recurrence_rule")
		// A directory contributes sibling order, never its own execution state.
		ordered := item.ParentID == nil || inherits || (found && parent.CardType == "directory")
		if before, ok := cards[previous[id]]; ok && before.ID != id && item.CardType == "task" && ordered {
			step.PreviousID = before.ID
			if isMovableHierarchyCard(item) {
				front := before.Sort - 1
				step.FrontSort = &front
			}
		}
		result = append(result, step)
		if !inherits {
			break
		}
		id = parent.ID
	}
	return result
}
