package browserhost

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"sort"
	"strconv"
	"strings"
)

//go:embed automation.js
var AutomationScript string

func (s *chromeSource) automate(ctx context.Context, c Command) (any, error) {
	if c.Ref != "" {
		if c.Selector != "" {
			return nil, errors.New("Choose ref or selector")
		}
		if s.refEpoch != s.epoch.Load() {
			return nil, errors.New("Page changed; inspect again")
		}
		c.Selector = s.refs[c.Ref]
		if c.Selector == "" {
			return nil, errors.New("Element ref expired; inspect again")
		}
	}
	data, _ := json.Marshal(c)
	b, e := s.evaluate(ctx, "("+AutomationScript+")("+string(data)+",false)", true)
	if e != nil {
		return nil, e
	}
	var serialized string
	if json.Unmarshal(b, &serialized) != nil {
		return nil, errors.New("Invalid browser result")
	}
	var result struct {
		Result json.RawMessage `json:"result"`
		Error  string          `json:"error"`
	}
	if json.Unmarshal([]byte(serialized), &result) != nil {
		return nil, errors.New("Invalid browser result")
	}
	if result.Error != "" {
		return nil, errors.New(result.Error)
	}
	if c.Action != "inspect" {
		return result.Result, nil
	}
	var page struct {
		URL   string `json:"url"`
		Title string `json:"title"`
		Text  string `json:"text"`
		Nodes []struct {
			Selector, Role, Name string
			States               map[string]string
			Depth                int
		}
	}
	if json.Unmarshal(result.Result, &page) != nil {
		return nil, errors.New("Invalid browser inspection")
	}
	s.refs = map[string]string{}
	s.refEpoch = s.epoch.Load()
	tree := []string{}
	elements := []string{}
	for _, node := range page.Nodes {
		line := node.Role
		if node.Name != "" {
			line += " " + strconv.Quote(node.Name)
		}
		keys := []string{}
		for key := range node.States {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			line += " " + key + "=" + strconv.Quote(node.States[key])
		}
		if node.Selector != "" {
			ref := "e" + strconv.Itoa(len(s.refs)+1)
			s.refs[ref] = node.Selector
			line = ref + " " + line
			elements = append(elements, line)
		}
		tree = append(tree, strings.Repeat("  ", min(30, node.Depth))+line)
	}
	return map[string]any{"url": page.URL, "title": page.Title, "text": page.Text, "tree": strings.Join(tree, "\n"), "elements": elements, "semantics": "DOM/ARIA"}, nil
}
func (s *chromeSource) evaluateUser(ctx context.Context, script string) (any, error) {
	if len(script) > 16384 || strings.TrimSpace(script) == "" || strings.ContainsRune(script, 0) {
		return nil, errors.New("Invalid browser script")
	}
	// compileScript reports syntax failures in exceptionDetails, not the RPC
	// error field. Compile before execution so a runtime failure is never replayed.
	compiled, e := s.call(ctx, "Runtime.compileScript", map[string]any{"expression": "(" + strings.TrimSuffix(strings.TrimSpace(script), ";") + ")", "sourceURL": "chiso-evaluate", "persistScript": false})
	if e != nil {
		return nil, e
	}
	var check struct{ ExceptionDetails json.RawMessage }
	_ = json.Unmarshal(compiled, &check)
	body := "return await (" + strings.TrimSuffix(strings.TrimSpace(script), ";") + ");"
	if len(check.ExceptionDetails) > 0 && string(check.ExceptionDetails) != "null" {
		body = script
	}
	expression := `(async()=>{try {
 const value=await (async()=>{` + body + `})();
 if(value===undefined)return {ok:true,undefined:true};
 const seen=new WeakSet();let nodes=0;
 function check(v,depth){if(depth>32||++nodes>10000)throw Error('Result too large');if(v===null||['string','boolean'].includes(typeof v))return;if(typeof v==='number'&&Number.isFinite(v))return;if(typeof v!=='object')throw Error('Result is not JSON-compatible');if(seen.has(v))throw Error('Result is cyclic');seen.add(v);if(!Array.isArray(v)&&![Object.prototype,null].includes(Object.getPrototypeOf(v)))throw Error('Result is not JSON-compatible');for(const x of Object.values(v))check(x,depth+1);seen.delete(v);}
 check(value,0);if(new TextEncoder().encode(JSON.stringify(value)).length>65536)throw Error('Result too large');return {ok:true,value};
 }catch(e){return {ok:false,error:{code:'js_exception',name:String(e?.name||'Error').slice(0,128),message:String(e?.message||e).slice(0,2048)}}}})()`
	result, e := s.evaluate(ctx, expression, false)
	if e != nil {
		if strings.HasPrefix(e.Error(), "JavaScript:") && strings.Contains(e.Error(), "SyntaxError") {
			return map[string]any{"ok": false, "error": map[string]string{"code": "syntax_error", "name": "SyntaxError", "message": "Invalid JavaScript syntax"}}, nil
		}
		return nil, e
	}
	return result, nil
}
