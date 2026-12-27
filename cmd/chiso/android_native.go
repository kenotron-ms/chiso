package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"
	"time"

	"github.com/kenotron-ms/chiso/internal/config"
	"github.com/kenotron-ms/chiso/internal/identity"
	"github.com/kenotron-ms/chiso/internal/server"
	"github.com/kenotron-ms/chiso/internal/sessiond"
	"github.com/kenotron-ms/chiso/internal/termuxbridge"
	"github.com/kenotron-ms/chiso/internal/transport"
	webstatic "github.com/kenotron-ms/chiso/web"
)

// configureNativeHTTPTransport lets this app's MCP children reach its private
// HTTP listener without exposing an unauthenticated TCP backend to other apps.
func configureNativeHTTPTransport() {
	socket := os.Getenv("CHISO_NATIVE_HTTP_SOCKET")
	if runtime.GOOS != "android" || socket == "" {
		return
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	original := transport.DialContext
	transport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		if addr == "localhost:8315" {
			return (&net.Dialer{}).DialContext(ctx, "unix", socket)
		}
		return original(ctx, network, addr)
	}
	http.DefaultTransport = transport
}

// runAndroidNative serves only a filesystem socket inside the APK's private
// files directory. The existing Keystore mutual-TLS gateway owns TCP access.
func runAndroidNative(socket string) error {
	if runtime.GOOS != "android" {
		return fmt.Errorf("android-serve requires Android")
	}
	if !filepath.IsAbs(socket) {
		return fmt.Errorf("private socket path required")
	}
	binary, err := os.Executable()
	if err != nil {
		return err
	}
	manager, err := termuxbridge.NewManager(filepath.Join(filepath.Dir(filepath.Dir(socket)), "termux"), binary)
	if err != nil {
		return err
	}
	defer manager.Close()
	remote := server.NewTermuxTransport(manager)
	srv, err := newAndroidServer(socket, remote, manager)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	manager.ServeBrowser(ctx, os.Getenv("CHISO_BROWSER_CONTROL_SOCKET"))
	return srv.ListenAndServe(ctx)
}

func newAndroidServer(socket string, remote server.RemoteTransport, manager *termuxbridge.Manager) (*server.Server, error) {
	phoneToken := os.Getenv("CHISO_PHONE_EVENTS_TOKEN")
	// Child tools must not inherit the native OS-event assertion credential.
	_ = os.Unsetenv("CHISO_PHONE_EVENTS_TOKEN")
	if err := identity.Prepare(); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(socket), 0700); err != nil {
		return nil, err
	}
	// The owning Android service fences process lifetime before a new launch.
	if err := os.Remove(socket); err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	listener, err := net.Listen("unix", socket)
	if err != nil {
		return nil, err
	}

	success := false
	defer func() {
		if !success {
			listener.Close()
		}
	}()
	if err = os.Chmod(socket, 0600); err != nil {
		return nil, err
	}
	cfg := config.Defaults()
	if saved, err := config.Load(config.DefaultPath()); err == nil {
		cfg = saved
	}
	cfg.AI.DefaultHarness = "crush"
	cfg.Server.PublicOrigin = "https://localhost:8315"
	cfg.Server.BehindReverseProxy = true
	token, err := sessiond.NewLocalToken()
	if err != nil {
		return nil, err
	}
	if manager != nil {
		remote = nil
	} // Termux is the default workspace, not a second machine.
	if manager != nil {
		remote = nil
	} // Termux is the default workspace, not a second machine.
	srv := server.New(server.Config{Addr: "localhost:8315", Listener: listener, NoAuth: true, BehindReverseProxy: true,
		StaticFS: mustSubFS(webstatic.Dist, "dist"), PublicDocFS: mustSubFS(webstatic.PublicDist, "dist-public"),
		ConfigPath: config.DefaultPath(), InitialConfig: cfg, LocalToken: token, Version: version, ReleaseBuild: releaseBuild == "true", Remotes: remote, Termux: manager, NativePhoneToken: phoneToken})
	if err = sessiond.WriteServerURL("localhost:8315", token); err != nil {
		return nil, err
	}
	success = true
	dial := newSessiondDialer(remote)
	if manager != nil {
		dial = func(ctx context.Context, host transport.HostRef) (server.DaemonConn, error) {
			if host.ID != "" {
				return nil, fmt.Errorf("Use the Termux workspace")
			}
			conn, err := manager.Dial(ctx, "sessiond")
			if err != nil {
				return nil, err
			}
			return sessiond.DialConn(conn), nil
		}
	}
	srv.Hub().SetDialer(dial)
	return srv, nil
}

