//go:build darwin && wails_spike

package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework WebKit -framework ApplicationServices
#include <stdlib.h>
#include "native_wails.h"
*/
import "C"

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"image/jpeg"
	"log"
	"net/http"
	"os"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"github.com/anchorbrowser/govnc"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

type wkResult struct {
	data []byte
	err  error
}

var wkRequests = struct {
	sync.Mutex
	entries map[uint64]chan wkResult
}{entries: map[uint64]chan wkResult{}}
var wkSequence atomic.Uint64
var wkFixtureWorker atomic.Pointer[worker]

//go:embed native-scroll-probe.js
var wkScrollProbe string

//export wkReply
func wkReply(id C.uint64_t, data unsafe.Pointer, size C.int, message *C.char) {
	wkRequests.Lock()
	ch := wkRequests.entries[uint64(id)]
	delete(wkRequests.entries, uint64(id))
	wkRequests.Unlock()
	if ch == nil {
		return
	}
	r := wkResult{}
	if message != nil {
		r.err = errors.New(C.GoString(message))
	} else if size < 0 || size > 64<<20 {
		r.err = errors.New("Native result too large")
	} else {
		r.data = C.GoBytes(data, size)
	}
	ch <- r
}

func requestWK(start func(C.uint64_t)) ([]byte, error) {
	id := wkSequence.Add(1)
	ch := make(chan wkResult, 1)
	wkRequests.Lock()
	wkRequests.entries[id] = ch
	wkRequests.Unlock()
	defer func() {
		wkRequests.Lock()
		delete(wkRequests.entries, id)
		wkRequests.Unlock()
	}()
	application.InvokeSync(func() { start(C.uint64_t(id)) })
	select {
	case r := <-ch:
		return r.data, r.err
	case <-time.After(3 * time.Second):
		return nil, errors.New("Native result unconfirmed")
	}
}

type wkBrowser struct{ app *application.App }

func (b *wkBrowser) command(method string, params any) (json.RawMessage, error) {
	p, e := json.Marshal(params)
	if e != nil {
		return nil, e
	}
	m, value := C.CString(method), C.CString(string(p))
	defer C.free(unsafe.Pointer(m))
	defer C.free(unsafe.Pointer(value))
	return requestWK(func(id C.uint64_t) { C.wkCommand(id, m, value) })
}
func (b *wkBrowser) capture(ctx context.Context, g *worker) {
	ticker := time.NewTicker(time.Second / 60)
	defer ticker.Stop()
	active := false
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			want := g.viewers.Load() > 0
			if want != active {
				flag := C.int(0)
				if want {
					flag = 1
				}
				application.InvokeSync(func() { C.wkStreaming(flag) })
				active = want
				g.viewing.Store(active)
			}
			if !active {
				continue
			}
			data, e := requestWK(func(id C.uint64_t) { C.wkSnapshot(id) })
			if e != nil {
				log.Print(e)
				continue
			}
			cfg, e := jpeg.DecodeConfig(bytes.NewReader(data))
			if e != nil {
				continue
			}
			g.frameW.Store(int64(cfg.Width))
			g.frameH.Store(int64(cfg.Height))
			g.frames.Add(1)
			g.frameBytes.Add(uint64(len(data)))
			g.server.Publish(govnc.Frame{JPEG: data, Width: cfg.Width, Height: cfg.Height})
		}
	}
}
func (b *wkBrowser) close() {
	application.InvokeSync(func() { C.wkClose() })
	b.app.Quit()
}
func (b *wkBrowser) routes(mux *http.ServeMux, g *worker) {
	wkFixtureWorker.Store(g)
	mux.HandleFunc("GET /fixture-scroll", func(w http.ResponseWriter, r *http.Request) {
		if !g.authorized(w, r) {
			return
		}
		result, e := b.command("Runtime.evaluate", map[string]any{"expression": wkScrollProbe, "world": "scroll"})
		if e != nil {
			http.Error(w, "Scroll state unavailable", 503)
			return
		}
		jsonReply(w, result)
	})
	// Fixture-only host controls, absent from normal managed-Chromium builds.
	mux.HandleFunc("/fixture-host", func(w http.ResponseWriter, r *http.Request) {
		if !g.authorized(w, r) {
			return
		}
		if r.Method == http.MethodPost {
			if !sameOrigin(r) || r.Header.Get("X-Prototype-Request") != "1" {
				http.Error(w, "Invalid request", 403)
				return
			}
			var p struct {
				Peer   bool
				Button string
			}
			if json.NewDecoder(http.MaxBytesReader(w, r.Body, 512)).Decode(&p) != nil {
				http.Error(w, "Invalid tab", 400)
				return
			}
			method, params := "Prototype.hostTab", map[string]any{"peer": p.Peer}
			if p.Button != "" {
				method, params = "Prototype.hostButton", map[string]any{"button": p.Button}
			}
			if _, e := b.command(method, params); e != nil {
				http.Error(w, "Host tab unavailable", 503)
				return
			}
		} else if r.Method != http.MethodGet {
			w.WriteHeader(405)
			return
		}
		result, e := b.command("Prototype.state", map[string]any{})
		if e != nil {
			http.Error(w, "Host state unavailable", 503)
			return
		}
		jsonReply(w, result)
	})
}
func prototypeEntry() {
	app := application.New(application.Options{
		Name:        "Chiso native-tab spike",
		Description: "Isolated WKWebView streaming qualification",
		RawMessageHandler: func(_ application.Window, message string, _ *application.OriginInfo) {
			if message == "local" {
				if g := wkFixtureWorker.Load(); g != nil {
					g.room.mu.Lock()
					g.room.releaseInput()
					g.room.owner = ""
					g.room.epoch++
					g.room.broadcast()
					g.room.mu.Unlock()
				}
				return
			}
			if message == "source" || message == "peer" {
				flag := C.int(0)
				if message == "peer" {
					flag = 1
				}
				application.InvokeSync(func() { C.wkSelect(flag) })
			}
		},
	})
	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name: "native-source", Title: "Chiso native-tab spike", Width: 1280, Height: 800,
		HTML: `<style>body{margin:0;background:#1b1e24;color:#ddd;font:14px system-ui}header{height:52px;display:flex;gap:8px;align-items:center;padding:0 14px}button{padding:6px 12px}</style><header><button id="source" onclick="window.webkit.messageHandlers.external.postMessage('source')">Source tab</button><button id="peer" onclick="window.webkit.messageHandlers.external.postMessage('peer')">Peer tab</button><button id="local" onclick="window.webkit.messageHandlers.external.postMessage('local')">Take control</button><span>Native WKWebView · isolated profile</span></header>`,
	})
	newNativeBrowser = func(url string) nativeBrowser {
		u := C.CString(url)
		defer C.free(unsafe.Pointer(u))
		flag := C.int(0)
		if os.Getenv("PROTOTYPE_WK_EXPERIMENTAL") == "1" {
			flag = 1
		}
		application.InvokeSync(func() { C.wkCreate(window.NativeWindow(), u, flag) })
		return &wkBrowser{app: app}
	}
	app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) { go runPrototype() })
	if e := app.Run(); e != nil {
		log.Fatal(e)
	}
}
