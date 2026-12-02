package server

import (
	"bytes"
	"database/sql"
	"encoding/json"
)

func appendGoalObservations(transaction *sql.Tx, chatID string, observations []goalObservation) error {
	var sequence int64
	if err := transaction.QueryRow(`SELECT max(
		coalesce((SELECT max(sequence) FROM goal_observations WHERE chat_id = ?), 0),
		coalesce((SELECT max(sequence) FROM goal_compact_observations WHERE chat_id = ?), 0)
	)`, chatID, chatID).Scan(&sequence); err != nil {
		return err
	}
	for _, observation := range observations {
		payload, err := json.Marshal(observation)
		if err != nil {
			return err
		}
		sequence++
		if err = storeCompactGoalObservation(transaction, chatID, sequence, payload); err != nil {
			return err
		}
	}
	return nil
}

func loadGoalObservations(transaction *sql.Tx, document *goalDocument) error {
	rows, err := transaction.Query(`
		SELECT sequence, payload, NULL, NULL FROM goal_observations WHERE chat_id = ?
		UNION ALL
		SELECT observation.sequence, observation.payload, normalized.objective, native.objective
		FROM goal_compact_observations AS observation
		LEFT JOIN goal_objective_texts AS normalized ON normalized.id = observation.objective_id
		LEFT JOIN goal_objective_texts AS native ON native.id = observation.native_objective_id
		WHERE observation.chat_id = ?
		ORDER BY sequence
	`, document.ChatID, document.ChatID)
	if err != nil {
		return err
	}
	defer rows.Close()
	document.Observations = []goalObservation{}
	for rows.Next() {
		var payload []byte
		var observation goalObservation
		var sequence int64
		var objectives [2]sql.NullString
		if err := rows.Scan(&sequence, &payload, &objectives[0], &objectives[1]); err != nil {
			return err
		}
		payload, err = expandGoalObservation(payload, objectives)
		if err != nil {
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
