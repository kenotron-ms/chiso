package server

import (
	"bytes"
	"database/sql"
	"encoding/json"
)

func appendGoalObservations(transaction *sql.Tx, chatID string, observations []goalObservation) error {
	var sequence int64
	if err := transaction.QueryRow("SELECT coalesce(max(sequence), 0) FROM goal_observations WHERE chat_id = ?", chatID).Scan(&sequence); err != nil {
		return err
	}
	for _, observation := range observations {
		payload, err := json.Marshal(observation)
		if err != nil {
			return err
		}
		sequence++
		if _, err = transaction.Exec("INSERT INTO goal_observations(chat_id, sequence, payload) VALUES (?, ?, ?)", chatID, sequence, string(payload)); err != nil {
			return err
		}
	}
	return nil
}

func loadGoalObservations(transaction *sql.Tx, document *goalDocument) error {
	rows, err := transaction.Query("SELECT payload FROM goal_observations WHERE chat_id = ? ORDER BY sequence", document.ChatID)
	if err != nil {
		return err
	}
	defer rows.Close()
	document.Observations = []goalObservation{}
	for rows.Next() {
		var payload []byte
		var observation goalObservation
		if err := rows.Scan(&payload); err != nil {
			return err
		}
		if err := json.Unmarshal(payload, &observation); err != nil {
			return err
		}
		document.Observations = append(document.Observations, observation)
	}
	return rows.Err()
}

// Preserve the original JSON of older observations when updating a legacy goal.
func marshalLegacyGoal(document goalDocument, original []byte, previousCount int) ([]byte, error) {
	var stored struct {
		goalDocument
		Observations []json.RawMessage `json:"observations"`
	}
	if err := json.Unmarshal(original, &stored); err != nil {
		return nil, err
	}
	stored.goalDocument = document
	for _, observation := range document.Observations[previousCount:] {
		payload, err := json.Marshal(observation)
		if err != nil {
			return nil, err
		}
		stored.Observations = append(stored.Observations, payload)
	}
	var result bytes.Buffer
	encoder := json.NewEncoder(&result)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(stored); err != nil {
		return nil, err
	}
	return result.Bytes(), nil
}
