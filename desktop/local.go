package main

import (
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type runningLocal struct {
	service bool
	cmd     *exec.Cmd
	url     string
	done    chan struct{}
	err     error
}

type LocalStatus struct {
	Port        int    `json:"port"`
	PortPending bool   `json:"portPending"`
	Installed   bool   `json:"installed"`
	Background  bool   `json:"background"`
	URL         string `json:"url"`
	Error       string `json:"error"`
}

func (c *Companion) GetLocalStatus(token string) (LocalStatus, error) {
	if err := c.authorize(token); err != nil {
		return LocalStatus{}, err
	}
	d, err := desktopServerPaths()
	if err != nil {
		return LocalStatus{}, err
	}
	installed, err := d.installed()
	if err != nil {
		return LocalStatus{}, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	status := LocalStatus{Installed: installed, Error: c.localError, Port: c.settings.backgroundPort()}
	if installed {
		status.Port = d.port()
	}
	if c.local != nil {
		status.URL = c.local.url
		status.Background = c.local.service
		status.PortPending = installed && status.Background && status.URL != "http://"+d.address+"/"
	}
	return status, nil
}

// Match the CLI default (internal/config.DefaultAddr). Foreground-only
// windows still use an isolated temporary listener alongside any CLI service.
func (s Settings) backgroundPort() int {
	if s.ServerPort == 0 {
		return 8311
	}
	return s.ServerPort
}

func (c *Companion) rememberPort(port int) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.settings.ServerPort == port {
		return nil
	}
	next := c.settings
	next.ServerPort = port
	if err := writeSettings(next); err != nil {
		return err
	}
	c.settings = next
	return nil
}

func (c *Companion) SetBackgroundServer(token string, enabled bool) (LocalStatus, error) {
	return c.configureServer(token, &enabled, nil)
}

func (c *Companion) SetServerPort(token string, port int) (LocalStatus, error) {
	return c.configureServer(token, nil, &port)
}

// The installed plist is authoritative, including older randomly chosen
// ports. Change its next launch without interrupting the current listener.
func (c *Companion) configureServer(token string, enabled *bool, port *int) (LocalStatus, error) {
	if err := c.authorize(token); err != nil {
		return LocalStatus{}, err
	}
	c.localStartMu.Lock()
	defer c.localStartMu.Unlock()
	d, err := desktopServerPaths()
	if err != nil {
		return LocalStatus{}, err
	}
	installed, err := d.installed()
	if err != nil {
		return LocalStatus{}, err
	}
	if enabled != nil && *enabled == installed {
		return c.GetLocalStatus(token)
	}
	if enabled != nil && !*enabled {
		if err := c.rememberPort(d.port()); err != nil {
			return LocalStatus{}, err
		}
		if err := os.Remove(d.plist); err != nil {
			return LocalStatus{}, err
		}
		return c.GetLocalStatus(token)
	}
	c.mu.Lock()
	running := c.local
	next := c.settings.backgroundPort()
	c.mu.Unlock()
	if port != nil {
		next = *port
	}
	addr := "127.0.0.1:" + strconv.Itoa(next)
	if !loopbackAddress(addr) {
		return LocalStatus{}, fmt.Errorf("Use a port from 1024 to 65535")
	}
	if installed && addr == d.address {
		return c.GetLocalStatus(token)
	}
	if running == nil || running.url != "http://"+addr+"/" {
		probe, err := net.Listen("tcp4", addr)
		if err != nil {
			return LocalStatus{}, fmt.Errorf("Port %d unavailable", next)
		}
		_ = probe.Close()
	}
	if !installed && enabled == nil {
		err = c.rememberPort(next)
	} else {
		previous := d.address
		d.address = addr
		err = d.install(previous)
	}
	if err != nil {
		return LocalStatus{}, err
	}
	return c.GetLocalStatus(token)
}

// startLocalChiso launches only the server bundled inside this app. All of
// its config, session socket, and durable pane data live under this app's own
// Application Support directory, away from any separately installed Chiso.
func (c *Companion) startLocalChiso() (string, error) {
	if desktopEnv("CHISO_DEV_INSTANCE") == "1" && desktopEnv("CHISO_NATIVE_DEV_URL") != "" {
		u, e := url.Parse(desktopEnv("CHISO_NATIVE_DEV_URL"))
		if e != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() != "8313" || u.User != nil {
			return "", fmt.Errorf("native dev requires dev-local on 127.0.0.1:8313")
		}
		c.local = &runningLocal{url: u.String(), service: true}
		return u.String(), nil
	}
	c.localStartMu.Lock()
	defer c.localStartMu.Unlock()
	c.mu.Lock()
	if c.local != nil {
		url := c.local.url
		c.mu.Unlock()
		return url, nil
	}
	c.mu.Unlock()

	d, err := desktopServerPaths()
	if err != nil {
		return "", c.localFailure(err)
	}
	root := d.root
	for _, dir := range []string{root, filepath.Join(root, "config"), filepath.Join(root, "data"), filepath.Join(root, "runtime")} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return "", c.localFailure(fmt.Errorf("create local Chiso directory: %w", err))
		}
	}
	installed, err := d.installed()
	if err != nil {
		return "", c.localFailure(err)
	}
	if installed {
		if err := d.start(); err != nil {
			return "", c.localFailure(err)
		}
		localURL := "http://" + d.address + "/"
		c.mu.Lock()
		c.local = &runningLocal{url: localURL, service: true}
		c.localError = ""
		c.mu.Unlock()
		return localURL, nil
	}
	serverPath := d.binary
	if _, err := os.Stat(serverPath); err != nil {
		return "", c.localFailure(fmt.Errorf("bundled Chiso server is missing: %w", err))
	}
	logPath := filepath.Join(root, "server.log")
	c.mu.Lock()
	preferredPort := c.settings.backgroundPort()
	c.mu.Unlock()
	for attempt := 0; attempt < 3; attempt++ {
		address := "127.0.0.1:0"
		if attempt == 0 {
			address = "127.0.0.1:" + strconv.Itoa(preferredPort)
		}
		listener, err := net.Listen("tcp", address)
		if err != nil && attempt == 0 {
			// An independent CLI service can already own the preferred port.
			// Keep the foreground app usable and report the actual address.
			listener, err = net.Listen("tcp", "127.0.0.1:0")
		}
		if err != nil {
			return "", c.localFailure(fmt.Errorf("reserve local port: %w", err))
		}
		addr := listener.Addr().String()
		_ = listener.Close()
		url := "http://" + addr + "/"

		logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
		if err != nil {
			return "", c.localFailure(fmt.Errorf("open local server log: %w", err))
		}
		cmd := exec.Command(serverPath, "app-serve", "--addr", addr)
		configureLocalServerProcess(cmd)
		cmd.Env = localServerEnv(root, filepath.Dir(serverPath))
		cmd.Stdout = logFile
		cmd.Stderr = logFile
		if err := cmd.Start(); err != nil {
			_ = logFile.Close()
			return "", c.localFailure(fmt.Errorf("launch bundled Chiso server: %w", err))
		}
		_ = logFile.Close()

		running := &runningLocal{cmd: cmd, url: url, done: make(chan struct{})}
		go func() {
			running.err = cmd.Wait()
			close(running.done)
			c.mu.Lock()
			if c.local == running {
				c.local = nil
				c.localError = fmt.Sprintf("Local Chiso stopped. See %s", logPath)
			}
			c.mu.Unlock()
		}()

		client := http.Client{Timeout: 350 * time.Millisecond}
		deadline := time.Now().Add(15 * time.Second)
		for time.Now().Before(deadline) {
			select {
			case <-running.done:
				// A stolen ephemeral port can make bind fail. Try another one.
				goto nextPort
			default:
			}
			response, requestErr := client.Get(url)
			if requestErr == nil {
				body, readErr := io.ReadAll(io.LimitReader(response.Body, 128*1024))
				_ = response.Body.Close()
				if readErr == nil && response.StatusCode == http.StatusOK && (strings.Contains(string(body), "<chiso-app>") || strings.Contains(string(body), "<mux-app>")) {
					c.mu.Lock()
					select {
					case <-running.done:
						c.mu.Unlock()
						goto nextPort
					default:
						c.local = running
						c.localError = ""
						c.mu.Unlock()
						return url, nil
					}
				}
			}
			time.Sleep(75 * time.Millisecond)
		}
		terminateLocalServerProcess(cmd)
		select {
		case <-running.done:
		case <-time.After(2 * time.Second):
			forceStopLocalServerProcess(cmd)
			select {
			case <-running.done:
			case <-time.After(time.Second):
				log.Print("local server did not exit after SIGKILL during startup")
			}
		}
		return "", c.localFailure(fmt.Errorf("local Chiso did not become ready; see %s", logPath))
	nextPort:
	}
	return "", c.localFailure(fmt.Errorf("local Chiso exited before opening; see %s", logPath))
}

