package termuxbridge

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"github.com/kenotron-ms/chiso/internal/localipc"
	"io"
	"net"
	"net/http"
	"os"
	"sync/atomic"
	"time"
)

type BrowserRequest struct {
	ID      string          `json:"id"`
	Command json.RawMessage `json:"command"`
	Expires int64           `json:"expires"`
}
type BrowserResponse struct {
	ID     string          `json:"id"`
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}
type browserJob struct {
	request BrowserRequest
	ctx     context.Context
	result  chan BrowserResponse
}

// BrowserBroker exposes the existing native-browser HTTP protocol only in
// Termux's private directory. An unclaimed or expired action is never replayed.
type BrowserBroker struct {
	listener net.Listener
	server   *http.Server
	queue    chan browserJob
	workers  atomic.Int32
}

func NewBrowserBroker(path string) (*BrowserBroker, error) {
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err = os.Chmod(path, 0600); err != nil {
		listener.Close()
		return nil, err
	}
	b := &BrowserBroker{listener: listener, queue: make(chan browserJob, 8)}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /tabs", b.handle)
	mux.HandleFunc("POST /action", b.handle)
	b.server = &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go b.server.Serve(listener)
	return b, nil
}
func (b *BrowserBroker) Close() { _ = b.server.Close(); _ = b.listener.Close() }
func (b *BrowserBroker) handle(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if b.workers.Load() == 0 {
		http.Error(w, "Phone browser unavailable", 503)
		return
	}
	command := json.RawMessage(`{"action":"tabs"}`)
	if r.Method == http.MethodPost {
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64*1024))
		if err != nil || !json.Valid(body) {
			http.Error(w, "Invalid browser command", 400)
			return
		}
		command = body
	}
	id, err := randomID()
	if err != nil {
		http.Error(w, "Browser unavailable", 503)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	deadline, _ := ctx.Deadline()
	job := browserJob{BrowserRequest{id, command, deadline.UnixMilli()}, ctx, make(chan BrowserResponse, 1)}
	select {
	case b.queue <- job:
	default:
		http.Error(w, "Browser busy", 409)
		return
	}
	select {
	case response := <-job.result:
		status := response.Status
		if status < 200 || status > 599 {
			status = 502
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write(response.Body)
	case <-ctx.Done():
		http.Error(w, "Browser result unconfirmed; inspect before another action", 504)
	}
}
func (b *BrowserBroker) pump(ctx context.Context, c net.Conn, r *bufio.Reader) {
	b.workers.Add(1)
	defer b.workers.Add(-1)
	type incoming struct {
		value message
		err   error
	}
	for {
		response := make(chan incoming, 1)
		go func() { m, e := readMessage(r); response <- incoming{m, e} }()
		var job browserJob
		for job.result == nil {
			select {
			case candidate := <-b.queue:
				if candidate.ctx.Err() == nil {
					job = candidate
				}
			case <-response:
				return
			case <-ctx.Done():
				return
			}
		}
		if job.ctx.Err() != nil {
			return
		}
		if writeMessage(c, message{Kind: "browser-request", BrowserRequest: &job.request}) != nil {
			return
		}
		_ = c.SetReadDeadline(time.UnixMilli(job.request.Expires))
		select {
		case reply := <-response:
			if reply.err != nil || reply.value.BrowserResponse == nil || reply.value.BrowserResponse.ID != job.request.ID {
				return
			}
			select {
			case job.result <- *reply.value.BrowserResponse:
			case <-job.ctx.Done():
			}
		case <-job.ctx.Done():
			return
		case <-ctx.Done():
			return
		}
		_ = c.SetReadDeadline(time.Time{})
	}
}

// ServeBrowser carries one-shot browser jobs back to the Android app. It never
// retries an action after a lost response, including across reconnection.
func (m *Manager) ServeBrowser(ctx context.Context, socket string) {
	if socket == "" {
		return
	}
	for worker := 0; worker < 2; worker++ {
		go func() {
			for ctx.Err() == nil {
				if !m.Status().Enabled || m.Status().State != "connected" {
					select {
					case <-ctx.Done():
						return
					case <-time.After(time.Second):
					}
					continue
				}
				c, _, err := m.open(ctx, m.Peer(), "browser")
				if err != nil {
					select {
					case <-ctx.Done():
						return
					case <-time.After(time.Second):
					}
					continue
				}
				connection, cancel := context.WithCancel(ctx)
				stop := context.AfterFunc(connection, func() { c.Close() })
				m.mu.Lock()
				if !m.saved.Enabled {
					m.mu.Unlock()
					cancel()
					stop()
					c.Close()
					continue
				}
				if m.browserConnections == nil {
					m.browserConnections = map[net.Conn]context.CancelFunc{}
				}
				m.browserConnections[c] = cancel
				m.mu.Unlock()
				m.browserPump(connection, c, socket)
				cancel()
				stop()
				c.Close()
				m.mu.Lock()
				delete(m.browserConnections, c)
				m.mu.Unlock()
			}
		}()
	}
}
func (m *Manager) browserPump(ctx context.Context, c net.Conn, socket string) {
	r := reader(c)
	requests := make(chan *BrowserRequest)
	closed := make(chan struct{})
	go func() {
		defer close(closed)
		for {
			request, err := readMessage(r)
			if err != nil || request.BrowserRequest == nil {
				return
			}
			select {
			case requests <- request.BrowserRequest:
			case <-ctx.Done():
				return
			}
		}
	}()
	for ctx.Err() == nil {
		var job *BrowserRequest
		select {
		case job = <-requests:
		case <-closed:
			return
		case <-ctx.Done():
			return
		}
		response := BrowserResponse{ID: job.ID, Status: 503, Body: json.RawMessage(`{"error":"Phone browser unavailable"}`)}
		deadline := time.UnixMilli(job.Expires)
		if time.Now().Before(deadline) {
			call, cancel := context.WithDeadline(ctx, deadline)
			go func() {
				select {
				case <-closed:
					cancel()
				case <-call.Done():
				}
			}()
			transport := &http.Transport{DisableKeepAlives: true, Proxy: nil, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return localipc.DialContext(ctx, socket)
			}}
			client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
			req, e := http.NewRequestWithContext(call, http.MethodPost, "http://unix/action", bytes.NewReader(job.Command))
			if e == nil {
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("X-Chiso-Browser-Deadline", deadline.Format(time.RFC3339Nano))
				result, e := client.Do(req)
				if e == nil {
					body, e := io.ReadAll(io.LimitReader(result.Body, 900*1024+1))
					result.Body.Close()
					if e == nil && len(body) <= 900*1024 && json.Valid(body) {
						response.Status = result.StatusCode
						response.Body = body
					}
				}
			}
			transport.CloseIdleConnections()
			cancel()
		} else {
			response.Status = 408
			response.Body = json.RawMessage(`{"error":"Browser request expired"}`)
		}
		if err := writeMessage(c, message{Kind: "browser-response", BrowserResponse: &response}); err != nil {
			return
		}
	}
}
