package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"runtime"
	"strings"
	"time"
)

type codexRelease struct {
	Tag        string `json:"tag_name"`
	Draft      bool   `json:"draft"`
	Prerelease bool   `json:"prerelease"`
	Assets     []struct {
		Name   string `json:"name"`
		Digest string `json:"digest"`
		Size   int64  `json:"size"`
	} `json:"assets"`
}

func resolveCodexStandaloneUpdate(ctx context.Context, current string) (codexUpdateTarget, error) {
	target := codexUpdateTarget{Method: "standalone", OS: runtime.GOOS, CPU: runtime.GOARCH}
	triple := ""
	switch runtime.GOOS + "/" + runtime.GOARCH {
	case "darwin/arm64":
		triple = "aarch64-apple-darwin"
	case "darwin/amd64":
		triple = "x86_64-apple-darwin"
	case "linux/arm64":
		triple = "aarch64-unknown-linux-musl"
	case "linux/amd64":
		triple = "x86_64-unknown-linux-musl"
	default:
		return target, codexUpdateFailure("the official standalone installer does not support this host")
	}
	channel := codexChannel(current)
	if channel == "" {
		return target, codexUpdateFailure("the installed prerelease channel is not supported for automatic updates")
	}
	endpoint := "https://api.github.com/repos/openai/codex/releases/latest"
	if channel != "latest" {
		endpoint = "https://api.github.com/repos/openai/codex/releases?per_page=20"
	}
	requestCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(requestCtx, http.MethodGet, endpoint, nil)
	if err != nil {
		return target, err
	}
	request.Header.Set("Accept", "application/vnd.github+json")
	response, err := (&http.Client{Timeout: 15 * time.Second}).Do(request)
	if err != nil {
		return target, codexUpdateFailure("official release metadata could not be reached")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return target, codexUpdateFailure(fmt.Sprintf("official release metadata returned HTTP %d", response.StatusCode))
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, 8<<20+1))
	if err != nil || len(data) > 8<<20 {
		return target, codexUpdateFailure("official release metadata could not be read")
	}
	var releases []codexRelease
	if channel == "latest" {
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
		if release.Draft || !strings.HasPrefix(release.Tag, "rust-v") || version == "" || agentSemver.FindString(version) != version || codexChannel(version) != channel {
			continue
		}
		if channel == "latest" && release.Prerelease {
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
		if asset.Size > 0 && strings.HasPrefix(asset.Digest, "sha256:") && len(asset.Digest) == 71 {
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
