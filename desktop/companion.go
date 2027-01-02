package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/kenotron-ms/chiso/internal/browserhost"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

type Settings struct {
	ServerPort         int    `json:"serverPort,omitempty"`
	ServerURL          string `json:"serverURL"`
	SSHHost            string `json:"sshHost"`
	KeepSessionsOnQuit *bool  `json:"keepSessionsOnQuit,omitempty"`
}

type Forward struct {
	Port int    `json:"port"`
	URL  string `json:"url"`
}

type runningForward struct {
	cmd  *exec.Cmd
	done chan error
	log  *syncBuffer
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.b.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.b.String()
}

type Companion struct {
	browserStreams    *browserhost.Manager
	browserHostname   string
	browserScale      float64
	mu                sync.Mutex
	localStartMu      sync.Mutex
	bridgeMu          sync.Mutex
	updateMu          sync.Mutex
	autoMu            sync.Mutex
	autoRecord        macAutomaticRecord
	macUpdaterReady   atomic.Bool
	replacingApp      atomic.Bool
	autoStop          chan struct{}
	autoWake          chan struct{}
	app               *application.App
	token             string
	settings          Settings
	local             *runningLocal
	localError        string
	activeChisoURL    string
	forwards          map[int]*runningForward
	browserSeq        int
	browserTabs       map[string]*browserTab
	activeBrowser     string
	browserRect       browserRect
	browserExclusions []browserExclusion
	browserVisible    bool
	browserControl    *http.Server
	browserListener   net.Listener
	browserSocket     string
	browserRefs       map[string]browserRefSnapshot
}

func (c *Companion) authorize(token string) error {
	if token != c.token || token == "" {
		return errors.New("settings window authorization failed")
	}
	return nil
}

func newCompanion() *Companion {
	c := &Companion{forwards: make(map[int]*runningForward)}
	c.autoStop = make(chan struct{})
	c.autoWake = make(chan struct{}, 1)
	c.loadMacAutomaticUpdate()
	if data, err := os.ReadFile(settingsPath()); err == nil {
		_ = json.Unmarshal(data, &c.settings)
	}
	return c
}

func settingsPath() string {
	_, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(desktopRoot(), "settings.json")
}

