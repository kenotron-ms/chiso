package server

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
)

const goalObjectiveSchema = `
	CREATE TABLE IF NOT EXISTS goal_objective_texts (
		id INTEGER PRIMARY KEY,
		chat_id TEXT NOT NULL REFERENCES goals(chat_id) ON DELETE CASCADE,
		objective TEXT NOT NULL,
		digest BLOB NOT NULL,
		UNIQUE(chat_id, id)
	);
	CREATE INDEX IF NOT EXISTS goal_objective_digest ON goal_objective_texts(chat_id, digest);
	CREATE TABLE IF NOT EXISTS goal_compact_observations (
		chat_id TEXT NOT NULL REFERENCES goals(chat_id) ON DELETE CASCADE,
		sequence INTEGER NOT NULL CHECK(sequence > 0),
		payload TEXT NOT NULL CHECK(json_valid(payload)),
		objective_id INTEGER,
		native_objective_id INTEGER,
		PRIMARY KEY(chat_id, sequence),
		FOREIGN KEY(chat_id, objective_id) REFERENCES goal_objective_texts(chat_id, id),
		FOREIGN KEY(chat_id, native_objective_id) REFERENCES goal_objective_texts(chat_id, id)
	) WITHOUT ROWID;
`

type goalJSONField struct {
	start int
	end   int
}

// Find the value span without re-encoding unrelated JSON, including native
// fields with duplicate keys, escaped names, or large numbers.
func findGoalJSONField(payload []byte, key string) goalJSONField {
	decoder := json.NewDecoder(bytes.NewReader(payload))
	if token, err := decoder.Token(); err != nil || token != json.Delim('{') {
		return goalJSONField{}
	}
	var field goalJSONField
	for decoder.More() {
		name, err := decoder.Token()
		if err != nil {
			return goalJSONField{}
		}
		var value json.RawMessage
		if err := decoder.Decode(&value); err != nil {
			return goalJSONField{}
		}
		if name == key {
			if field.end != 0 {
				return goalJSONField{}
			}
			end := int(decoder.InputOffset())
			field = goalJSONField{start: end - len(value), end: end}
		}
	}
	return field
}

func (field goalJSONField) child(payload []byte, key string) goalJSONField {
	child := findGoalJSONField(payload[field.start:field.end], key)
	if child.end != 0 {
		child.start += field.start
		child.end += field.start
	}
	return child
}

func goalObjectiveFields(payload []byte) [2]goalJSONField {
	event := findGoalJSONField(payload, "event")
	raw := event.child(payload, "raw")
	native := raw.child(payload, "goal")
	return [2]goalJSONField{event.child(payload, "goal"), native.child(payload, "objective")}
}

type goalJSONReplacement struct {
	goalJSONField
	value []byte
}

func replaceGoalJSONFields(payload []byte, replacements []goalJSONReplacement) []byte {
	if len(replacements) == 0 {
		return payload
	}
	sort.Slice(replacements, func(i, j int) bool {
		return replacements[i].start < replacements[j].start
	})
	var result []byte
	offset := 0
	for _, replacement := range replacements {
		result = append(result, payload[offset:replacement.start]...)
		result = append(result, replacement.value...)
		offset = replacement.end
	}
	return append(result, payload[offset:]...)
}

// The immediate writer transaction serializes the lookup and insert. Compare
// the full text as well as the digest so a collision cannot alias objectives.
func internGoalObjective(tx *sql.Tx, chatID, objective string) (int64, error) {
	digest := sha256.Sum256([]byte(objective))
	var id int64
	err := tx.QueryRow(`SELECT id FROM goal_objective_texts
		WHERE chat_id = ? AND digest = ? AND objective = ?`, chatID, digest[:], objective).Scan(&id)
	if !errors.Is(err, sql.ErrNoRows) {
		return id, err
	}
	result, err := tx.Exec("INSERT INTO goal_objective_texts(chat_id, digest, objective) VALUES (?, ?, ?)",
		chatID, digest[:], objective)
	if err != nil {
		return 0, err
	}
	return result.LastInsertId()
}

var goalJSONEscape = regexp.MustCompile(`\\(?:u[0-9a-fA-F]{4}|.)`)

// Go decodes an unpaired surrogate as U+FFFD, while some API clients retain
// it as a code unit. Keep the original raw value in that case.
func goalObjectiveRoundTrips(raw []byte, objective string) bool {
	if !strings.ContainsRune(objective, unicode.ReplacementChar) {
		return true
	}
	previousHighEnd := -1
	for _, span := range goalJSONEscape.FindAllIndex(raw, -1) {
		if previousHighEnd >= 0 && previousHighEnd != span[0] {
			return false
		}
		var code uint64
		if span[1]-span[0] == 6 {
			code, _ = strconv.ParseUint(string(raw[span[0]+2:span[1]]), 16, 16)
		}
		switch {
		case code >= 0xDC00 && code <= 0xDFFF:
			if previousHighEnd < 0 {
				return false
			}
			previousHighEnd = -1
		case previousHighEnd >= 0:
			return false
		case code >= 0xD800 && code <= 0xDBFF:
			previousHighEnd = span[1]
		}
	}
	return previousHighEnd < 0
}

func storeCompactGoalObservation(tx *sql.Tx, chatID string, sequence int64, payload []byte) error {
	var ids [2]sql.NullInt64
	var replacements []goalJSONReplacement
	for i, field := range goalObjectiveFields(payload) {
		if field.end == 0 || payload[field.start] != '"' {
			continue
		}
		var objective string
		if err := json.Unmarshal(payload[field.start:field.end], &objective); err != nil {
			return err
		}
		if objective == "" || !goalObjectiveRoundTrips(payload[field.start:field.end], objective) {
			continue
		}
		id, err := internGoalObjective(tx, chatID, objective)
		if err != nil {
			return err
		}
		ids[i] = sql.NullInt64{Int64: id, Valid: true}
		replacements = append(replacements, goalJSONReplacement{field, []byte("null")})
	}
	payload = replaceGoalJSONFields(payload, replacements)
	_, err := tx.Exec(`INSERT INTO goal_compact_observations(chat_id, sequence, payload, objective_id, native_objective_id)
		VALUES (?, ?, ?, ?, ?)`, chatID, sequence, string(payload), ids[0], ids[1])
	return err
}

func expandGoalObservation(payload []byte, objectives [2]sql.NullString) ([]byte, error) {
	if !objectives[0].Valid && !objectives[1].Valid {
		return payload, nil
	}
	var replacements []goalJSONReplacement
	for i, field := range goalObjectiveFields(payload) {
		if !objectives[i].Valid {
			continue
		}
		if !bytes.Equal(payload[field.start:field.end], []byte("null")) {
			return nil, fmt.Errorf("goal observation objective reference has no placeholder")
		}
		value, err := json.Marshal(objectives[i].String)
		if err != nil {
			return nil, err
		}
		replacements = append(replacements, goalJSONReplacement{field, value})
	}
	return replaceGoalJSONFields(payload, replacements), nil
}
