package server

import (
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

// Journal chunks are transport framing, not independent evidence. Coalesce
// assistant chunks and retain bounded human input plus recent actions/results.
// A long answer must not erase the human feedback that started its turn.
type memoryEvidenceBuffer struct {
	text                   map[string]string
	events                 map[string][]string
	human                  map[string]bool
	inherited              map[string]bool
	order                  []string
	currentID, currentItem string
	size                   int
	truncated              bool
}

func newMemoryEvidenceBuffer(previous map[string]string, after time.Time) *memoryEvidenceBuffer {
	b := &memoryEvidenceBuffer{text: make(map[string]string), events: make(map[string][]string), human: make(map[string]bool), inherited: make(map[string]bool)}
	for id, text := range previous {
		at, err := time.Parse(time.RFC3339Nano, strings.SplitN(text, " ", 2)[0])
		if err != nil || at.Before(after) {
			continue
		}
		b.text[id] = text
		b.events[id] = []string{id}
		b.inherited[id] = true
		_, role, _ := strings.Cut(text, " ")
		b.human[id] = strings.HasPrefix(role, "human:") || strings.HasPrefix(role, "human (partial):")
		b.order = append(b.order, id)
		b.size += len(text)
	}
	return b
}

func memoryTextPrefix(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	text = text[:limit]
	for !utf8.ValidString(text) {
		text = text[:len(text)-1]
	}
	return text
}

func memoryTextTail(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	text = text[len(text)-limit:]
	for len(text) > 0 && !utf8.RuneStart(text[0]) {
		text = text[1:]
	}
	return text
}

func (b *memoryEvidenceBuffer) add(event sdkEvent) {
	if event.ID == "" {
		return
	}
	if event.Type == "assistant.delta" && event.Text != "" && b.currentID != "" && b.currentItem == event.ItemID {
		id := b.currentID
		old := b.text[id]
		text := old + event.Text
		if len(text) > 24<<10 {
			// Keep the end of long output, where results and limitations occur.
			header := event.At.Format(time.RFC3339Nano) + " assistant (partial): "
			text = header + memoryTextTail(text, (24<<10)-len(header))
			b.truncated = true
		}
		b.text[id] = text
		b.size += len(text) - len(old)
		ids := b.events[id]
		if len(ids) == 1 {
			ids = append(ids, event.ID)
		} else {
			ids[len(ids)-1] = event.ID
		}
		b.events[id] = ids
		b.trim()
		return
	}
	b.currentID, b.currentItem = "", ""
	role, text := "", event.Text
	human := false
	limit := 8 << 10
	switch event.Type {
	case "input.accepted":
		human = event.Source == "browser" && event.Origin == nil && (event.Kind == "user" || event.Kind == "steer")
		role = "service"
		if human {
			role = "human"
			limit = 16 << 10
		}
	case "assistant.delta":
		if text == "" {
			return
		}
		role = "assistant"
		limit = 24 << 10
	case "tool.started", "tool.completed":
		role = event.Type
		text = event.Name + " " + event.Message + " " + event.Text + " " + string(event.Raw)
	default:
		role = "outcome"
		text = event.Type + " " + event.Message
		if event.Failed {
			text += " failed"
		}
	}
	if !projectmemory.SafeEvidence(text) {
		b.truncated = true
		return
	}
	if len(text) > limit {
		text = memoryTextPrefix(text, limit)
		role += " (partial)"
		b.truncated = true
	}
	text = event.At.Format(time.RFC3339Nano) + " " + role + ": " + text
	if _, duplicate := b.text[event.ID]; duplicate {
		return
	}
	b.text[event.ID] = text
	b.events[event.ID] = []string{event.ID}
	b.human[event.ID] = human
	b.order = append(b.order, event.ID)
	b.size += len(text)
	if event.Type == "assistant.delta" {
		b.currentID, b.currentItem = event.ID, event.ItemID
	}
	b.trim()
}

func (b *memoryEvidenceBuffer) trim() {
	for b.size > 64<<10 || len(b.order) > 128 {
		index := -1
		for i, id := range b.order {
			if !b.human[id] && id != b.currentID {
				index = i
				break
			}
		}
		if index < 0 {
			index = 0
		}
		id := b.order[index]
		b.size -= len(b.text[id])
		delete(b.text, id)
		delete(b.events, id)
		delete(b.human, id)
		b.order = append(b.order[:index], b.order[index+1:]...)
		b.truncated = true
	}
}

func (b *memoryEvidenceBuffer) safeSource(id, completion string) projectmemory.CaptureSource {
	// Check whole coalesced messages too: a credential can span two deltas.
	for key, text := range b.text {
		if !projectmemory.SafeEvidence(text) {
			delete(b.text, key)
			delete(b.events, key)
			b.truncated = true
		}
	}
	var fresh []string
	for _, key := range b.order {
		if !b.inherited[key] && b.text[key] != "" {
			fresh = append(fresh, key)
		}
	}
	return projectmemory.CaptureSource{Kind: "chat", ID: id, CompletionID: completion, Evidence: b.text, EvidenceEvents: b.events, Truncated: b.truncated, NewEvidenceIDs: fresh}
}

func (b *memoryEvidenceBuffer) previous() map[string]string {
	result := make(map[string]string)
	remaining := 16 << 10
	// Preserve this turn's human input first, then its most recent results.
	for _, human := range []bool{true, false} {
		for i := len(b.order) - 1; i >= 0; i-- {
			id := b.order[i]
			text := b.text[id]
			if b.inherited[id] || b.human[id] != human || text == "" || len(text) > remaining {
				continue
			}
			result[id] = text
			remaining -= len(text)
		}
	}
	return result
}