func (c *Companion) GetSettings(token string) (Settings, error) {
	if err := c.authorize(token); err != nil {
		return Settings{}, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.settings, nil
}

func (c *Companion) SaveSettings(token string, s Settings) error {
	if err := c.authorize(token); err != nil {
		return err
	}
	s.ServerURL = strings.TrimSpace(s.ServerURL)
	s.SSHHost = strings.TrimSpace(s.SSHHost)
	if s.ServerURL != "" {
		u, err := url.Parse(s.ServerURL)
		if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.Fragment != "" {
			return errors.New("enter a full http:// or https:// Chiso URL")
		}
		if u.Scheme == "http" && u.Hostname() != "localhost" && u.Hostname() != "127.0.0.1" {
			return errors.New("use https:// for a remote Chiso URL")
		}
		s.ServerURL = strings.TrimRight(u.String(), "/") + "/"
	}
	if s.SSHHost != "" && (strings.HasPrefix(s.SSHHost, "-") || strings.ContainsAny(s.SSHHost, " \t\r\n")) {
		return errors.New("SSH host must be one SSH alias or user@host, with no spaces")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	s.ServerPort = c.settings.ServerPort
	s.KeepSessionsOnQuit = c.settings.KeepSessionsOnQuit
	if s.SSHHost != c.settings.SSHHost && len(c.forwards) > 0 {
		return errors.New("stop current port forwards before changing the SSH host")
	}
	if err := writeSettings(s); err != nil {
		return err
	}
	c.settings = s
	return nil
}

func writeSettings(s Settings) error {
	path := settingsPath()
	if path == "" {
		return errors.New("cannot find user configuration directory")
	}
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	if err := os.WriteFile(path, append(data, '\n'), 0600); err != nil {
		return err
	}
	return nil
}

func (c *Companion) SaveQuitPreference(token string, keep bool) error {
	if err := c.authorize(token); err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	s := c.settings
	s.KeepSessionsOnQuit = &keep
	if err := writeSettings(s); err != nil {
		return err
	}
	c.settings = s
	return nil
}

func (c *Companion) shouldQuit() bool {
	if desktopEnv("CHISO_DEV_INSTANCE") == "1" {
		return true
	}
	if d, err := desktopServerPaths(); err == nil {
		if installed, _ := d.installed(); installed {
			return true
		}
	}
	c.mu.Lock()
	preference := c.settings.KeepSessionsOnQuit
	c.mu.Unlock()
	if preference != nil || !localSessiondAlive() {
		return true
	}
	keep, chosen := promptQuitPreference()
	if !chosen {
		return false
	}
	if err := c.SaveQuitPreference(c.token, keep); err != nil {
		// Apply the choice for this Quit even when persistence fails.
		c.mu.Lock()
		c.settings.KeepSessionsOnQuit = &keep
		c.mu.Unlock()
	}
	return true
}

func (c *Companion) OpenChisoWindow(token string) error {
	if err := c.authorize(token); err != nil {
		return err
	}
	if err := c.openChisoWindow(); err != nil {
		return err
	}
	if window, ok := c.app.Window.GetByName("companion"); ok {
		window.Hide()
	}
	return nil
}

func (c *Companion) openChisoWindow() error {
	localURL, err := c.startLocalChiso()
	if err != nil {
		return err
	}
	return c.openChisoURL(localURL)
}

func (c *Companion) OpenRemoteChisoWindow(token string) error {
	if err := c.authorize(token); err != nil {
		return err
	}
	c.mu.Lock()
	s := c.settings
	c.mu.Unlock()
	if s.ServerURL == "" {
		return errors.New("save the remote Chiso URL first")
	}
	server, _ := url.Parse(s.ServerURL)
	if s.SSHHost != "" && (server.Hostname() == "localhost" || server.Hostname() == "127.0.0.1") && server.Port() != "" {
		port, err := strconv.Atoi(server.Port())
		if err != nil {
			return err
		}
		if _, err := c.StartForward(c.token, port); err != nil {
			return err
		}
	}
	if err := c.openChisoURL(s.ServerURL); err != nil {
		return err
	}
	if window, ok := c.app.Window.GetByName("companion"); ok {
		window.Hide()
	}
	return nil
}

func (c *Companion) openChisoURL(rawURL string) error {
	c.bridgeMu.Lock()
	c.mu.Lock()
	c.activeChisoURL = rawURL
	c.mu.Unlock()
	c.browserCloseAll()
	c.bridgeMu.Unlock()
	if window, ok := c.app.Window.GetByName("chiso"); ok {
		window.SetURL(rawURL)
		window.Show()
		window.Focus()
		return nil
	}
	shellStyle, err := assets.ReadFile("assets/shell.css")
	if err != nil {
		return err
	}
	browserBridge, err := assets.ReadFile("assets/browser.js")
	if err != nil {
		return err
	}
	browserJS := ""
	if runtime.GOOS == "darwin" {
		browserJS = string(browserBridge)
	}
	c.app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name: "chiso", Title: "Chiso", URL: rawURL,
		Width: 1400, Height: 900, MinWidth: 700, MinHeight: 500,
		// Wails beta.28's Mac CSS injector interpolates raw CSS into a JS
		// single-quoted string, so newlines make it fail. Quote it as JS instead.
		JS: "(() => {" +
			"let style = document.getElementById('chiso-native-shell-style');" +
			"if (!style) { style = document.createElement('style'); style.id = 'chiso-native-shell-style'; document.head.appendChild(style); }" +
			"style.textContent = " + strconv.Quote(string(shellStyle)) + ";" +
			"window.chisoDesktopVersion = " + strconv.Quote(desktopBundleVersion()) + ";" +
			"})();" + browserJS,
		BackgroundColour: application.NewRGB(232, 232, 237),
		Mac: application.MacWindow{
			TitleBar: application.MacTitleBarHidden,
		},
	})
	return nil
}

func (c *Companion) showSettings() {
	if window, ok := c.app.Window.GetByName("companion"); ok {
		window.Show()
		window.Focus()
	}
}

