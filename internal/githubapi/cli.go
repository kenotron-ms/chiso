package githubapi

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
)

type cliContext struct {
	binary string
	env    []string
}
type cliKey struct{}

// WithCLI selects the locally managed gh binary and its account environment.
func WithCLI(ctx context.Context, binary string, env []string) context.Context {
	return context.WithValue(ctx, cliKey{}, cliContext{binary, env})
}

// cliRequest uses gh's API command while leaving freshness and rate decisions
// to the caller. Tokens are passed only through the child environment, never
// argv, output, a cache file, or an asset download client.
func cliRequest(ctx context.Context, req *http.Request, token string) (*http.Response, error) {
	cfg, _ := ctx.Value(cliKey{}).(cliContext)
	if cfg.binary == "" {
		cfg.binary, _ = exec.LookPath("gh")
		cfg.env = os.Environ()
	}
	if cfg.binary == "" {
		return nil, fmt.Errorf("gh is unavailable")
	}
	args := []string{"api", "--include", "--method", req.Method, "--hostname", "github.com", req.URL.String()}
	for key, values := range req.Header {
		if strings.EqualFold(key, "Authorization") {
			continue
		}
		for _, value := range values {
			args = append(args, "--header", key+": "+value)
		}
	}
	if req.Body != nil {
		args = append(args, "--input", "-")
	}
	cmd := exec.CommandContext(ctx, cfg.binary, args...)
	for _, item := range cfg.env {
		key, _, _ := strings.Cut(item, "=")
		if strings.HasPrefix(key, "GH_") && key != "GH_CONFIG_DIR" || strings.HasPrefix(key, "GITHUB_") {
			continue
		}
		cmd.Env = append(cmd.Env, item)
	}
	cmd.Env = append(cmd.Env, "GH_TOKEN="+token, "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1", "GH_PAGER=cat", "NO_COLOR=1")
	cmd.Stdin = req.Body
	var out limitedOutput
	cmd.Stdout, cmd.Stderr = &out, io.Discard
	runErr := cmd.Run()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if out.overflow {
		return nil, fmt.Errorf("GitHub response exceeded size limit")
	}
	response, err := http.ReadResponse(bufio.NewReader(bytes.NewReader(out.data)), req)
	// gh exits nonzero for HTTP errors but still emits the useful status/headers.
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("gh api could not read GitHub response (check authentication/network): %v", runErr)
	}
	return response, nil
}

type limitedOutput struct {
	data     []byte
	overflow bool
}

func (o *limitedOutput) Write(p []byte) (int, error) {
	n := len(p)
	available := (8 << 20) + 65536 - len(o.data)
	if len(p) > available {
		o.overflow = true
		p = p[:available]
	}
	o.data = append(o.data, p...)
	return n, nil
}
