package browserautomation

import (
	_ "embed"
	"encoding/json"
	"errors"
	"sort"
	"strconv"
	"strings"
)

//go:embed automation.js
var actionScript string

type Snapshot struct {
	URL       string
	Selectors map[string]string
}

func Expression(command any, showCue bool) (string, error) {
	args, err := json.Marshal(command)
	if err != nil {
		return "", err
	}
	return "(" + actionScript + ")(" + string(args) + "," + strconv.FormatBool(showCue) + ")", nil
}

func Parse(action, response string) (any, Snapshot, error) {
	var outcome struct {
		Result json.RawMessage `json:"result"`
		Error  string          `json:"error"`
	}
	if err := json.Unmarshal([]byte(response), &outcome); err != nil {
		return nil, Snapshot{}, errors.New("browser returned an invalid result")
	}
	if outcome.Error != "" {
		return nil, Snapshot{}, errors.New(outcome.Error)
	}
	if action == "inspect" {
		var page struct {
			URL   string `json:"url"`
			Title string `json:"title"`
			Text  string `json:"text"`
			Nodes []struct {
				Selector string            `json:"selector"`
				Role     string            `json:"role"`
				Name     string            `json:"name"`
				States   map[string]string `json:"states"`
				Depth    int               `json:"depth"`
			} `json:"nodes"`
		}
		if err := json.Unmarshal(outcome.Result, &page); err != nil {
			return nil, Snapshot{}, errors.New("invalid browser inspection")
		}
		selectors := make(map[string]string)
		tree := make([]string, 0, len(page.Nodes))
		elements := make([]string, 0)
		for _, node := range page.Nodes {
			line := node.Role
			if node.Name != "" {
				line += " " + strconv.Quote(node.Name)
			}
			keys := make([]string, 0, len(node.States))
			for key := range node.States {
				keys = append(keys, key)
			}
			sort.Strings(keys)
			for _, key := range keys {
				line += " " + key + "=" + strconv.Quote(node.States[key])
			}
			if node.Selector != "" {
				ref := "e" + strconv.Itoa(len(selectors)+1)
				selectors[ref] = node.Selector
				line = ref + " " + line
				elements = append(elements, line)
			}
			tree = append(tree, strings.Repeat("  ", node.Depth)+line)
		}
		return map[string]any{"url": page.URL, "title": page.Title, "text": page.Text, "tree": strings.Join(tree, "\n"), "semantics": "DOM/ARIA", "elements": elements}, Snapshot{URL: page.URL, Selectors: selectors}, nil
	}
	return outcome.Result, Snapshot{}, nil
}