func (c *Companion) localFailure(err error) error {
	c.mu.Lock()
	c.localError = err.Error()
	c.mu.Unlock()
	return err
}

func localServerEnv(root, macOSDir string) []string {
	env := make([]string, 0, len(os.Environ())+3)
	home, _ := os.UserHomeDir()
	path := os.Getenv("PATH")
	// Resolve gh's config before overriding the host's XDG_CONFIG_HOME. Finder
	// launches must see a login the user made in their terminal. Preserve an
	// existing app-local gh account instead of silently switching its identity.
	ghConfig := os.Getenv("GH_CONFIG_DIR")
	if ghConfig == "" {
		legacy := filepath.Join(root, "config", "gh")
		if _, err := os.Stat(filepath.Join(legacy, "hosts.yml")); err == nil || !os.IsNotExist(err) {
			ghConfig = legacy
		} else {
			base := os.Getenv("XDG_CONFIG_HOME")
			if base == "" {
				base = filepath.Join(home, ".config")
			}
			ghConfig = filepath.Join(base, "gh")
		}
	}
	// Preserve native Crush configuration before isolating Chiso's own storage.
	crushConfig := os.Getenv("CRUSH_GLOBAL_CONFIG")
	if crushConfig == "" {
		base := os.Getenv("XDG_CONFIG_HOME")
		if base == "" {
			base = filepath.Join(home, ".config")
		}
		crushConfig = filepath.Join(base, "crush")
		legacy := filepath.Join(root, "config", "crush")
		for _, name := range []string{"crush.json", "crushrc"} {
			if _, err := os.Stat(filepath.Join(legacy, name)); err == nil {
				crushConfig = legacy
				break
			}
		}
	}
	crushData := os.Getenv("CRUSH_GLOBAL_DATA")
	if crushData == "" {
		base := os.Getenv("XDG_DATA_HOME")
		if base == "" {
			base = filepath.Join(home, ".local", "share")
		}
		crushData = filepath.Join(base, "crush")
		legacy := filepath.Join(root, "data", "crush")
		if _, err := os.Stat(filepath.Join(legacy, "crush.json")); err == nil {
			crushData = legacy
		}
	}
	// Finder provides a sparse PATH. Include the standard per-user and Homebrew
	// locations so agents already installed on this Mac are discovered.
	search := []string{macOSDir, filepath.Join(home, ".local", "bin"), filepath.Join(home, ".local", "share", "mise", "shims"), filepath.Join(home, ".asdf", "shims"), filepath.Join(home, ".volta", "bin"), filepath.Join(home, ".opencode", "bin"), filepath.Join(home, "Library", "pnpm"), "/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", path}
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		switch key {
		case "CRUSH_GLOBAL_CONFIG", "CRUSH_GLOBAL_DATA", "GH_CONFIG_DIR", "PATH", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "CHISO_DEV_INSTANCE", "CHISO_SESSION_STATE_DIR", "CHISO_HOOK_REPORT_ROOT", "MUXTERM_DEV_INSTANCE", "MUXTERM_SESSION_STATE_DIR", "MUXTERM_HOOK_REPORT_ROOT", "CHISO_SERVICE_SCOPE", "MUXTERM_SERVICE_SCOPE", "INVOCATION_ID":
			continue
		}
		env = append(env, entry)
	}
	// The signed-app verification fixture is confined to disposable Actions
	// runners. It never receives a real GitHub credential.
	if fixture := desktopEnv("MUXTERM_MAC_UPDATE_FIXTURE_BASE_URL"); fixture != "" && os.Getenv("GITHUB_ACTIONS") == "true" {
		parsed, err := url.Parse(fixture)
		if err == nil && parsed.Scheme == "http" && parsed.Hostname() == "127.0.0.1" && parsed.Port() != "" && parsed.User == nil {
			filtered := env[:0]
			for _, entry := range env {
				key, _, _ := strings.Cut(entry, "=")
				if key != "GH_TOKEN" && key != "GITHUB_TOKEN" && key != "CHISO_UPDATE_API_URL" && key != "MUXTERM_UPDATE_API_URL" {
					filtered = append(filtered, entry)
				}
			}
			env = append(filtered, "GH_TOKEN=chiso-actions-fixture-only", "CHISO_UPDATE_API_URL="+strings.TrimRight(fixture, "/")+"/repos/kenotron-ms/chiso/releases/latest")
		}
	}
	if socket, e := browserControlSocketPath(); e == nil {
		env = append(env, "CHISO_BROWSER_CONTROL_SOCKET="+socket)
	}
	return append(env,
		"PATH="+strings.Join(search, string(os.PathListSeparator)),
		"GH_CONFIG_DIR="+ghConfig,
		"CRUSH_GLOBAL_CONFIG="+crushConfig,
		"CRUSH_GLOBAL_DATA="+crushData,
		"NPM_CONFIG_PREFIX="+filepath.Join(home, ".local"),
		"XDG_CONFIG_HOME="+filepath.Join(root, "config"),
		"XDG_DATA_HOME="+filepath.Join(root, "data"),
		"XDG_CACHE_HOME="+filepath.Join(root, "cache"),
		"XDG_RUNTIME_DIR="+filepath.Join(root, "runtime"),
	)
}

func (c *Companion) stopLocalChiso() {
	c.mu.Lock()
	running := c.local
	c.local = nil
	c.mu.Unlock()
	if running == nil || running.service {
		return
	}
	terminateLocalServerProcess(running.cmd)
	select {
	case <-running.done:
		return
	case <-time.After(750 * time.Millisecond):
		forceStopLocalServerProcess(running.cmd)
		select {
		case <-running.done:
		case <-time.After(time.Second):
			log.Print("local server did not exit after SIGKILL during Quit")
		}
	}
}
