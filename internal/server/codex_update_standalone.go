package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

var codexStandaloneVersion = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(-alpha(\.[0-9]+){0,2}|-beta(\.[0-9]+)?)?$`)

type codexRelease struct {
	Tag        string `json:"tag_name"`
	Draft      bool   `json:"draft"`
	Prerelease bool   `json:"prerelease"`
	Assets     []struct {
		Name   string `json:"name"`
		Digest string `json:"digest"`
		Size   *int64 `json:"size,omitempty"`
	} `json:"assets"`
}

func resolveCodexStandaloneUpdate(ctx context.Context, current string) (codexUpdateTarget, error) {
	target := codexUpdateTarget{Method: "standalone"}
	hostOS, cpu, triple, err := codexStandalonePlatform(ctx)
	if err != nil {
		return target, err
	}
	target.OS, target.CPU = hostOS, cpu

	channel := codexChannel(current)
	if channel == "" {
		return target, codexUpdateFailure("the installed prerelease channel is not supported for automatic updates")
	}
	requested := strings.TrimSpace(os.Getenv("CODEX_RELEASE"))
	if requested == "latest" {
		channel = "latest"
		requested = ""
	} else if requested != "" {
		requested = strings.TrimPrefix(strings.TrimPrefix(requested, "rust-v"), "v")
		if !codexStandaloneVersion.MatchString(requested) {
			return target, codexUpdateFailure("CODEX_RELEASE does not name a supported official release")
		}
		channel = codexChannel(requested)
	}
	endpoint := "https://api.github.com/repos/openai/codex/releases/latest"
	if channel != "latest" {
		endpoint = "https://api.github.com/repos/openai/codex/releases?per_page=20"
	}
	if requested != "" {
		endpoint = "https://api.github.com/repos/openai/codex/releases/tags/rust-v" + requested
	}
	// Match the official installer's stable metadata preference. The public
	// release feed avoids a GitHub API quota dependency for ordinary updates.
	// A metadata-only fallback is safe here: no installer has started.
	preference := strings.ToLower(os.Getenv("CODEX_INSTALLER_USE_RELEASES_OPENAI_COM"))
	preferPublic := preference != "0" && preference != "false" && preference != "no"
	var data []byte
	if (channel == "latest" || requested != "") && preferPublic {
		publicEndpoint := "https://releases.openai.com/codex/channels/latest"
		if requested != "" {
			publicEndpoint = "https://releases.openai.com/codex/releases/" + requested + "/release.json"
		}
		data, err = codexReleaseMetadata(ctx, publicEndpoint)
		if err != nil && ctx.Err() == nil {
			data, err = codexReleaseMetadata(ctx, endpoint)
		}
	} else {
		data, err = codexReleaseMetadata(ctx, endpoint)
	}
	if err != nil {
		return target, err
	}

	var releases []codexRelease
	if channel == "latest" || requested != "" {
		var release codexRelease
		err = json.Unmarshal(data, &release)
		releases = []codexRelease{release}
	} else {
		err = json.Unmarshal(data, &releases)
	}
	if err != nil {
		return target, codexUpdateFailure("official release metadata is invalid")
	}
	var selected codexRelease
	for _, release := range releases {
		version := strings.TrimPrefix(release.Tag, "rust-v")
		if release.Draft || !strings.HasPrefix(release.Tag, "rust-v") || version == "" || !codexStandaloneVersion.MatchString(version) || codexChannel(version) != channel {
			continue
		}
		if channel == "latest" && release.Prerelease {
			continue
		}
		if requested != "" && version != requested {
			continue
		}
		if selected.Tag == "" || olderAgentVersion(strings.TrimPrefix(selected.Tag, "rust-v"), version) {
			selected = release
		}
	}
	if selected.Tag == "" {
		return target, codexUpdateFailure("no official release could be established for the " + channel + " channel")
	}
	target.Version = strings.TrimPrefix(selected.Tag, "rust-v")
	assets := map[string]string{}
	for _, asset := range selected.Assets {
		if (asset.Size == nil || *asset.Size > 0) && strings.HasPrefix(asset.Digest, "sha256:") && len(asset.Digest) == 71 {
			assets[asset.Name] = asset.Digest
		}
	}
	packageName := "codex-package-" + triple + ".tar.gz"
	verified := []string{target.Version, triple}
	if assets[packageName] != "" && assets["codex-package_SHA256SUMS"] != "" {
		verified = append(verified, assets[packageName], assets["codex-package_SHA256SUMS"])
	} else {
		arch := target.CPU
		if arch == "amd64" {
			arch = "x64"
		}
		name := "codex-npm-" + target.OS + "-" + arch + "-" + target.Version + ".tgz"
		if assets[name] == "" {
			return target, codexUpdateFailure("the official release has no verified standalone package for " + target.OS + "/" + target.CPU)
		}
		verified = append(verified, assets[name])
	}
	target.Digest = fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(verified, "\n"))))
	return target, nil
}

func codexReleaseMetadata(ctx context.Context, endpoint string) ([]byte, error) {
	requestCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(requestCtx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Accept", "application/json")
	response, err := (&http.Client{Timeout: 15 * time.Second}).Do(request)
	if err != nil {
		return nil, codexUpdateFailure("official release metadata could not be reached")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, codexUpdateFailure(fmt.Sprintf("official release metadata returned HTTP %d", response.StatusCode))
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, 8<<20+1))
	if err != nil || len(data) > 8<<20 {
		return nil, codexUpdateFailure("official release metadata could not be read")
	}
	return data, nil
}

func installValidatedCodexStandalone(ctx context.Context, executable string, target codexUpdateTarget) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	directory := os.Getenv("CODEX_INSTALL_DIR")
	if directory == "" {
		directory = filepath.Join(home, ".local", "bin")
	}
	visible, err := filepath.Abs(filepath.Join(directory, "codex"))
	if err != nil {
		return err
	}
	expected, expectedErr := filepath.EvalSymlinks(visible)
	actual, actualErr := filepath.EvalSymlinks(executable)
	if expectedErr != nil || actualErr != nil || actual != expected {
		return codexUpdateFailure("the official install directory does not match the selected command; use that installation's CODEX_INSTALL_DIR")
	}
	if err = installAgentScript(ctx, "https://chatgpt.com/codex/install.sh", "--release", target.Version); err != nil {
		return err
	}
	version, err := cachedCodexVersion(ctx, executable)
	if err != nil || codexReleaseVersion(version) != target.Version {
		return fmt.Errorf("The official installer finished but the selected Codex command did not report %s; check its command link before retrying", target.Version)
	}
	return nil
}

// Match install.sh, including its deliberate preference for native Apple
// Silicon packages when launched through Rosetta. npm uses its Node driver
// instead; the two installation methods have different platform authorities.
func codexStandalonePlatform(ctx context.Context) (string, string, string, error) {
	request, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	uname, err := exec.LookPath("uname")
	if err != nil {
		return "", "", "", codexUpdateFailure("the official installer host could not be determined")
	}
	osOutput, err := exec.CommandContext(request, uname, "-s").Output()
	if err != nil {
		return "", "", "", codexUpdateFailure("the official installer host could not be determined")
	}
	hostOS := map[string]string{"Darwin": "darwin", "Linux": "linux"}[strings.TrimSpace(string(osOutput))]
	if hostOS == "" || hostOS != runtime.GOOS {
		return "", "", "", codexUpdateFailure("the official installer does not support or match this host")
	}
	archOutput, err := exec.CommandContext(request, uname, "-m").Output()
	if err != nil {
		return "", "", "", codexUpdateFailure("the official installer architecture could not be determined")
	}
	cpu := ""
	switch strings.TrimSpace(string(archOutput)) {
	case "x86_64", "amd64":
		cpu = "x64"
	case "arm64", "aarch64":
		cpu = "arm64"
	}
	if hostOS == "darwin" && cpu == "x64" {
		if sysctl, err := exec.LookPath("sysctl"); err == nil {
			if translated, err := exec.CommandContext(request, sysctl, "-n", "sysctl.proc_translated").Output(); err == nil && strings.TrimSpace(string(translated)) == "1" {
				cpu = "arm64"
			}
		}
	}
	triple := map[string]string{"darwin/arm64": "aarch64-apple-darwin", "darwin/x64": "x86_64-apple-darwin", "linux/arm64": "aarch64-unknown-linux-musl", "linux/x64": "x86_64-unknown-linux-musl"}[hostOS+"/"+cpu]
	if triple == "" {
		return "", "", "", codexUpdateFailure("the official installer does not support this architecture")
	}
	return hostOS, cpu, triple, nil
}
