package server

import (
	"context"
	"errors"
	"log"
	"net/http"
	"sync"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
	"github.com/coder/websocket"
)

const browserViewRoute = "GET /api/sdk-chats/{id}/browser/{host}/tabs/{tab}/view"

// All subscribers reference one latest JPEG. Each viewer has at most one
// unpainted frame on the wire and skips superseded frames on its next request.
type tabCast struct {
	stop    context.CancelFunc
	done    chan struct{}
	viewers int // guarded by chatBrowser.mu

	mu      sync.Mutex
	latest  []byte
	seq     uint64
	changed chan struct{}
}

func (cast *tabCast) publish(frame []byte) {
	cast.mu.Lock()
	defer cast.mu.Unlock()
	cast.latest = frame
	cast.seq++
	close(cast.changed)
	cast.changed = make(chan struct{})
}

func (cast *tabCast) next(ctx context.Context, after uint64) ([]byte, uint64) {
	for {
		cast.mu.Lock()
		frame, seq, changed := cast.latest, cast.seq, cast.changed
		cast.mu.Unlock()
		if seq != after {
			return frame, seq
		}
		select {
		case <-ctx.Done():
			return nil, after
		case <-cast.done:
			return nil, after
		case <-changed:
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
	if err == nil {
		_, err = cdp.Call(ctx, t, page.StartScreencast, page.StartScreencastParams{Format: page.StartScreencastFormatJpeg, MaxFramesInFlight: 1, SendLastFrame: new(true)})
	}
	if err != nil {
		stop()
		release()
		detach()
		return nil, err
	}
	cast := &tabCast{stop: stop, done: make(chan struct{}), changed: make(chan struct{})}
	log.Printf("chat browser capture started: %s", id)
	go func() {
		defer close(cast.done)
		for frame, err := range frames {
			if err != nil {
				break
			}
			cast.publish(frame.Data)
			if _, err := cdp.Call(ctx, t, page.ScreencastFrameAck, page.ScreencastFrameAckParams{SessionID: frame.SessionID}); err != nil {
				break
			}
		}
		stop()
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

func (b *chatBrowser) subscribe(id target.ID) (*tabCast, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.root == nil || b.life.Err() != nil {
		return nil, errTabUnavailable
	}
	if cast := b.casts[id]; cast != nil {
		select {
		case <-cast.done:
		default:
			cast.viewers++
			return cast, nil
		}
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
		cast, err := startTabCast(b.root, id)
		if err != nil {
			return nil, err
		}
		if b.casts == nil {
			b.casts = make(map[target.ID]*tabCast)
		}
		b.casts[id] = cast
		cast.viewers = 1
		return cast, nil
	}
	return nil, errTabUnavailable
}

func (b *chatBrowser) unsubscribe(id target.ID, cast *tabCast) {
	b.mu.Lock()
	defer b.mu.Unlock()
	cast.viewers--
	if cast.viewers == 0 {
		cast.stop()
		<-cast.done
		if b.casts[id] == cast {
			delete(b.casts, id)
		}
	}
}

func (s *Server) handleChatBrowserView(w http.ResponseWriter, r *http.Request) {
	b, _, status := s.browserForRequest(r)
	if status != 0 {
		http.Error(w, "Chat unavailable", status)
		return
	}
	if r.PathValue("host") != chromiumHostID {
		http.NotFound(w, r)
		return
	}
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	id := target.ID(r.PathValue("tab"))
	cast, err := b.subscribe(id)
	if err != nil {
		if errors.Is(err, errTabUnavailable) {
			_ = conn.Close(websocket.StatusPolicyViolation, "Tab unavailable")
		} else {
			_ = conn.Close(websocket.StatusInternalError, "Capture unavailable")
		}
		return
	}
	defer b.unsubscribe(id, cast)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	conn.SetReadLimit(16)
	ready := make(chan struct{}, 1)
	go func() {
		defer cancel()
		for {
			kind, msg, err := conn.Read(ctx)
			if err != nil || kind != websocket.MessageText || string(msg) != "next" {
				return
			}
			select {
			case ready <- struct{}{}:
			default:
				return
			}
		}
	}()
	var seq uint64
	for {
		select {
		case <-ctx.Done():
			return
		case <-cast.done:
			return
		case <-ready:
		}
		frame, next := cast.next(ctx, seq)
		if frame == nil {
			return
		}
		write, stop := context.WithTimeout(ctx, 5*time.Second)
		err = conn.Write(write, websocket.MessageBinary, frame)
		stop()
		if err != nil {
			return
		}
		seq = next
	}
}
