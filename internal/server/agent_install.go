package server

// Shared agent installation paths. These are the existing coding-agent
// installers and current Settings commands, run with inherited terminal I/O
// when the library invokes them through sessiond.
import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

func runAgentInstaller(ctx context.Context, name string, args []string, stdin []byte) error {
	path, err := sdkExecutablePath(name)
	if err != nil {
		return fmt.Errorf("%s is not installed; see the setup guide", name)
	}
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Stdin = os.Stdin
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("%s installation failed: %w", name, err)
	}
	return nil
}

type agentInstallerDownloadError struct{ err error }

func (e *agentInstallerDownloadError) Error() string { return e.err.Error() }
func (e *agentInstallerDownloadError) Unwrap() error { return e.err }

// Preserve the existing bounded installer download, but pass the script as a
// file so stdin remains the real PTY for official first-run prompts.
func installAgentScript(ctx context.Context, url string, args ...string) error {
	return installAgentScriptRun(ctx, url, nil, args...)
}
func installAgentScriptWithEnvironment(ctx context.Context, url string, env []string) error {
	return installAgentScriptRun(ctx, url, env)
}
func installAgentScriptRun(ctx context.Context, url string, env []string, args ...string) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	response, err := (&http.Client{Timeout: 30 * time.Second}).Do(request)
	if err != nil {
		return &agentInstallerDownloadError{fmt.Errorf("download installer: %w", err)}
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return &agentInstallerDownloadError{fmt.Errorf("download installer: HTTP %d", response.StatusCode)}
	}
	script, err := io.ReadAll(io.LimitReader(response.Body, 2<<20+1))
	if err != nil {
		return &agentInstallerDownloadError{err}
	}
	if len(script) == 0 || len(script) > 2<<20 {
		return &agentInstallerDownloadError{errors.New("installer download is empty or exceeds size limit")}
	}
	file, err := os.CreateTemp("", "chiso-agent-install-*.sh")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if _, err = file.Write(script); err != nil {
		_ = file.Close()
		return err
	}
	if err = file.Close(); err != nil {
		return err
	}
	path, err := sdkExecutablePath("bash")
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, path, append([]string{file.Name()}, args...)...)
	if len(env) > 0 {
		cmd.Env = append(os.Environ(), env...)
	}
	return terminalAgentCommand(cmd)
}

func installCodingAgent(ctx context.Context, harness string) error {
	switch harness {
	case "codex":
		err := installAgentScript(ctx, "https://chatgpt.com/codex/install.sh")
		var download *agentInstallerDownloadError
		if errors.As(err, &download) && ctx.Err() == nil {
			// The existing npm installer remains the recovery path for a failed
			// bootstrap download. Never retry after an installer has started.
			target, metadataErr := resolveCodexNPMUpdate(ctx, "")
			if metadataErr != nil {
				return metadataErr
			}
			return runAgentInstaller(ctx, "npm", []string{"install", "-g", "@openai/codex@" + target.Version}, nil)
		}
		return err
	case "claude":
		return installAgentScript(ctx, "https://claude.ai/install.sh")
	case "copilot":
		home, _ := os.UserHomeDir()
		// Same per-user prefix as the current Settings installation command.
		return installAgentScriptWithEnvironment(ctx, "https://gh.io/copilot-install", []string{"PREFIX=" + filepath.Join(home, ".local"), "PATH=" + filepath.Join(home, ".local", "bin") + string(os.PathListSeparator) + os.Getenv("PATH")})
	case "opencode":
		return installAgentScript(ctx, "https://opencode.ai/v2/install", "--no-modify-path")
	case "pi":
		return runAgentInstaller(ctx, "npm", []string{"install", "-g", "@earendil-works/pi-coding-agent", "pi-acp"}, nil)
	case "deepseek":
		return runAgentInstaller(ctx, "npm", []string{"install", "-g", "@deepseek-ai/dsh"}, nil)
	case "antigravity":
		return installAntigravityCLI(ctx)
	case "amplifier-unified":
		return installUnifiedConnection(ctx, terminalAgentCommand)
	default:
		return errors.New("unsupported coding agent")
	}
}

func terminalAgentCommand(cmd *exec.Cmd) error {
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd.Run()
}

// RunAgentSetup is the thin CLI adapter used by a sessiond-owned setup PTY.
// Antigravity and Unified retain their existing installer implementations.
func RunAgentSetup(ctx context.Context, harness, action, executable string, selection ...string) error {
	if _, ok := libraryDefinition(harness); !ok {
		return errors.New("unsupported coding agent")
	}
	if action == "auth" && harness == "antigravity" {
		key := antigravityAPIKey()
		if key == "" {
			return errors.New("Enter a Gemini API key")
		}
		cmd := exec.CommandContext(ctx, executable, "--settings", `{"modelProvider":"gemini"}`)
		cmd.Env = append(os.Environ(), sdkSidecarXDGEnv()...)
		filtered := cmd.Env[:0]
		for _, entry := range cmd.Env {
			if !strings.HasPrefix(entry, "GEMINI_API_KEY=") && !strings.HasPrefix(entry, "GOOGLE_API_KEY=") {
				filtered = append(filtered, entry)
			}
		}
		cmd.Env = append(filtered, "GEMINI_API_KEY="+key)
		cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
		return cmd.Run()
	}
	if action == "enable" && harness == "amplifier-unified" {
		return installUnifiedConnection(ctx, terminalAgentCommand)
	}
	if action == "install" {
		return installCodingAgent(ctx, harness)
	}
	if action != "update" {
		return errors.New("unsupported agent setup action")
	}
	switch harness {
	case "codex":
		current, err := cachedCodexVersion(ctx, executable)
		if err != nil {
			return codexUpdateFailure("the installed version could not be read")
		}
		target, err := resolveCodexUpdate(ctx, executable, current)
		if err != nil {
			return err
		}
		expected := ""
		if len(selection) > 0 {
			expected = selection[0]
		}
		if err = checkedCodexTarget(expected, target); err != nil {
			return err
		}
		if target.Method == "standalone" {
			return installValidatedCodexStandalone(ctx, executable, target)
		}
		return installValidatedCodexNPM(ctx, executable, target)

	case "claude":
		if executable == "" {
			executable = "claude"
		}
		return runAgentInstaller(ctx, executable, []string{"update"}, nil)
	case "antigravity":
		if executable == "" {
			executable = antigravityCLIPath()
		}
		return runAgentInstaller(ctx, executable, []string{"update"}, nil)
	case "pi":
		return runAgentInstaller(ctx, "npm", []string{"install", "-g", "@earendil-works/pi-coding-agent@latest", "pi-acp@latest"}, nil)
	case "deepseek":
		return runAgentInstaller(ctx, "npm", []string{"install", "-g", "@deepseek-ai/dsh@latest"}, nil)
	default:
		return installCodingAgent(ctx, harness)
	}
}
