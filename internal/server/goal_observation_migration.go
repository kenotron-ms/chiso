package server

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// MigrateGoalObservations copies one bounded batch or cuts over one verified goal.
// The running server and this command both reserve the SQLite writer before reading.
func MigrateGoalObservations(path string, limit int) (string, int, bool, error) {
	if limit < 1 || limit > 1000 {
		return "", 0, false, fmt.Errorf("batch size must be between 1 and 1000")
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return "", 0, false, err
	}
	if _, err := os.Stat(path); err != nil {
		return "", 0, false, err
	}
	db, err := sql.Open("sqlite", goalLedgerDSN(path)+"&mode=rw")
	if err != nil {
		return "", 0, false, err
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		return "", 0, false, err
	}
	defer tx.Rollback()

	var chatID string
	var version, copied, count int
	err = tx.QueryRow(`
		SELECT goals.chat_id, version, coalesce(copied, 0), coalesce(json_array_length(document, '$.observations'), 0)
		FROM goals LEFT JOIN goal_observation_migrations USING(chat_id)
		WHERE coalesce(migrated, 0) = 0 ORDER BY goals.chat_id LIMIT 1
	`).Scan(&chatID, &version, &copied, &count)
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0, false, nil
	}
	if err != nil {
		return "", 0, false, err
	}
	if copied > count {
		return "", 0, false, fmt.Errorf("goal %s has %d copied observations but only %d embedded", chatID, copied, count)
	}
	if copied < count {
		end := min(count, copied+limit)
		_, err = tx.Exec(`
			INSERT INTO goal_observations(chat_id, sequence, payload)
			SELECT goals.chat_id, CAST(source.key AS INTEGER)+1, source.value
			FROM goals, json_each(goals.document, '$.observations') AS source
			WHERE goals.chat_id = ? AND CAST(source.key AS INTEGER) >= ? AND CAST(source.key AS INTEGER) < ?
			ORDER BY CAST(source.key AS INTEGER)
		`, chatID, copied, end)
		if err != nil {
			return "", 0, false, err
		}
		_, err = tx.Exec(`
			INSERT INTO goal_observation_migrations(chat_id, migrated, copied) VALUES(?, 0, ?)
			ON CONFLICT(chat_id) DO UPDATE SET copied=excluded.copied
		`, chatID, end)
		if err != nil {
			return "", 0, false, err
		}
		return chatID, end, false, tx.Commit()
	}

	var stored, mismatches int
	err = tx.QueryRow("SELECT count(*) FROM goal_observations WHERE chat_id = ?", chatID).Scan(&stored)
	if err != nil {
		return "", 0, false, err
	}
	err = tx.QueryRow(`
		SELECT count(*)
		FROM goals, json_each(goals.document, '$.observations') AS source
		LEFT JOIN goal_observations AS saved
			ON saved.chat_id = goals.chat_id AND saved.sequence = CAST(source.key AS INTEGER)+1
		WHERE goals.chat_id = ? AND saved.payload IS NOT source.value
	`, chatID).Scan(&mismatches)
	if err != nil {
		return "", 0, false, err
	}
	if stored != count || mismatches != 0 {
		return "", 0, false, fmt.Errorf("goal %s verification failed: %d embedded, %d stored, %d mismatches", chatID, count, stored, mismatches)
	}

	result, err := tx.Exec("UPDATE goals SET document=json_remove(document, '$.observations') WHERE chat_id=? AND version=?", chatID, version)
	if err != nil {
		return "", 0, false, err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return "", 0, false, err
	}
	if affected != 1 {
		return "", 0, false, errGoalConflict
	}
	_, err = tx.Exec(`
		INSERT INTO goal_observation_migrations(chat_id, migrated, copied) VALUES(?, 1, ?)
		ON CONFLICT(chat_id) DO UPDATE SET migrated=1, copied=excluded.copied
	`, chatID, count)
	if err != nil {
		return "", 0, false, err
	}
	return chatID, count, true, tx.Commit()
}
