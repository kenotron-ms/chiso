package server

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"math"
	"net/http"
	"sync"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/cdp/jsonv2"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

const browserControlProtocol = "chiso-browser-control.v1"
const browserGeometryProtocol = "chiso-browser-control.v2"

// Sent before the first JPEG of each new viewport size on v2 connections.
type frameViewport struct {
	Width  float64 `json:"cssWidth"`
	Height float64 `json:"cssHeight"`
}

type frameGeometry struct {
	frameViewport
	surface *page.ScreencastFrameMetadata
}

const browserViewRoute = "GET /api/sdk-chats/{id}/browser/{host}/tabs/{tab}/view"

// All subscribers reference one latest JPEG. Each viewer has at most one
// unpainted frame on the wire and skips superseded frames on its next request.
type tabCast struct {
	mac     *macViewer
	actions *pageActions // Chromium only
	control tabControl
	target  *chromedp.Target
	stop    context.CancelFunc
	done    chan struct{}
	viewers int // guarded by chatBrowser.mu

	metricsMu sync.Mutex // orders surface reads against device emulation changes
	mu        sync.Mutex
	geometry  *frameGeometry
	latest    []byte
	seq       uint64
	changed   chan struct{}
}

func (cast *tabCast) publish(data []byte, geometry *frameGeometry) {
	cast.mu.Lock()
	defer cast.mu.Unlock()
	cast.geometry = geometry
	cast.latest = data
	cast.seq++
	close(cast.changed)
	cast.changed = make(chan struct{})
}

// Under device emulation Chromium reports screencast surface dimensions in
// backing pixels. Publish only frames that belong to the applied CSS viewport.
func (cast *tabCast) publishChromiumFrame(data []byte, metadata *page.ScreencastFrameMetadata) {
	if metadata == nil {
		return
	}
	c := &cast.control
	c.mu.Lock()
	defer c.mu.Unlock()
	viewport := frameViewport{metadata.DeviceWidth, metadata.DeviceHeight}
	if c.width > 0 {
		w, h := float64(c.width), float64(c.height)
		// Fractional display scales round to whole backing pixels.
		if math.Abs(metadata.DeviceWidth-w*c.density) >= 1 || math.Abs(metadata.DeviceHeight-h*c.density) >= 1 {
			return
		}
		viewport = frameViewport{w, h}
	}
	cast.publish(data, &frameGeometry{frameViewport: viewport, surface: metadata})
}

func startScreencast(ctx context.Context, t *chromedp.Target) error {
	_, err := cdp.Call(ctx, t, page.StartScreencast, page.StartScreencastParams{
		Format: page.StartScreencastFormatJpeg, MaxFramesInFlight: 1, SendLastFrame: new(true),
	})
	return err
}

// Chromium suspends screencast frames for an occluded tab. Reading its surface
// briefly wakes the compositor, which emits the normal frame and input geometry.
// Each read can itself report visible then hidden, so rate-limit across events.
func (cast *tabCast) paintHiddenTab(ctx context.Context, visibility <-chan jsonv2.Value) error {
	var wake <-chan time.Time
	var nextRead time.Time
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case raw, ok := <-visibility:
			if !ok {
				return nil
			}
			var state page.EventScreencastVisibilityChanged
			if err := jsonv2.Unmarshal(raw, &state); err != nil {
				return err
			}
			wake = nil
			if !state.Visible {
				wake = time.After(time.Until(nextRead))
			}
		case <-wake:
			// A surface read temporarily changes Chromium's emulation transform.
			// Let the read restore the old metrics before applying a resize.
			cast.metricsMu.Lock()
			read, cancel := context.WithTimeout(ctx, 2*time.Second)
			err := cast.target.Call(read, page.CommandCaptureScreenshot, page.CaptureScreenshotParams{
				Format: page.CaptureScreenshotFormatJpeg, Quality: new(int64(10)), OptimizeForSpeed: new(true),
			}, nil)
			cancel()
			cast.metricsMu.Unlock()
			if err != nil {
				return err
			}
			nextRead = time.Now().Add(250 * time.Millisecond)
			wake = time.After(time.Until(nextRead))
		}
	}
}

