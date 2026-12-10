package commandwatch

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"unicode/utf8"
)

const MaxSignalsPerObservation = 16

// SignalCandidate describes an external fact, never dispatch authority. ID is
// the detector's stable occurrence key, not the host event ID. The host owns
// source, time, provenance and routing. Unknown fields are rejected.
type SignalCandidate struct {
	ID      string          `json:"id"`
	Type    string          `json:"type"`
	Subject string          `json:"subject"`
	Data    json.RawMessage `json:"data"`
}

func (d Definition) EmitsSignals() bool {
	return d.Delivery == "signals" || d.Delivery == "signals-and-alert"
}

func (d Definition) EmitsAlerts() bool {
	return d.Delivery != "signals"
}

func decodeSignalCandidates(value any) ([]SignalCandidate, error) {
	items, ok := value.([]any)
	if !ok || len(items) > MaxSignalsPerObservation {
		return nil, errors.New("observation.signals must be an array of at most 16 candidates")
	}
	result := make([]SignalCandidate, 0, len(items))
	seen := map[string]bool{}
	for _, item := range items {
		if object, ok := item.(map[string]any); !ok || !boundedSignalDepth(object["data"], 0) {
			return nil, errors.New("signal data nesting exceeds 16 levels")
		}
		raw, err := json.Marshal(item)
		if err != nil || len(raw) > 8192 {
			return nil, errors.New("signal candidate exceeds 8192 bytes")
		}
		var candidate SignalCandidate
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.DisallowUnknownFields()
		if dec.Decode(&candidate) != nil || !signalText(candidate.ID, 128) || !signalText(candidate.Subject, 512) || !signalType(candidate.Type) || len(candidate.Data) == 0 || bytes.Equal(candidate.Data, []byte("null")) {
			return nil, errors.New("invalid signal candidate; expected id, type, subject and non-null data only")
		}
		if seen[candidate.ID] {
			return nil, errors.New("duplicate signal occurrence id in observation")
		}
		seen[candidate.ID] = true
		result = append(result, candidate)
	}
	return result, nil
}

func boundedSignalDepth(value any, depth int) bool {
	if depth > 16 {
		return false
	}
	switch object := value.(type) {
	case map[string]any:
		for _, item := range object {
			if !boundedSignalDepth(item, depth+1) {
				return false
			}
		}
	case []any:
		for _, item := range object {
			if !boundedSignalDepth(item, depth+1) {
				return false
			}
		}
	}
	return true
}

func signalText(s string, limit int) bool {
	if s == "" || len(s) > limit || !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if r < 0x20 || r >= 0x7f && r <= 0x9f || r >= 0xfdd0 && r <= 0xfdef || r&0xffff >= 0xfffe {
			return false
		}
	}
	return true
}

func signalType(s string) bool {
	if !signalText(s, 128) || !strings.Contains(s, ".") {
		return false
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '.' || r == '_' || r == '-') {
			return false
		}
	}
	// These namespaces describe host control, not detector facts.
	for _, prefix := range []string{"goal.", "system.", "user.", "input.", "work.", "session.", "turn.", "signal.", "watch."} {
		if strings.HasPrefix(s, prefix) {
			return false
		}
	}
	return true
}

// ValidateDataPredicate and MatchesData reuse the exact bounded JSON comparison
// used by command watches. They never evaluate code or coerce JSON numbers.
func ValidateDataPredicate(p Predicate) error {
	if len(p.Value) > 4096 {
		return errors.New("signal predicate value exceeds 4096 bytes")
	}
	for _, value := range p.Values {
		if len(value) > 4096 {
			return errors.New("signal predicate value exceeds 4096 bytes")
		}
	}
	d := Definition{Version: 1, Observer: Command{Executable: "signal-predicate"}, Projection: Projection{Format: "json"}, Mode: "match", Predicate: &p}
	return d.Validate()
}

func MatchesData(p Predicate, data json.RawMessage) bool {
	var value any
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	if dec.Decode(&value) != nil || dec.Decode(new(any)) != io.EOF {
		return false
	}
	v, ok := pointer(value, p.Path)
	switch p.Op {
	case "exists":
		return ok && v != nil
	case "equals":
		return ok && equal(v, p.Value)
	case "in":
		for _, candidate := range p.Values {
			if ok && equal(v, candidate) {
				return true
			}
		}
	case "contains":
		var literal string
		_ = json.Unmarshal(p.Value, &literal)
		text, isText := v.(string)
		return ok && isText && strings.Contains(text, literal)
	}
	return false
}
