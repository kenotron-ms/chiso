package main

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// The desktop and the CLI have different owners, state roots and launchd labels.
const desktopServerLabel = "io.ampbox.chiso.desktop.server"
const legacyDesktopServerLabel = "io.ampbox.muxterm.desktop.server"

type desktopServer struct {
	plist, binary, root, address, label string
}

func desktopServerPaths() (desktopServer, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return desktopServer{}, err
	}
	_, err = os.UserConfigDir()
	if err != nil {
		return desktopServer{}, err
	}
	executable, err := os.Executable()
	if err != nil {
		return desktopServer{}, err
	}
	label := desktopServerLabel
	legacy := filepath.Join(home, "Library", "LaunchAgents", legacyDesktopServerLabel+".plist")
	canonical := filepath.Join(home, "Library", "LaunchAgents", desktopServerLabel+".plist")
	if _, err := os.Stat(canonical); os.IsNotExist(err) {
		if _, err := os.Stat(legacy); err == nil {
			label = legacyDesktopServerLabel
		}
	}
	return desktopServer{
		label:  label,
		plist:  filepath.Join(home, "Library", "LaunchAgents", label+".plist"),
		binary: filepath.Join(filepath.Dir(executable), "chiso-server"),
		root:   filepath.Join(desktopRoot(), "local"),
	}, nil
}

func loopbackAddress(addr string) bool {
	host, port, err := net.SplitHostPort(addr)
	n, e := strconv.Atoi(port)
	return err == nil && host == "127.0.0.1" && e == nil && n >= 1024 && n <= 65535
}

func serviceCommand(name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, name, args...).Output()
	return string(out), err
}

// Do not replace, adopt or remove another installation's job.
func (d *desktopServer) installed() (bool, error) {
	if runtime.GOOS != "darwin" {
		return false, nil
	}
	info, err := os.Lstat(d.plist)
	if os.IsNotExist(err) {
		return false, nil
	}
	conflict := errors.New("Check the existing Chiso login item")
	if err != nil || !info.Mode().IsRegular() {
		return false, conflict
	}
	text, err := serviceCommand("/usr/bin/plutil", "-convert", "json", "-o", "-", d.plist)
	var job struct {
		Label                string
		ProgramArguments     []string
		EnvironmentVariables map[string]string
	}
	if err != nil || json.Unmarshal([]byte(text), &job) != nil {
		return false, conflict
	}
	args := job.ProgramArguments
	if job.Label != d.label || len(args) != 4 || (args[0] != d.binary && args[0] != filepath.Join(filepath.Dir(d.binary), "muxterm-server")) || args[1] != "app-serve" || args[2] != "--addr" || !loopbackAddress(args[3]) || job.EnvironmentVariables["XDG_DATA_HOME"] != filepath.Join(d.root, "data") {
		return false, conflict
	}
	d.binary = args[0]
	d.address = args[3]
	return true, nil
}

func (d desktopServer) port() int {
	_, port, _ := net.SplitHostPort(d.address)
	n, _ := strconv.Atoi(port)
	return n
}

func (d desktopServer) install(previous string) error {
	if runtime.GOOS != "darwin" || !loopbackAddress(d.address) {
		return errors.New("Open local Chiso first")
	}
	if strings.HasPrefix(d.binary, "/Volumes/") || strings.Contains(d.binary, "/AppTranslocation/") {
		return errors.New("Move Chiso to Applications first")
	}
	var buf bytes.Buffer
	element := func(tag, value string) {
		fmt.Fprintf(&buf, "<%s>", tag)
		_ = xml.EscapeText(&buf, []byte(value))
		fmt.Fprintf(&buf, "</%s>\n", tag)
	}
	pair := func(key, value string) { element("key", key); element("string", value) }
	buf.WriteString(xml.Header + `<plist version="1.0"><dict>`)
	pair("Label", d.label)
	buf.WriteString("<key>ProgramArguments</key><array>")
	for _, arg := range []string{d.binary, "app-serve", "--addr", d.address} {
		element("string", arg)
	}
	buf.WriteString("</array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>EnvironmentVariables</key><dict>")
	// Persist paths only. Never copy the interactive process environment to disk.
	for _, entry := range localServerEnv(d.root, filepath.Dir(d.binary)) {
		k, v, _ := strings.Cut(entry, "=")
		switch k {
		case "CRUSH_GLOBAL_CONFIG", "CRUSH_GLOBAL_DATA", "HOME", "PATH", "GH_CONFIG_DIR", "NPM_CONFIG_PREFIX", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR", "XDG_CACHE_HOME":
			pair(k, v)
		}
	}
	buf.WriteString("</dict>")
	pair("StandardOutPath", filepath.Join(d.root, "server.log"))
	pair("StandardErrorPath", filepath.Join(d.root, "server.log"))
	buf.WriteString("</dict></plist>")
	dir := filepath.Dir(d.plist)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".chiso-login-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(buf.Bytes())
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if _, err := serviceCommand("/usr/bin/plutil", "-lint", f.Name()); err != nil {
		return errors.New("Invalid login item")
	}
	if previous == "" {
		return os.Link(f.Name(), d.plist)
	}
	current := d
	if ok, err := current.installed(); err != nil || !ok || current.address != previous {
		return errors.New("Login item changed. Reopen Settings")
	}
	return os.Rename(f.Name(), d.plist)
}