func startTabCast(root context.Context, id target.ID) (*tabCast, error) {
	attached, detach := chromedp.NewContext(root, chromedp.WithTargetID(id), chromedp.WithDetachOnCancel())
	// The first Do context owns the target event loop. Keep it alive long
	// enough to receive the stop acknowledgement on last disconnect.
	targetCtx, release := context.WithCancel(attached)
	timeout := time.AfterFunc(8*time.Second, release)
	defer timeout.Stop()
	if err := chromedp.Do(targetCtx); err != nil {
		release()
		detach()
		return nil, err
	}
	t := chromedp.FromContext(attached).Target
	ctx, stop := context.WithCancel(targetCtx)
	err := chromedp.ListenBrowser(ctx, func(ev any) {
		if e, ok := ev.(*target.EventDetachedFromTarget); ok && e.SessionID == t.SessionID {
			stop()
		}
	})
	frames := cdp.Events(ctx, t, page.ScreencastFrame)
	visibility, unsubscribe := t.Subscribe(page.ScreencastVisibilityChanged.Method)
	if err == nil {
		err = startScreencast(ctx, t)
	}
	if err != nil {
		unsubscribe()
		stop()
		release()
		detach()
		return nil, err
	}
	cast := &tabCast{target: t, control: tabControl{changed: make(chan struct{})}, stop: stop, done: make(chan struct{}), changed: make(chan struct{})}
	log.Printf("chat browser capture started: %s", id)
	paintDone := make(chan struct{})
	go func() {
		defer close(paintDone)
		defer unsubscribe()
		if err := cast.paintHiddenTab(ctx, visibility); err != nil && ctx.Err() == nil {
			log.Printf("chat browser surface read: %v", err)
			stop()
		}
	}()
	go func() {
		defer close(cast.done)
		for frame, err := range frames {
			if err != nil {
				break
			}
			cast.publishChromiumFrame(frame.Data, frame.Metadata)
			if _, err := cdp.Call(ctx, t, page.ScreencastFrameAck, page.ScreencastFrameAckParams{SessionID: frame.SessionID}); err != nil {
				break
			}
		}
		stop()
		<-paintDone
		shutdown, cancel := context.WithTimeout(targetCtx, 2*time.Second)
		_, err := cdp.Call(shutdown, t, page.StopScreencast, cdp.Empty{})
		if err == nil {
			if restoreErr := cast.restoreLayout(shutdown); restoreErr != nil {
				log.Printf("chat browser restore layout: %v", restoreErr)
			}
		}
		cancel()
		if err == nil {
			log.Printf("chat browser capture stopped: %s", id)
		}
		release()
		detach()

	}()
	return cast, nil
}

var errTabUnavailable = errors.New("tab unavailable")

type browserViewKey struct {
	host string
	id   target.ID
}

func (b *chatBrowser) subscribe(chat string, key browserViewKey) (*tabCast, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.life.Err() != nil {
		return nil, errTabUnavailable
	}
	if cast := b.casts[key]; cast != nil {
		select {
		case <-cast.done:
		default:
			cast.viewers++
			return cast, nil
		}
	}
	var cast *tabCast
	var err error
	if key.host == macHostID {
		cast, err = startMacCast(b.life, chat, key.id)
	} else {
		cast, err = b.startChromiumCast(key.id)
	}
	if err != nil {
		return nil, err
	}
	if b.casts == nil {
		b.casts = make(map[browserViewKey]*tabCast)
	}
	b.casts[key] = cast
	cast.viewers = 1
	return cast, nil
}

func (b *chatBrowser) startChromiumCast(id target.ID) (*tabCast, error) {
	actions, err := b.actionsForTab(id)
	if err != nil {
		return nil, err
	}
	cast, err := startTabCast(b.root, id)
	if err == nil {
		cast.actions = actions
	}
	return cast, err
}

func (b *chatBrowser) unsubscribe(key browserViewKey, cast *tabCast) {
	b.mu.Lock()
	defer b.mu.Unlock()
	cast.viewers--
	if cast.viewers == 0 {
		cast.stop()
		<-cast.done
		if b.casts[key] == cast {
			delete(b.casts, key)
		}
	}
}

