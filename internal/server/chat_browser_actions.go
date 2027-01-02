package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
	"github.com/kenotron-ms/chiso/internal/browserautomation"
)

// The tab outlives its capture sessions. A takeover and a page action must
// agree on admission even when the first viewer arrives during an action.
type pageActions struct {
	mu       sync.Mutex
	snapshot browserautomation.Snapshot
	loader   cdp.LoaderID
}

// Caller holds b.mu. Accept only document targets in this chat's process.
func (b *chatBrowser) actionsForTab(id target.ID) (*pageActions, error) {
	if b.root == nil || b.life.Err() != nil {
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
		if b.actions == nil {
			b.actions = make(map[target.ID]*pageActions)
		}
		if b.actions[id] == nil {
			b.actions[id] = new(pageActions)
		}
		return b.actions[id], nil
	}
	return nil, errTabUnavailable
}

func (b *chatBrowser) pageAction(request context.Context, cmd browserCommand) (any, int) {
	id := target.ID(cmd.ID)
	b.mu.Lock()
	actions, err := b.actionsForTab(id)
	root := b.root
	b.mu.Unlock()
	if errors.Is(err, errTabUnavailable) {
		return "Tab unavailable", 404
	}
	if err != nil {
		return "Browser unavailable", 503
	}

	actions.mu.Lock()
	defer actions.mu.Unlock()
	if request.Err() != nil || root.Err() != nil {
		return "Browser unavailable", 503
	}
	b.mu.Lock()
	cast := b.casts[browserViewKey{chromiumHostID, id}]
	b.mu.Unlock()
	if cast != nil && cmd.Action != "inspect" {
		state, _ := cast.control.snapshot(0)
		if state.Controller != 0 {
			return "Release viewer control first", 409
		}
	}

	// Separate attachment keeps a last-viewer disconnect independent of MCP.
	attached, detach := chromedp.NewContext(root, chromedp.WithTargetID(id), chromedp.WithDetachOnCancel())
	defer detach()
	ctx, cancel := context.WithTimeout(attached, 15*time.Second)
	defer cancel()
	if err := chromedp.Do(ctx); err != nil {
		return "Tab unavailable", 404
	}
	t := chromedp.FromContext(attached).Target
	if cmd.Action == "evaluate" {
		outcome := browserautomation.Evaluate(cmd.Script, func(body string) (string, error) {
			expr := "(async()=>{\n" + body + "\n})()"
			// Retry as a function body only after a parse failure, before execution.
			compiled, err := cdp.Call(ctx, t, runtime.CompileScript, runtime.CompileScriptParams{Expression: expr})
			if err != nil {
				return "", err
			}
			if ex := compiled.ExceptionDetails; ex != nil {
				return "", fmt.Errorf("js_exception:%s", exceptionMessage(ex))
			}
			return evaluatePageString(ctx, t, expr, 0)
		})
		return outcome, 200
	}
	return actions.elementAction(ctx, t, cmd, cast != nil)
}

func (a *pageActions) elementAction(ctx context.Context, t *chromedp.Target, cmd browserCommand, showCue bool) (any, int) {
	tree, err := cdp.Call(ctx, t, page.GetFrameTree, cdp.Empty{})
	if err != nil {
		return "Document unavailable", 502
	}
	frame := tree.FrameTree.Frame
	world, err := cdp.Call(ctx, t, page.CreateIsolatedWorld, page.CreateIsolatedWorldParams{FrameID: frame.ID, WorldName: "Chiso Browser Automation"})
	if err != nil {
		return "Document unavailable", 502
	}
	if cmd.Ref != "" {
		// Read the document identity after obtaining the execution context.
		// Navigation after this point destroys that context.
		current, err := cdp.Call(ctx, t, page.GetFrameTree, cdp.Empty{})
		if err != nil {
			return "Document unavailable", 502
		}
		frame = current.FrameTree.Frame
		if a.loader != frame.LoaderID || a.snapshot.URL != frame.URL+frame.URLFragment {
			return "Page changed; inspect again", 400
		}
		cmd.Selector = a.snapshot.Selectors[cmd.Ref]
		if cmd.Selector == "" {
			return "Element ref expired; inspect again", 400
		}
	}
	expr, err := browserautomation.Expression(cmd, showCue)
	if err != nil {
		return "Invalid browser command", 400
	}
	raw, err := evaluatePageString(ctx, t, expr, world.ExecutionContextID)
	if err != nil {
		return "Browser action unconfirmed", 502
	}
	result, snapshot, err := browserautomation.Parse(cmd.Action, raw)
	if err != nil {
		return err.Error(), 400
	}
	if cmd.Action == "inspect" {
		a.snapshot = snapshot
		a.loader = frame.LoaderID
	}
	return result, 200
}

func exceptionMessage(ex *runtime.ExceptionDetails) string {
	if ex.Exception != nil && ex.Exception.Description != "" {
		return ex.Exception.Description
	}
	return ex.Text
}

func evaluatePageString(ctx context.Context, t *chromedp.Target, expr string, world runtime.ExecutionContextID) (string, error) {
	response, err := cdp.Call(ctx, t, runtime.Evaluate, runtime.EvaluateParams{Expression: expr, ContextID: world, AwaitPromise: new(true), ReturnByValue: new(true), Timeout: 14000})
	if errors.Is(err, context.DeadlineExceeded) {
		return "", browserautomation.ErrTimeout
	}
	if err != nil {
		return "", err
	}
	if ex := response.ExceptionDetails; ex != nil {
		return "", fmt.Errorf("webview_error:%s", exceptionMessage(ex))
	}
	var value string
	if response.Result == nil {
		return "", errors.New("missing browser result")
	}
	err = json.Unmarshal(response.Result.Value, &value)
	return value, err
}
