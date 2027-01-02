package localipc

import (
	"context"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/kenotron-ms/chiso/internal/identity"
)

// BrowserSocket follows the desktop app's canonical and legacy store selection.
func BrowserSocket() (string, error) {
	if path := identity.Getenv("MUXTERM_BROWSER_CONTROL_SOCKET"); path != "" {
		return path, nil
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	root := filepath.Join(dir, "chiso-desktop")
	if info, err := os.Stat(root); err != nil || !info.IsDir() {
		legacy := filepath.Join(dir, "muxterm-desktop")
		if info, err := os.Stat(legacy); err == nil && info.IsDir() {
			root = legacy
		}
	}
	return filepath.Join(root, "browser-control.sock"), nil
}

func BrowserClient(path string) *http.Client {
	return &http.Client{
		Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return DialContext(ctx, path)
		}},
		Timeout: 20 * time.Second,
	}
}
