package server

import (
	"crypto/sha256"
	"fmt"
	"os"
)

// Namespace for authenticated browser drafts and SSH provenance.
// It identifies the machine, OS account and state root, not a credential.
func (h *sdkChatHost) accountScope() (string, error) {
	host, err := os.Hostname()
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s\x00%d\x00%s", host, os.Getuid(), h.dir)))
	return fmt.Sprintf("%x", sum), nil
}
