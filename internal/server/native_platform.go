package server

import "runtime"

func init() {
	if runtime.GOOS != "android" {
		return
	}
	for _, definition := range libraryAgents {
		if definition.ID == "crush" {
			libraryAgents = []libraryAgentDefinition{definition}
			break
		}
	}
	managedChatHarnesses = []string{"crush"}
}
