package server

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"os"
	"path/filepath"
	"strings"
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

// An Android package transfer changes the OS uid and data path. The importer
// records the previous draft namespaces in this private migration receipt.
// It conveys no native control authority and never changes accountScope.
func (h *sdkChatHost) browserImportMeta() string {
	file, err := os.Open(filepath.Join(h.dir, ".browser-scope-import"))
	if err != nil {
		return ""
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, 32769))
	if err != nil || len(data) > 32768 {
		return ""
	}
	var record struct {
		Scopes []string `json:"scopes"`
		Paths  []string `json:"paths"`
		Target string   `json:"target"`
	}
	if json.Unmarshal(data, &record) != nil || len(record.Scopes) > 64 || len(record.Paths) > 32 {
		return ""
	}
	for _, scope := range record.Scopes {
		if len(scope) != 64 || strings.Trim(scope, "0123456789abcdef") != "" {
			return ""
		}
	}
	for _, path := range record.Paths {
		if len(path) > 512 || !filepath.IsAbs(path) || !strings.HasSuffix(path, "/files") {
			return ""
		}
	}
	root := filepath.Dir(filepath.Dir(filepath.Dir(filepath.Dir(h.dir))))
	// Only the known Android native layout may rewrite embedded folder keys.
	if record.Target != root || filepath.Base(filepath.Dir(filepath.Dir(filepath.Dir(h.dir)))) != "native" {
		record.Target = ""
		record.Paths = nil
	}
	encoded, err := json.Marshal(record)
	if err != nil {
		return ""
	}
	return `<meta name="chiso-browser-import" content="` + html.EscapeString(string(encoded)) + `">`
}