func (d desktopServer) domain() string  { return "gui/" + strconv.Itoa(os.Getuid()) }
func (d desktopServer) service() string { return d.domain() + "/" + d.label }

func sameServicePath(got, want string) bool {
	if got == want {
		return true
	}
	// launchd may canonicalize /tmp and /var before reporting paths.
	a, ea := filepath.EvalSymlinks(filepath.Dir(got))
	b, eb := filepath.EvalSymlinks(filepath.Dir(want))
	return ea == nil && eb == nil && a == b && filepath.Base(got) == filepath.Base(want)
}

func (d desktopServer) job() (string, error) {
	text, err := serviceCommand("/bin/launchctl", "print", d.service())
	if err != nil {
		return "", nil
	}
	fields := map[string]string{}
	for _, line := range strings.Split(text, "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(line), " = ")
		if ok && fields[k] == "" {
			fields[k] = v
		}
	}
	if !sameServicePath(fields["path"], d.plist) || !sameServicePath(fields["program"], d.binary) {
		return "", errors.New("Another Chiso installation owns the login item")
	}
	return fields["pid"], nil
}

// launchd can still own the previous port after an app crash between
// saving the new plist and Quit. Reconnect only to its verified listener.
func (d *desktopServer) listener(pid string) bool {
	n, err := strconv.Atoi(pid)
	if err != nil || n <= 1 {
		return false
	}
	out, err := serviceCommand("/usr/sbin/lsof", "-nP", "-a", "-p", pid, "-i4TCP", "-sTCP:LISTEN", "-Fn")
	if err != nil {
		return false
	}
	var address string
	for _, line := range strings.Split(out, "\n") {
		if !strings.HasPrefix(line, "n") {
			continue
		}
		candidate := strings.TrimPrefix(line, "n")
		if !loopbackAddress(candidate) {
			continue
		}
		if candidate == d.address {
			return true
		}
		if address != "" && address != candidate {
			return false
		}
		address = candidate
	}
	if address == "" {
		return false
	}
	d.address = address
	return true
}

func (d *desktopServer) start() error {
	pid, err := d.job()
	if err != nil {
		return err
	}
	if pid == "" {
		if _, err := serviceCommand("/bin/launchctl", "bootstrap", d.domain(), d.plist); err != nil {
			if _, err := serviceCommand("/bin/launchctl", "kickstart", d.service()); err != nil {
				return errors.New("Allow Chiso in System Settings → Login Items")
			}
		}
	}
	// A port number alone is not proof that the listener is our server.
	client := http.Client{Timeout: 500 * time.Millisecond, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		pid, err = d.job()
		if err != nil {
			return err
		}
		candidate := *d
		if candidate.listener(pid) {
			if r, e := client.Get("http://" + candidate.address + "/api/health"); e == nil {
				r.Body.Close()
				if r.StatusCode == 200 {
					d.address = candidate.address
					return nil
				}
			}
		}
		time.Sleep(180 * time.Millisecond)
	}
	return errors.New("Background server unavailable. Check Login Items or remove the service")
}

func (d desktopServer) stop() error {
	if _, err := d.job(); err != nil {
		return err
	}
	if _, err := serviceCommand("/bin/launchctl", "bootout", d.service()); err != nil {
		return err
	}
	// bootout may return before the old label disappears.
	for range 50 {
		if _, err := serviceCommand("/bin/launchctl", "print", d.service()); err != nil {
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return errors.New("Still stopping the background server")
}
