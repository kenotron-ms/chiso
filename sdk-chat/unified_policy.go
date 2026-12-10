package sdkchat

import (
	"encoding/json"
	"strings"
)

// Unified policy is shipped to both the Go connection API and the JS adapter.
var unifiedPolicy = func() struct {
	LocalURL          string   `json:"localURL"`
	LoopbackHosts     []string `json:"loopbackHosts"`
	SessionMCPDefault bool     `json:"sessionMcpDefault"`
} {
	var policy struct {
		LocalURL          string   `json:"localURL"`
		LoopbackHosts     []string `json:"loopbackHosts"`
		SessionMCPDefault bool     `json:"sessionMcpDefault"`
	}
	data, err := files.ReadFile("unified-policy.json")
	if err != nil {
		panic(err)
	}
	if err := json.Unmarshal(data, &policy); err != nil {
		panic(err)
	}
	return policy
}()

func UnifiedLocalURL() string { return unifiedPolicy.LocalURL }

func UnifiedLoopbackHost(host string) bool {
	for _, allowed := range unifiedPolicy.LoopbackHosts {
		if strings.EqualFold(host, allowed) {
			return true
		}
	}
	return false
}

func UnifiedSessionMCP(local bool, setting *bool) bool {
	if !local {
		return false
	}
	if setting != nil {
		return *setting
	}
	return unifiedPolicy.SessionMCPDefault
}
