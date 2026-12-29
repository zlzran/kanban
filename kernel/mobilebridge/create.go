package mobilebridge

import "yishankanban/kernel/internal/workspace"

func CreateLocalWorkspace(path, id, name string) bool {
	return workspace.CreateLocalWorkspace(path, id, name)
}
