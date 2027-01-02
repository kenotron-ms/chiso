package server

import (
	"context"
	"encoding/json"
	"errors"
	"log"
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

const browserViewRoute = "GET /api/sdk-chats/{id}/browser/{host}/tabs/{tab}/view"

// All subscribers reference one latest JPEG. Each viewer has at most one
// unpainted frame on the wire and skips superseded frames on its next request.
type tabCast struct {
	control tabControl
	target  *chromedp.Target
	stop    context.CancelFunc
	done    chan struct{}
	viewers int // guarded by chatBrowser.mu

	mu       sync.Mutex
	geometry *page.ScreencastFrameMetadata
	latest   []byte
	seq      uint64
	changed  chan struct{}
}

func (cast *tabCast) publish(data []byte, geometry *page.ScreencastFrameMetadata) {
	cast.mu.Lock()
	defer cast.mu.Unlock()
	cast.geometry = geometry
	cast.latest = data
	cast.seq++
	close(cast.changed)
	cast.changed = make(chan struct{})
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
func paintHiddenTab(ctx context.Context, t *chromedp.Target, visibility <-chan jsonv2.Value) error {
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
			read, cancel := context.WithTimeout(ctx, 2*time.Second)
			err := t.Call(read, page.CommandCaptureScreenshot, page.CaptureScreenshotParams{
				Format: page.CaptureScreenshotFormatJpeg, Quality: new(int64(10)), OptimizeForSpeed: new(true),
			}, nil)
			cancel()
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
		if err := paintHiddenTab(ctx, t, visibility); err != nil && ctx.Err() == nil {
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
			cast.publish(frame.Data, frame.Metadata)
			if _, err := cdp.Call(ctx, t, page.ScreencastFrameAck, page.ScreencastFrameAckParams{SessionID: frame.SessionID}); err != nil {
				break
			}
		}
		stop()
		<-paintDone
		shutdown, cancel := context.WithTimeout(targetCtx, 2*time.Second)
		_, err := cdp.Call(shutdown, t, page.StopScreencast, cdp.Empty{})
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
	if b.root == nil {
		return nil, errTabUnavailable
	}
	ctx, cancel := context.WithTimeout(b.root, 4*time.Second)
	defer cancel()
	pages, err := b.pages(ctx)
	if err != nil {
		return nil, err
	}
	for _, tab := range pages {
		if tab.TargetID != id {
			continue
		}
		return startTabCast(b.root, id)
	}
	return nil, errTabUnavailable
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
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{browserControlProtocol}})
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
	if host == chromiumHostID && conn.Subprotocol() == browserControlProtocol {
		viewer = cast.control.newViewer()
	}
	// Includes JSON escaping for one bounded chunk of pasted text.
	conn.SetReadLimit(64 << 10)
	ready := make(chan struct{}, 1)
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		defer cancel()
		defer cast.release(viewer)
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
			frame, next := cast.latest, cast.seq
			frameChanged = cast.changed
			cast.mu.Unlock()
			if next != seq {
				write, stop := context.WithTimeout(ctx, 5*time.Second)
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