func (s *Server) handleChatBrowserView(w http.ResponseWriter, r *http.Request) {
	b, chat, status := s.browserForRequest(r)
	if status != 0 {
		http.Error(w, "Chat unavailable", status)
		return
	}
	host := r.PathValue("host")
	if host != chromiumHostID && host != macHostID {
		http.NotFound(w, r)
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{browserGeometryProtocol, browserControlProtocol}})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	key := browserViewKey{host: host, id: target.ID(r.PathValue("tab"))}
	cast, err := b.subscribe(chat, key)
	if err != nil {
		if errors.Is(err, errTabUnavailable) {
			_ = conn.Close(websocket.StatusPolicyViolation, "Tab unavailable")
		} else {
			_ = conn.Close(websocket.StatusInternalError, "Capture unavailable")
		}
		return
	}
	defer b.unsubscribe(key, cast)
	ctx, cancel := context.WithCancel(r.Context())
	// Only sockets that negotiate control receive an identity for this capture.
	var viewer uint64
	if (host == chromiumHostID || cast.mac != nil) && conn.Subprotocol() != "" {
		viewer = cast.control.newViewer()
	}
	// Includes JSON escaping for one bounded chunk of pasted text.
	conn.SetReadLimit(64 << 10)
	ready := make(chan struct{}, 1)
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		defer cancel()
		defer func() {
			if cast.mac != nil && viewer != 0 {
				_ = cast.macCommand(context.Background(), viewer, "release", viewerInput{})
				return
			}
			cast.release(viewer)
		}()
		cast.readViewer(ctx, conn, viewer, ready)
	}()
	defer func() { cancel(); <-readerDone }()
	cast.sendView(ctx, conn, viewer, ready)
}

func (cast *tabCast) readViewer(ctx context.Context, conn *websocket.Conn, viewer uint64, ready chan<- struct{}) {
	for {
		kind, msg, err := conn.Read(ctx)
		if err != nil || kind != websocket.MessageText {
			return
		}
		if string(msg) == "next" {
			select {
			case ready <- struct{}{}:
			default:
				return
			}
			continue
		}
		if viewer == 0 {
			return
		}
		if cast.mac != nil {
			action := string(msg)
			var input viewerInput
			if action != "take" && action != "release" {
				if json.Unmarshal(msg, &input) != nil {
					return
				}
				switch input.Type {
				case "resize", "click", "down", "move", "up", "wheel", "cancel", "keyDown", "text", "preedit", "commit", "blur":
				default:
					continue
				}
				action = input.Type
			}
			if err := cast.macCommand(ctx, viewer, action, input); err != nil {
				return
			}
			continue
		}
		switch string(msg) {
		case "take":
			if err := cast.take(viewer); err != nil {
				return
			}
		case "release":
			cast.release(viewer)
		default:
			var msgInput viewerInput
			if json.Unmarshal(msg, &msgInput) != nil {
				return
			}
			if err := cast.handleInput(ctx, viewer, msgInput); err != nil {
				return
			}
		}
	}
}

// Ownership changes are pushed even when a static page has no new frames.
// Only image writes consume frame credit.
func (cast *tabCast) sendView(ctx context.Context, conn *websocket.Conn, viewer uint64, ready <-chan struct{}) {
	var sentControl <-chan struct{}
	var seq uint64
	var pending bool
	var sentViewport frameViewport
	for {
		var controlChanged <-chan struct{}
		if viewer != 0 {
			state, changed := cast.control.snapshot(viewer)
			controlChanged = changed
			if changed != sentControl {
				write, stop := context.WithTimeout(ctx, 5*time.Second)
				err := wsjson.Write(write, conn, state)
				stop()
				if err != nil {
					return
				}
				sentControl = changed
			}
		}
		var frameChanged <-chan struct{}
		if pending {
			cast.mu.Lock()
			frame, next, geometry := cast.latest, cast.seq, cast.geometry
			frameChanged = cast.changed
			cast.mu.Unlock()
			if next != seq {
				write, stop := context.WithTimeout(ctx, 5*time.Second)
				if geometry != nil && conn.Subprotocol() == browserGeometryProtocol {
					viewport := geometry.frameViewport
					if viewport != sentViewport {
						if err := wsjson.Write(write, conn, viewport); err != nil {
							stop()
							return
						}
						sentViewport = viewport
					}
				}
				err := conn.Write(write, websocket.MessageBinary, frame)
				stop()
				if err != nil {
					return
				}
				seq = next
				pending = false
				continue
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-cast.done:
			return
		case <-ready:
			pending = true
		case <-frameChanged:
		case <-controlChanged:
		}
	}
}
