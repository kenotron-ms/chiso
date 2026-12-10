package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
)

// Fence browser admission to the target and persisted configuration that its
// settings response described. Call under the adapter lock when admitting input,
// so another browser's settings write cannot pass between this fence and send.
func sdkComposeConfiguration(c *sdkChat) string {
	data, _ := json.Marshal([]string{c.ID, c.WorkspaceID, c.ProjectPath, c.Harness,
		c.Bundle, c.Provider, c.Model, c.Effort, sdkPermission(c), c.Mode})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
