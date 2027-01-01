package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// This is read-only browser observation. It never changes focus, viewport or
// control ownership. The observer lives in a private isolated world.
type cursorReader struct {
	mu      sync.Mutex
	source  *rpc
	context int
}

func (c *cursorReader) read(x, y *float64) (json.RawMessage, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for attempt := 0; attempt < 2; attempt++ {
		if c.source == nil {
			p, e := connectTarget("source")
			if e != nil {
				return nil, e
			}
			c.source = p
			c.context = 0
		}
		if c.context == 0 {
			b, e := c.source.call("Page.getFrameTree", map[string]any{})
			if e != nil {
				c.reset()
				continue
			}
			var tree struct {
				FrameTree struct{ Frame struct{ ID string } }
			}
			if json.Unmarshal(b, &tree) != nil {
				return nil, errors.New("Frame unavailable")
			}
			b, e = c.source.call("Page.createIsolatedWorld", map[string]any{"frameId": tree.FrameTree.Frame.ID, "worldName": "chiso-cursor-observer"})
			if e != nil {
				c.reset()
				continue
			}
			var world struct{ ExecutionContextID int }
			json.Unmarshal(b, &world)
			c.context = world.ExecutionContextID
		}
		position := "null"
		if x != nil && y != nil {
			b, _ := json.Marshal(map[string]float64{"x": *x, "y": *y})
			position = string(b)
		}
		expression := `(()=>{
   if(!globalThis.observer){globalThis.observer={x:0,y:0,seen:false,buttons:0};for(const name of ['mousemove','mousedown','mouseup'])addEventListener(name,e=>{observer.x=e.clientX;observer.y=e.clientY;observer.buttons=e.buttons;observer.seen=true;},{capture:true,passive:true});}
   const point=` + position + `,p=point||observer,x=p.x,y=p.y;
   let el=document.elementFromPoint(x,y);for(let n=0;n<8&&el?.shadowRoot;n++){const next=el.shadowRoot.elementFromPoint(x,y);if(!next||next===el)break;el=next;}
   let shape='default';
   if(el){const style=getComputedStyle(el),rect=el.getBoundingClientRect();shape=style.cursor;
    if(shape.includes('url('))shape=shape.slice(shape.lastIndexOf(',')+1).trim();
    if(shape==='auto'){
     const editable=el.closest('textarea,input:not([type=button]):not([type=submit]):not([type=reset]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]):not([type=image])');
     shape=editable&&!editable.disabled||el.isContentEditable?'text':el.closest('a[href]')?'pointer':'default';
     if(shape==='default'&&!el.closest('button,select,input,textarea,[role=button]')){const range=document.caretRangeFromPoint?.(x,y);if(range?.startContainer.nodeType===Node.TEXT_NODE){const t=range.startContainer,o=range.startOffset;for(const offset of [o-1,o]){if(offset<0||offset>=t.length)continue;const r=document.createRange();r.setStart(t,offset);r.setEnd(t,offset+1);const b=r.getBoundingClientRect();if(x>=b.left&&x<=b.right&&y>=b.top&&y<=b.bottom){shape='text';break;}}}}
    }
    if(style.resize!=='none'&&x>=rect.right-16&&y>=rect.bottom-16)shape=style.resize==='vertical'?'ns-resize':style.resize==='horizontal'?'ew-resize':'nwse-resize';
   }
   const allowed=['default','context-menu','help','pointer','progress','wait','cell','crosshair','text','vertical-text','alias','copy','move','no-drop','not-allowed','grab','grabbing','all-scroll','col-resize','row-resize','n-resize','e-resize','s-resize','w-resize','ne-resize','nw-resize','se-resize','sw-resize','ew-resize','ns-resize','nesw-resize','nwse-resize','zoom-in','zoom-out','none'];
   if(!allowed.includes(shape))shape='default';
   return {x,y,shape,target:el?.tagName,visible:!!point||observer.seen,width:innerWidth,height:innerHeight};
  })()`
		b, e := c.source.call("Runtime.evaluate", map[string]any{"expression": expression, "contextId": c.context, "returnByValue": true})
		if e != nil {
			c.reset()
			continue
		}
		var result struct {
			Result           struct{ Value json.RawMessage }
			ExceptionDetails json.RawMessage
		}
		if json.Unmarshal(b, &result) != nil {
			return nil, errors.New("Cursor unavailable")
		}
		if len(result.ExceptionDetails) > 0 {
			c.context = 0
			continue
		}
		return result.Result.Value, nil
	}
	return nil, errors.New("Cursor unavailable")
}
func (c *cursorReader) reset() {
	if c.source != nil {
		c.source.conn.Close()
	}
	c.source = nil
	c.context = 0
}
func (c *cursorReader) serve(w http.ResponseWriter, r *http.Request) {
	var x, y *float64
	if r.URL.Query().Has("x") && r.URL.Query().Has("y") {
		a, e := strconv.ParseFloat(r.URL.Query().Get("x"), 64)
		b, f := strconv.ParseFloat(r.URL.Query().Get("y"), 64)
		if e != nil || f != nil || !(a >= -10000 && a <= 100000 && b >= -10000 && b <= 100000) {
			http.Error(w, "Invalid pointer", 400)
			return
		}
		x, y = &a, &b
	}
	b, e := c.read(x, y)
	if e != nil {
		http.Error(w, "Cursor unavailable", 503)
		return
	}
	jsonReply(w, json.RawMessage(b))
}

// Optional preview proxy lets a new viewer/cursor layer attach to the already
// running prototype without replacing its browser, transcript or native state.
func serveCursorProxy(address string) error {
	upstream, e := url.Parse(address)
	if e != nil || upstream.Scheme != "http" || upstream.Hostname() != "127.0.0.1" {
		return errors.New("A loopback preview upstream is required")
	}
	proxy := httputil.NewSingleHostReverseProxy(upstream)
	reader := &cursorReader{}
	client := http.Client{Timeout: 2 * time.Second}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /cursor", func(w http.ResponseWriter, r *http.Request) {
		q, _ := http.NewRequestWithContext(r.Context(), "GET", strings.TrimRight(address, "/")+"/state", nil)
		q.Header.Set("Cookie", r.Header.Get("Cookie"))
		q.Header.Set("Authorization", r.Header.Get("Authorization"))
		resp, e := client.Do(q)
		if e != nil {
			http.Error(w, "Preview unavailable", 503)
			return
		}
		resp.Body.Close()
		if resp.StatusCode != 200 {
			http.Error(w, "Sign in", 401)
			return
		}
		reader.serve(w, r)
	})
	assets := map[string]string{"/": "index.html", "/client.js": "client.js", "/input.js": "input.js", "/cursor.js": "cursor.js", "/guacamole-keyboard.js": "guacamole-keyboard.js", "/style.css": "style.css", "/THIRD_PARTY_NOTICES.txt": "THIRD_PARTY_NOTICES.txt"}
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if file, ok := assets[r.URL.Path]; ok && (r.Method == "GET" || r.Method == "HEAD") {
			w.Header().Set("Referrer-Policy", "no-referrer")
			http.ServeFile(w, r, "/prototype/public/"+file)
			return
		}
		proxy.ServeHTTP(w, r)
	})
	bind := os.Getenv("PROTOTYPE_PROXY_ADDR")
	if bind == "" {
		bind = ":18881"
	}
	server := http.Server{Addr: bind, Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	return server.ListenAndServe()
}
