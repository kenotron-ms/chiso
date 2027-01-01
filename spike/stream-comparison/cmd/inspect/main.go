// Read-only observations of the fixture in this disposable container.
package main

import (
	"encoding/json"
	"fmt"
	"github.com/gorilla/websocket"
	"log"
	"net/http"
	"strings"
	"time"
)

func main() {
	h := http.Client{Timeout: 3 * time.Second}
	r, e := h.Get("http://127.0.0.1:9222/json/list")
	if e != nil {
		log.Fatal(e)
	}
	defer r.Body.Close()
	var targets []struct{ URL, WebSocketDebuggerURL string }
	if e = json.NewDecoder(r.Body).Decode(&targets); e != nil {
		log.Fatal(e)
	}
	var address string
	for _, t := range targets {
		if strings.HasPrefix(t.URL, "file:///prototype/source.html") || strings.HasPrefix(t.URL, "http://127.0.0.1:18881/source.html") {
			if address != "" {
				log.Fatal("ambiguous fixture")
			}
			address = t.WebSocketDebuggerURL
		}
	}
	if address == "" {
		log.Fatal("fixture unavailable")
	}
	c, _, e := websocket.DefaultDialer.Dial(address, nil)
	if e != nil {
		log.Fatal(e)
	}
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(3 * time.Second))
	c.SetReadLimit(1 << 20)
	expression := `JSON.stringify({id:pageIdentity,ticks,rafFrames:window.rafFrames,draft:document.getElementById('draft').value,y:scrollY,selectionStart:document.getElementById('draft').selectionStart,selectionEnd:document.getElementById('draft').selectionEnd,selectedText:getSelection().toString(),rect:document.getElementById('draft').getBoundingClientRect().toJSON(),focused:document.activeElement.id,dpr:devicePixelRatio,width:innerWidth,height:innerHeight})`
	if e = c.WriteJSON(map[string]any{"id": 1, "method": "Runtime.evaluate", "params": map[string]any{"expression": expression, "returnByValue": true}}); e != nil {
		log.Fatal(e)
	}
	for {
		var m struct {
			ID     int
			Result struct{ Result struct{ Value string } }
		}
		if e = c.ReadJSON(&m); e != nil {
			log.Fatal(e)
		}
		if m.ID == 1 {
			if m.Result.Result.Value == "" {
				log.Fatal("fixture loading")
			}
			fmt.Println(m.Result.Result.Value)
			return
		}
	}
}
