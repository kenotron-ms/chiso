package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"

	"github.com/kenotron-ms/chiso/internal/config"
	"github.com/kenotron-ms/chiso/internal/identity"
	"github.com/kenotron-ms/chiso/internal/server"
	"github.com/kenotron-ms/chiso/internal/sessiond"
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
	if err := identity.Prepare(); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(socket), 0700); err != nil {
		return err
	}
	// The owning Android service fences process lifetime before a new launch.
	if err := os.Remove(socket); err != nil && !os.IsNotExist(err) {
		return err
	}
	listener, err := net.Listen("unix", socket)
	if err != nil {
		return err
	}
	defer listener.Close()
	defer os.Remove(socket)
	if err = os.Chmod(socket, 0600); err != nil {
		return err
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
		return err
	}
	srv := server.New(server.Config{Addr: "localhost:8315", Listener: listener, NoAuth: true, BehindReverseProxy: true,
		StaticFS: mustSubFS(webstatic.Dist, "dist"), PublicDocFS: mustSubFS(webstatic.PublicDist, "dist-public"),
		ConfigPath: config.DefaultPath(), InitialConfig: cfg, LocalToken: token, Version: version, ReleaseBuild: releaseBuild == "true"})
	if err = sessiond.WriteServerURL("localhost:8315", token); err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	return srv.ListenAndServe(ctx)
}
