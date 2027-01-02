package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/kenotron-ms/chiso/internal/identity"
	"github.com/kenotron-ms/chiso/internal/sessiond"
)

// chat-connect is an SSH stdio bridge to this user's already running chat
// backend. It never starts, replaces, or reconfigures that backend.
func runChatConnect() error {
	base, err := sessiond.ServerURL()
	if err != nil {
		return err
	}
	token, err := sessiond.ServerToken()
	if err != nil {
		return err
	}
	target, err := url.Parse(base)
	if err != nil || target.Scheme != "http" || target.Hostname() != "localhost" {
		return fmt.Errorf("chat backend handoff must name a local HTTP server")
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.Transport = &http.Transport{Proxy: nil}
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		discovery := r.Method == http.MethodGet && (r.URL.Path == "/api/sdk-chat-catalog" || strings.HasPrefix(r.URL.Path, "/api/sdk-chats/") && strings.HasSuffix(r.URL.Path, "/settings"))
		if discovery {
			receipt := rand.Text()
			kind := "unavailable"
			var native net.Error
			if errors.As(err, &native) && native.Timeout() {
				kind = "timeout"
			}
			started, _ := r.Context().Value(chatBridgeReadStartKey{}).(time.Time)
			operation := "settings"
			if r.URL.Path == "/api/sdk-chat-catalog" {
				operation = "catalog"
			}
			log.Printf("sdk_read_bridge_failure receipt=%s machine=local operation=%s elapsed_ms=%d kind=%s native_type=%T", receipt, operation, time.Since(started).Milliseconds(), kind, err)
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("X-Chiso-Error-Origin", "proxy")
			w.Header().Set("X-Chiso-Error-Code", kind)
			w.Header().Set("X-Chiso-Read-ID", receipt)
			http.Error(w, "Could not reach this machine's chat runtime. Check its connection and retry. Reference: "+receipt+" (proxy).", http.StatusBadGateway)
			return
		}
		http.Error(w, err.Error(), http.StatusBadGateway)
	}
	originalDirector := proxy.Director
	proxy.Director = func(r *http.Request) {
		originalDirector(r)
		r.Header.Del("Cookie")
		r.Header.Del("Authorization")
		r.Header.Set("X-Chiso-Remote-Chat", "1")
		r.Header.Set("Sec-Fetch-Site", "same-origin")
		defer identity.ExpandHeaders(r.Header)
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
	}
	// Hijack interrupts net/http's background read with SetReadDeadline.
	// An inherited SSH stdin need not be pollable. Feed a deadline-capable
	// reader without buffering or consuming any of the upgraded stream twice.
	reader, input := net.Pipe()
	go func() {
		defer input.Close()
		_, _ = io.Copy(input, os.Stdin)
	}()
	bridge := &stdioChatConn{reader: reader, writer: os.Stdout, done: make(chan struct{})}
	listener := &singleChatListener{conn: bridge}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := identity.NormalizeHeaders(r.Header); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		// Notification history is an app-level feed outside /api/sdk-.
		// Forward reads while keeping notification publication local-only.
		notificationRead := r.Method == http.MethodGet && r.URL.Path == "/api/notifications"
		resolveReadiness := r.Method == http.MethodGet && r.URL.Path == "/api/resolve/readiness"
		if !strings.HasPrefix(r.URL.Path, "/api/sdk-") && r.URL.Path != "/api/chat-ui/navigate" && !notificationRead && !resolveReadiness {
			http.NotFound(w, r)
			return
		}
		proxy.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), chatBridgeReadStartKey{}, time.Now())))
	})}
	err = server.Serve(listener)
	if errors.Is(err, net.ErrClosed) {
		return nil
	}
	return err
}

type chatBridgeReadStartKey struct{}

type stdioChatConn struct {
	reader net.Conn
	writer *os.File
	done   chan struct{}
	once   sync.Once
}

func (c *stdioChatConn) Read(p []byte) (int, error)  { return c.reader.Read(p) }
func (c *stdioChatConn) Write(p []byte) (int, error) { return c.writer.Write(p) }
func (c *stdioChatConn) Close() error {
	c.once.Do(func() { close(c.done); _ = c.reader.Close(); _ = c.writer.Close() })
	return nil
}
func (c *stdioChatConn) LocalAddr() net.Addr  { return chatAddr("stdio") }
func (c *stdioChatConn) RemoteAddr() net.Addr { return chatAddr("ssh") }
func (c *stdioChatConn) SetDeadline(t time.Time) error {
	return errors.Join(c.SetReadDeadline(t), c.SetWriteDeadline(t))
}
func (c *stdioChatConn) SetReadDeadline(t time.Time) error  { return c.reader.SetReadDeadline(t) }
func (c *stdioChatConn) SetWriteDeadline(t time.Time) error { return c.writer.SetWriteDeadline(t) }

type chatAddr string

func (a chatAddr) Network() string { return "stdio" }
func (a chatAddr) String() string  { return string(a) }

type singleChatListener struct {
	conn *stdioChatConn
	once sync.Once
}

func (l *singleChatListener) Accept() (net.Conn, error) {
	var conn net.Conn
	l.once.Do(func() { conn = l.conn })
	if conn != nil {
		return conn, nil
	}
	<-l.conn.done
	return nil, net.ErrClosed
}
func (l *singleChatListener) Close() error   { return l.conn.Close() }
func (l *singleChatListener) Addr() net.Addr { return chatAddr("stdio") }

var _ io.ReadWriteCloser = (*stdioChatConn)(nil)