func (c *Companion) OpenChisoBrowser(token string) error {
	if err := c.authorize(token); err != nil {
		return err
	}
	localURL, err := c.startLocalChiso()
	if err != nil {
		return err
	}
	return c.app.Browser.OpenURL(localURL)
}

func (c *Companion) OpenBrowserTab(token, rawURL string) (string, error) {
	return c.openBrowserTab(token, rawURL, false)
}

func (c *Companion) openBrowserTab(token, rawURL string, background bool) (string, error) {
	return c.openBrowserChatTab(token, rawURL, background, "")
}

func (c *Companion) openBrowserChatTab(token, rawURL string, background bool, sessionID string) (string, error) {
	if err := c.authorize(token); err != nil {
		return "", err
	}
	u, err := c.prepareBrowserURL(rawURL)
	if err != nil {
		return "", err
	}
	c.bridgeMu.Lock()
	defer c.bridgeMu.Unlock()
	c.mu.Lock()
	c.browserSeq++
	seq := c.browserSeq
	c.mu.Unlock()
	id := fmt.Sprintf("browser-%d", seq)
	if sessionID != "" {
		id = sessionID + ":" + id
	}
	if err := c.browserOpen(id, u.String(), !background && sessionID == ""); err != nil {
		return "", err
	}
	c.announceBrowserTab(id, rawURL, background, sessionID)
	return id, nil
}

func (c *Companion) announceBrowserTab(id, rawURL string, background bool, sessionID string) {
	payload, _ := json.Marshal(struct {
		ID         string `json:"id"`
		URL        string `json:"url"`
		SessionID  string `json:"sessionId,omitempty"`
		Background bool   `json:"background,omitempty"`
	}{id, rawURL, sessionID, background})
	c.evalChisoJS("(() => { const detail = " + string(payload) + "; if (window.__chisoDesktopOpen) window.__chisoDesktopOpen(detail); else (window.__chisoPendingBrowserOpens ||= []).push(detail); })()")
}

func (c *Companion) prepareBrowserURL(rawURL string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil {
		return nil, errors.New("enter a full http:// or https:// URL")
	}
	if u.Scheme == "http" && u.Hostname() != "localhost" && u.Hostname() != "127.0.0.1" {
		return nil, errors.New("use https:// for a non-local browser tab")
	}
	if (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1") && u.Port() != "" {
		port, err := strconv.Atoi(u.Port())
		if err != nil || port < 1 || port > 65535 {
			return nil, errors.New("invalid localhost port")
		}
		c.mu.Lock()
		host := c.settings.SSHHost
		c.mu.Unlock()
		if host != "" {
			if _, err := c.StartForward(c.token, port); err != nil {
				return nil, err
			}
		}
	}
	return u, nil
}

// External links use the system browser or mail handler, not the in-app tab.
// Keep the tab's HTTPS-only rule separate from links the chat renderer allows.
func prepareExternalURL(rawURL string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.User != nil {
		return nil, errors.New("invalid external link")
	}
	switch u.Scheme {
	case "http", "https":
		if u.Host == "" {
			return nil, errors.New("invalid external web link")
		}
	case "mailto":
		if u.Opaque == "" && u.Path == "" && u.RawQuery == "" {
			return nil, errors.New("invalid email link")
		}
	default:
		return nil, errors.New("unsupported external link")
	}
	return u, nil
}

func (c *Companion) ListForwards(token string) ([]Forward, error) {
	if err := c.authorize(token); err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	list := make([]Forward, 0, len(c.forwards))
	for port := range c.forwards {
		list = append(list, Forward{Port: port, URL: previewURL(port)})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Port < list[j].Port })
	return list, nil
}

func previewURL(port int) string { return "http://localhost:" + strconv.Itoa(port) + "/" }

