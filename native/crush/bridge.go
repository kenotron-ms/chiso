// Package crushembedded embeds the pinned Crush implementation without a
// subprocess, a listener, or a JavaScript adapter.
//
// This facade has its own module because upstream's implementation is internal
// to github.com/charmbracelet/crush. Keep the upstream revision pinned: this is
// an integration boundary, not a promise of a stable upstream library API.
package crushembedded

import (
	"context"
	"io"

	"github.com/charmbracelet/crush/internal/acp"
	"github.com/charmbracelet/crush/internal/config"
)

// Serve runs Crush's own ACP server on caller-owned streams. The caller owns
// cancellation and closing the streams. Crush retains its native sessions,
// model/tool loop, permissions, configuration, and provider implementations.
func Serve(ctx context.Context, cwd, dataDir string, in io.Reader, out io.Writer) error {
	cfg, err := config.Load(ctx, cwd, dataDir, false)
	if err != nil {
		return err
	}
	return acp.Serve(ctx, in, out, acp.Options{Config: cfg, DataDir: dataDir})
}
