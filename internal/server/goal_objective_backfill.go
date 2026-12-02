package server

import (
	"database/sql"
	"fmt"
	"path/filepath"
)

// CompactGoalObservationObjectives moves at most limit sequenced rows in one
// transaction. Unfinished transactions leave the original rows available for
// retry. Embedded observations are handled first by goal-observations-backfill.
func CompactGoalObservationObjectives(path string, limit int) (int, error) {
	if limit < 1 || limit > 1000 {
		return 0, fmt.Errorf("batch size must be between 1 and 1000")
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return 0, err
	}
	db, err := sql.Open("sqlite", goalLedgerDSN(path)+"&mode=rw")
	if err != nil {
		return 0, err
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(goalObjectiveSchema); err != nil {
		return 0, err
	}

	rows, err := tx.Query(`
		SELECT observation.chat_id, observation.sequence, observation.payload
		FROM goal_observation_migrations AS migration
		CROSS JOIN goal_observations AS observation ON observation.chat_id = migration.chat_id
		WHERE migration.migrated = 1
		LIMIT ?
	`, limit)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	type legacyRow struct {
		chatID   string
		sequence int64
		payload  []byte
	}
	var batch []legacyRow
	for rows.Next() {
		var row legacyRow
		if err := rows.Scan(&row.chatID, &row.sequence, &row.payload); err != nil {
			return 0, err
		}
		batch = append(batch, row)
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, row := range batch {
		if err := storeCompactGoalObservation(tx, row.chatID, row.sequence, row.payload); err != nil {
			return 0, err
		}
		if _, err := tx.Exec("DELETE FROM goal_observations WHERE chat_id = ? AND sequence = ?",
			row.chatID, row.sequence); err != nil {
			return 0, err
		}
	}
	return len(batch), tx.Commit()
}
