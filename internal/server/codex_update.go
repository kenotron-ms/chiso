package server

// Codex publishes both the portable launcher and platform payloads as versions
// of the same npm package. Resolve a channel, then validate the selected manifest
// and its applicable payload; a version string alone is not an install target.
import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type codexUpdateTarget struct {
	Version string `json:"version"`
	Method  string `json:"method"`
	OS      string `json:"os"`
	CPU     string `json:"cpu"`
	Digest  string `json:"digest"`
}
type codexNPMManifest struct {
	Name                 string            `json:"name"`
	Version              string            `json:"version"`
	OS                   []string          `json:"os,omitempty"`
	CPU                  []string          `json:"cpu,omitempty"`
	Libc                 []string          `json:"libc,omitempty"`
	Bin                  json.RawMessage   `json:"bin,omitempty"`
	OptionalDependencies map[string]string `json:"optionalDependencies,omitempty"`
	Dist                 struct {
		Integrity string `json:"integrity"`
		Shasum    string `json:"shasum"`
	} `json:"dist"`
}

func (t codexUpdateTarget) token() string {
	data, _ := json.Marshal(t)
	return base64.RawURLEncoding.EncodeToString(data)
}
func codexUpdateFailure(detail string) error {
	return fmt.Errorf("Codex update unavailable: %s. Your current installation is kept. Refresh Codex to check again", detail)
}
func codexInstallMethod(path string) string {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "unknown"
	}
	home, _ := os.UserHomeDir()
	codexHome := os.Getenv("CODEX_HOME")
	if codexHome == "" {
		codexHome = filepath.Join(home, ".codex")
	}
	standalone, _ := filepath.Abs(filepath.Join(codexHome, "packages", "standalone"))
	standalone, standaloneErr := filepath.EvalSymlinks(standalone)
	if relative, relErr := filepath.Rel(standalone, resolved); standaloneErr == nil && relErr == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(os.PathSeparator)) {
		return "standalone"
	}
	// Do not turn Homebrew, custom native binaries, or another package manager
	// into a global npm install merely because they are not standalone.
	for dir := filepath.Dir(resolved); dir != filepath.Dir(dir); dir = filepath.Dir(dir) {
		data, err := os.ReadFile(filepath.Join(dir, "package.json"))
		if err != nil {
			continue
		}
		var pkg struct {
			Name string `json:"name"`
		}
		if json.Unmarshal(data, &pkg) == nil && pkg.Name == "@openai/codex" {
			return "npm"
		}
	}
	return "unknown"
}
func codexChannel(version string) string {
	version = codexReleaseVersion(version)
	_, pre, found := strings.Cut(strings.SplitN(version, "+", 2)[0], "-")
	if !found {
		return "latest"
	}
	channel := strings.SplitN(pre, ".", 2)[0]
	if channel == "alpha" || channel == "beta" {
		return channel
	}
	return ""
}
func codexReleaseVersion(version string) string {
	for _, platform := range []string{"linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"} {
		version = strings.TrimSuffix(version, "-"+platform)
	}
	return version
}
func codexNPMOutput(ctx context.Context, args ...string) ([]byte, error) {
	npm, err := sdkExecutablePath("npm")
	if err != nil {
		return nil, codexUpdateFailure("npm could not be found")
	}
	request, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	// Global installs ignore project npmrc files. Read the same effective
	// user/global registry, auth and platform configuration as install -g.
	args = append([]string{"--global"}, args...)
	output, err := exec.CommandContext(request, npm, args...).Output()
	if err != nil {
		return output, codexUpdateFailure("npm could not verify metadata using your configured registry; check its connection and sign-in")
	}
	return output, nil
}
func codexNPMPlatform(ctx context.Context) (string, string, string, error) {
	node, err := sdkExecutablePath("node")
	if err != nil {
		return "", "", "", codexUpdateFailure("Node.js could not be found")
	}
	// npm shims can use a different Node than PATH. Ask npm's own script
	// environment for its actual driver. --call with no packages and --offline
	// executes this local probe without resolving or installing any package.
	output, err := codexNPMOutput(ctx, "exec", "--offline", "--call", shellLibraryQuote(node)+" -p "+shellLibraryQuote("process.env.npm_node_execpath || ''"))
	if err != nil {
		return "", "", "", err
	}
	driver := strings.TrimSpace(string(output))
	if !filepath.IsAbs(driver) {
		return "", "", "", codexUpdateFailure("npm's executing Node.js could not be established")
	}
	request, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	output, err = exec.CommandContext(request, driver, "-p", `JSON.stringify({os:process.platform,cpu:process.arch,libc:process.platform==='linux'?(process.report.getReport().header.glibcVersionRuntime?'glibc':'musl'):''})`).Output()
	var platform struct {
		OS   string `json:"os"`
		CPU  string `json:"cpu"`
		Libc string `json:"libc"`
	}
	if err != nil || json.Unmarshal(output, &platform) != nil || platform.OS == "" || platform.CPU == "" {
		return "", "", "", codexUpdateFailure("npm's Node.js platform could not be determined")
	}
	if platform.OS != runtime.GOOS {
		return "", "", "", codexUpdateFailure("npm and the installer host disagree on the operating system")
	}
	// Observe overrides; never bypass or silently rewrite them. Rosetta's
	// actual Node architecture remains supported.
	for _, field := range []struct{ name, value string }{{"os", platform.OS}, {"cpu", platform.CPU}} {
		output, err = codexNPMOutput(ctx, "config", "get", field.name)
		if err != nil {
			return "", "", "", err
		}
		value := strings.TrimSpace(string(output))
		if value != "" && value != "null" && value != "undefined" && value != field.value {
			return "", "", "", codexUpdateFailure("npm " + field.name + " override does not match the executing Node.js platform")
		}
	}
	return platform.OS, platform.CPU, platform.Libc, nil
}
func codexAllows(values []string, actual string) bool {
	positive := false
	matched := false
	for _, value := range values {
		if value == "!"+actual || value == "!any" {
			return false
		}
		if !strings.HasPrefix(value, "!") {
			positive = true
			if value == actual || value == "any" {
				matched = true
			}
		}
	}
	return !positive || matched
}
func codexManifest(ctx context.Context, selector string) (codexNPMManifest, error) {
	var manifest codexNPMManifest
	output, err := codexNPMOutput(ctx, "view", selector, "--json", "--prefer-online", "--fetch-retries=0", "--fetch-timeout=10000", "--update-notifier=false")
	if err != nil {
		var failure struct {
			Error struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		if json.Unmarshal(output, &failure) == nil && (failure.Error.Code == "ETARGET" || failure.Error.Code == "E404") {
			return manifest, codexUpdateFailure("the configured registry has no manifest for " + selector)
		}
		return manifest, err
	}
	if len(output) > 4<<20 || json.Unmarshal(output, &manifest) != nil || manifest.Name != "@openai/codex" || manifest.Version == "" || agentSemver.FindString(manifest.Version) != manifest.Version {
		return manifest, codexUpdateFailure("the registry returned an invalid Codex manifest")
	}
	if manifest.Dist.Integrity == "" && manifest.Dist.Shasum == "" {
		return manifest, codexUpdateFailure("the selected manifest has no package integrity metadata")
	}
	return manifest, nil
}

// A mirror can synthesize latest from platform payload versions instead of
// preserving the publisher's channel tag. Recover through that same registry's
// version inventory, selecting a portable release in the requested channel.
// Never change registries, cross channels, or derive a version by string order.
func codexNPMChannelManifest(ctx context.Context, channel, current string) (codexNPMManifest, error) {
	manifest, err := codexManifest(ctx, "@openai/codex@"+channel)
	if err != nil {
		return manifest, err
	}
	if codexReleaseVersion(manifest.Version) == manifest.Version && codexChannel(manifest.Version) == channel {
		return manifest, nil
	}
	output, err := codexNPMOutput(ctx, "view", "@openai/codex", "versions", "--json", "--prefer-online", "--fetch-retries=0", "--fetch-timeout=10000", "--update-notifier=false")
	if err != nil {
		return codexNPMManifest{}, err
	}
	var versions []string
	if len(output) > 4<<20 || json.Unmarshal(output, &versions) != nil {
		return codexNPMManifest{}, codexUpdateFailure("the registry returned an invalid Codex version inventory")
	}
	selected := ""
	current = codexReleaseVersion(current)
	for _, version := range versions {
		if version == "" || agentSemver.FindString(version) != version || codexReleaseVersion(version) != version || codexChannel(version) != channel {
			continue
		}
		if current != "" && olderAgentVersion(version, current) {
			continue
		}
		if selected == "" || olderAgentVersion(selected, version) {
			selected = version
		}
	}
	if selected == "" {
		return codexNPMManifest{}, codexUpdateFailure("the registry has no portable Codex release in the " + channel + " channel at or above the installed version")
	}
	manifest, err = codexManifest(ctx, "@openai/codex@"+selected)
	if err == nil && manifest.Version != selected {
		return codexNPMManifest{}, codexUpdateFailure("the registry returned a different version for the selected Codex release")
	}
	return manifest, err
}

func resolveCodexNPMUpdate(ctx context.Context, current string) (codexUpdateTarget, error) {
	target := codexUpdateTarget{Method: "npm"}
	var err error
	var libc string
	target.OS, target.CPU, libc, err = codexNPMPlatform(ctx)
	if err != nil {
		return target, err
	}
	channel := codexChannel(current)
	if channel == "" {
		return target, codexUpdateFailure("the installed prerelease channel is not supported for automatic updates")
	}
	manifest, err := codexNPMChannelManifest(ctx, channel, current)
	if err != nil {
		return target, err
	}
	target.Version = manifest.Version
	if !codexAllows(manifest.OS, target.OS) || !codexAllows(manifest.CPU, target.CPU) {
		return target, codexUpdateFailure(fmt.Sprintf("%s is incompatible with %s/%s", manifest.Version, target.OS, target.CPU))
	}
	if codexChannel(manifest.Version) != channel {
		return target, codexUpdateFailure("the " + channel + " tag points to a different release channel")
	}

	// A platform payload may be a valid dependency without exposing a CLI. It
	// must never replace the launcher as a direct global installation.
	var bins map[string]string
	var bin string
	_ = json.Unmarshal(manifest.Bin, &bins)
	_ = json.Unmarshal(manifest.Bin, &bin)
	if bins["codex"] == "" && bin == "" {
		return target, codexUpdateFailure("the selected package does not provide the codex command")
	}
	selected := []codexNPMManifest{manifest}
	alias := "@openai/codex-" + target.OS + "-" + target.CPU
	if spec, ok := manifest.OptionalDependencies[alias]; ok {
		const prefix = "npm:@openai/codex@"
		if !strings.HasPrefix(spec, prefix) {
			return target, codexUpdateFailure("the platform payload is not an exact Codex package alias")
		}
		version := strings.TrimPrefix(spec, prefix)
		if agentSemver.FindString(version) != version || version == "" {
			return target, codexUpdateFailure("the platform payload version is not pinned")
		}
		payload, err := codexManifest(ctx, "@openai/codex@"+version)
		if err != nil {
			return target, err
		}
		if payload.Version != version || !codexAllows(payload.OS, target.OS) || !codexAllows(payload.CPU, target.CPU) || codexReleaseVersion(version) != codexReleaseVersion(manifest.Version) {
			return target, codexUpdateFailure("the selected launcher has an incompatible platform payload")
		}
		selected = append(selected, payload)
	} else if len(manifest.OptionalDependencies) > 0 {
		for name := range manifest.OptionalDependencies {
			if strings.HasPrefix(name, "@openai/codex-") {
				return target, codexUpdateFailure("the selected launcher has no payload for " + target.OS + "/" + target.CPU)
			}
		}
	}
	for _, pkg := range selected {
		if len(pkg.Libc) > 0 && (libc == "" || !codexAllows(pkg.Libc, libc)) {
			return target, codexUpdateFailure("the selected package libc constraints do not match npm's Node.js")
		}
	}

	data, _ := json.Marshal(selected)
	target.Digest = fmt.Sprintf("%x", sha256.Sum256(data))
	return target, nil
}
func decodeCodexTarget(token string) (codexUpdateTarget, error) {
	data, err := base64.RawURLEncoding.DecodeString(token)
	var target codexUpdateTarget
	if err != nil || json.Unmarshal(data, &target) != nil || target.Version == "" || agentSemver.FindString(target.Version) != target.Version {
		return target, errors.New("Invalid Codex update selection; refresh Codex before updating")
	}
	return target, nil
}
func checkedCodexTarget(expected string, actual codexUpdateTarget) error {
	if expected == "" {
		return nil
	}
	prior, err := decodeCodexTarget(expected)
	if err != nil {
		return err
	}
	if prior.Method != actual.Method {
		return codexUpdateFailure("the installation method changed; refresh its status before updating")
	}
	if prior.OS != actual.OS || prior.CPU != actual.CPU {
		return codexUpdateFailure("the setup process uses a different platform; open Agent settings on the installation host and refresh there")
	}
	if prior.Version != actual.Version {
		return codexUpdateFailure("the selected channel now resolves to a different version; refresh the available update")
	}
	if prior.Digest != actual.Digest {
		return codexUpdateFailure("package metadata changed between the check and setup; refresh, and if this repeats check the registry configuration used by the setup process")
	}

	return nil
}

// Standalone updates stay on the official installer and its release assets;
// they do not acquire a dependency on a separately installed npm or Node.js.
func resolveCodexUpdate(ctx context.Context, path, current string) (codexUpdateTarget, error) {
	if current == "" || agentSemver.FindString(current) != current {
		return codexUpdateTarget{}, codexUpdateFailure("the installed version could not be established")
	}
	method := codexInstallMethod(path)
	switch method {
	case "npm":
		return resolveCodexNPMUpdate(ctx, current)
	case "standalone":
		return resolveCodexStandaloneUpdate(ctx, current)
	default:
		return codexUpdateTarget{}, codexUpdateFailure("this installation is managed outside the supported npm or standalone routes; update it with its existing package manager")
	}
}