func runAndroidTermux(raw string) error {
	if runtime.GOOS != "android" {
		return fmt.Errorf("Termux runtime requires Android")
	}
	var b termuxbridge.Bootstrap
	if len(raw) > 16*1024 || json.Unmarshal([]byte(raw), &b) != nil {
		return fmt.Errorf("Invalid Termux bootstrap")
	}
	id, err := hex.DecodeString(b.ID)
	if err != nil || len(id) != 8 {
		return fmt.Errorf("Invalid Termux workspace")
	}
	prefix := os.Getenv("PREFIX")
	home := os.Getenv("HOME")
	if !filepath.IsAbs(prefix) || !filepath.IsAbs(home) {
		return fmt.Errorf("Start this workspace through Termux")
	}
	if _, err = os.Stat(filepath.Join(prefix, "bin/bash")); err != nil {
		return fmt.Errorf("Finish Termux setup")
	}
	root := filepath.Join(home, ".local/share/chiso-companion", b.ID)
	run := filepath.Join(prefix, "tmp/chiso-"+b.ID)
	for key, path := range map[string]string{"XDG_CONFIG_HOME": root + "/config", "XDG_DATA_HOME": root + "/data", "XDG_CACHE_HOME": root + "/cache", "XDG_RUNTIME_DIR": run, "CRUSH_GLOBAL_CONFIG": root + "/crush-config", "CRUSH_GLOBAL_DATA": root + "/crush-data"} {
		if err = os.MkdirAll(path, 0700); err != nil {
			return err
		}
		os.Setenv(key, path)
	}
	os.Setenv("SHELL", filepath.Join(prefix, "bin/bash"))
	os.Setenv("CRUSH_DISABLE_PROVIDER_AUTO_UPDATE", "1")
	browserPath := filepath.Join(run, "browser.sock")
	os.Setenv("CHISO_BROWSER_CONTROL_SOCKET", browserPath)
	socket := filepath.Join(run, "http.sock")
	os.Setenv("CHISO_NATIVE_HTTP_SOCKET", socket)
	configureNativeHTTPTransport()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	return termuxbridge.RunPeer(ctx, termuxbridge.PeerOptions{Directory: filepath.Join(root, "peer"), RuntimeDirectory: run, Bootstrap: b, Start: func(lifetime context.Context) (termuxbridge.Targets, error) {
		browser, err := termuxbridge.NewBrowserBroker(browserPath)
		if err != nil {
			return termuxbridge.Targets{}, err
		}
		started := false
		defer func() {
			if !started {
				browser.Close()
			}
		}()
		srv, err := newAndroidServer(socket, nil, nil)
		if err != nil {
			return termuxbridge.Targets{}, err
		}
		srv.EnableNativePhoneJobs()
		done := make(chan error, 1)
		go func() { done <- srv.ListenAndServe(lifetime) }()
		transport := &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", socket)
		}}
		defer transport.CloseIdleConnections()
		client := &http.Client{Transport: transport, Timeout: 500 * time.Millisecond}
		deadline := time.Now().Add(10 * time.Second)
		for {
			select {
			case <-done:
				return termuxbridge.Targets{}, fmt.Errorf("Termux runtime unavailable")
			default:
			}
			request, _ := http.NewRequestWithContext(lifetime, http.MethodGet, "http://localhost:8315/api/health", nil)
			response, e := client.Do(request)
			healthy := false
			if e == nil {
				healthy = response.StatusCode == http.StatusOK
				response.Body.Close()
			}
			if healthy {
				break
			}
			if lifetime.Err() != nil || time.Now().After(deadline) {
				return termuxbridge.Targets{}, fmt.Errorf("Termux runtime unavailable")
			}
			time.Sleep(50 * time.Millisecond)
		}
		daemon, _ := sessiond.SocketPath()
		log, _ := sessiond.DefaultLogPath()
		dial := func(ctx context.Context) (net.Conn, error) {
			if e := sessiond.EnsureDaemon(daemon, log); e != nil {
				return nil, e
			}
			return (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, "unix", daemon)
		}
		conn, err := dial(lifetime)
		if err != nil {
			return termuxbridge.Targets{}, err
		}
		conn.Close()
		started = true
		return termuxbridge.Targets{Browser: browser, SessiondSocket: daemon, DialSessiond: dial, ChatSocket: socket, Providers: srv.ApplyNativeProviderSnapshot, PhoneJobs: srv.NativePhoneJobControl, Close: func() {
			browser.Close()
			select {
			case <-done:
			case <-time.After(5 * time.Second):
			}
		}}, nil
	}})
}