func (c *Companion) StartForward(token string, port int) (Forward, error) {
	if err := c.authorize(token); err != nil {
		return Forward{}, err
	}
	if port < 1 || port > 65535 {
		return Forward{}, errors.New("port must be between 1 and 65535")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, exists := c.forwards[port]; exists {
		return Forward{Port: port, URL: previewURL(port)}, nil
	}
	if c.settings.SSHHost == "" {
		return Forward{}, errors.New("save the SSH host first")
	}
	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	probe, err := net.Listen("tcp", addr)
	if err != nil {
		return Forward{}, fmt.Errorf("local port %d is already in use: %w", port, err)
	}
	_ = probe.Close()

	// Only the child SSH process started here is ever stopped by this app.
	cmd := exec.Command("ssh", "-N", "-T", "-o", "BatchMode=yes",
		"-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=10",
		"-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=3",
		"-L", fmt.Sprintf("127.0.0.1:%d:127.0.0.1:%d", port, port), c.settings.SSHHost)
	log := &syncBuffer{}
	cmd.Stderr = log
	if err := cmd.Start(); err != nil {
		return Forward{}, fmt.Errorf("start ssh: %w", err)
	}
	running := &runningForward{cmd: cmd, done: make(chan error, 1), log: log}
	go func() { running.done <- cmd.Wait() }()

	deadline := time.Now().Add(12 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case err := <-running.done:
			return Forward{}, fmt.Errorf("ssh forwarding failed: %v: %s", err, strings.TrimSpace(log.String()))
		default:
		}
		conn, err := net.DialTimeout("tcp", addr, 100*time.Millisecond)
		if err == nil {
			_ = conn.Close()
			c.forwards[port] = running
			go c.watchForward(port, running)
			return Forward{Port: port, URL: previewURL(port)}, nil
		}
		time.Sleep(75 * time.Millisecond)
	}
	_ = cmd.Process.Kill()
	<-running.done
	return Forward{}, fmt.Errorf("ssh did not open local port %d: %s", port, strings.TrimSpace(log.String()))
}

func (c *Companion) watchForward(port int, running *runningForward) {
	<-running.done
	c.mu.Lock()
	if c.forwards[port] == running {
		delete(c.forwards, port)
	}
	c.mu.Unlock()
}

func (c *Companion) StopForward(token string, port int) error {
	if err := c.authorize(token); err != nil {
		return err
	}
	c.mu.Lock()
	running := c.forwards[port]
	delete(c.forwards, port)
	c.mu.Unlock()
	if running == nil {
		return errors.New("that port is not forwarded")
	}
	return running.cmd.Process.Kill()
}

func (c *Companion) OpenPreview(token string, port int) error {
	if err := c.authorize(token); err != nil {
		return err
	}
	c.mu.Lock()
	_, active := c.forwards[port]
	c.mu.Unlock()
	if !active {
		return errors.New("forward the port first")
	}
	return c.app.Browser.OpenURL(previewURL(port))
}

func (c *Companion) close() {
	c.stopBrowserControl()
	// Updater.Restart calls App.Quit synchronously from the automatic-update
	// goroutine, so shutdown must signal cancellation without joining it.
	close(c.autoStop)
	c.mu.Lock()
	forwards := c.forwards
	c.forwards = make(map[int]*runningForward)
	stopSessions := c.settings.KeepSessionsOnQuit != nil && !*c.settings.KeepSessionsOnQuit
	c.mu.Unlock()
	for _, running := range forwards {
		_ = running.cmd.Process.Kill()
	}
	c.localStartMu.Lock()
	defer c.localStartMu.Unlock()
	c.mu.Lock()
	serviceURL := ""
	if c.local != nil && c.local.service {
		serviceURL = c.local.url
	}
	c.mu.Unlock()
	c.stopLocalChiso()
	if d, err := desktopServerPaths(); err == nil {
		installed, err := d.installed()
		if err != nil {
			log.Printf("Check login item: %v", err)
			return
		}
		// During an app swap the replacement app boots the signed new server.
		sameService := installed && serviceURL == "http://"+d.address+"/"
		if serviceURL != "" && (!sameService || c.replacingApp.Load()) {
			if err := d.stop(); err != nil {
				log.Printf("Stop login item: %v", err)
				return
			}
		}
		if installed {
			if !sameService && !c.replacingApp.Load() {
				if err := d.start(); err != nil {
					log.Printf("Start login item: %v", err)
				}
			}
			return
		}
	}
	if stopSessions {
		stopOwnedSessiond()
	}
}
