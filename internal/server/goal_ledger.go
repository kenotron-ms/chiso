package server

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

type goalRevision struct {
	Revision   int       `json:"revision"`
	Condition  string    `json:"condition"`
	Provenance string    `json:"provenance"`
	At         time.Time `json:"at"`
}

type goalReceipt struct {
	ReconciledFrom         string             `json:"reconciledFrom,omitempty"`
	WorkID                 string             `json:"workId,omitempty"`
	WorkAssignmentRevision int                `json:"workAssignmentRevision,omitempty"`
	WorkGoalRevision       int                `json:"workGoalRevision,omitempty"`
	Operational            *operationalResume `json:"operational,omitempty"`
	HumanIntent            *goalResumeIntent  `json:"humanIntent,omitempty"`
	ControlVersion         int                `json:"controlVersion,omitempty"`
	ID                     string             `json:"id"`
	Action                 string             `json:"action"`
	Objective              string             `json:"objective,omitempty"`
	Revision               int                `json:"revision"`
	Actor                  string             `json:"actor"`
	Status                 string             `json:"status"`
	Detail                 string             `json:"detail,omitempty"`
	Native                 json.RawMessage    `json:"native,omitempty"`
	Evidence               []string           `json:"evidence,omitempty"`
	At                     time.Time          `json:"at"`
	ProposalID             string             `json:"proposalId,omitempty"`
	StartBy                string             `json:"startBy,omitempty"`
}

type goalObservation struct {
	At       time.Time `json:"at"`
	NativeID string    `json:"nativeId,omitempty"`
	Event    sdkEvent  `json:"event"`
}

type goalDocument struct {
	PendingWorkIDs              []string             `json:"pendingWorkIds,omitempty"`
	LinkedWorkIDs               []string             `json:"linkedWorkIds,omitempty"`
	Blockers                    []operationalBlocker `json:"blockers,omitempty"`
	Schema                      int                  `json:"schema"`
	ChatID                      string               `json:"chatId"`
	Harness                     string               `json:"harness"`
	Mode                        string               `json:"mode,omitempty"`
	Version                     int                  `json:"version"`
	ControlVersion              int                  `json:"controlVersion"`
	RequestedRevision           int                  `json:"requestedRevision"`
	AppliedRevision             int                  `json:"appliedRevision"`
	HumanPaused                 bool                 `json:"humanPaused"`
	State                       string               `json:"state"`
	ExecutionState              string               `json:"executionState,omitempty"`
	Gap                         string               `json:"gap,omitempty"`
	Revisions                   []goalRevision       `json:"revisions"`
	Receipts                    []goalReceipt        `json:"receipts"`
	Observations                []goalObservation    `json:"observations"`
	ExecutionAuthorizedRevision int                  `json:"executionAuthorizedRevision,omitempty"`
	AgentPauseRevision          int                  `json:"agentPauseRevision,omitempty"`
	NativeGoal                  *nativeGoalAuthority `json:"nativeGoal,omitempty"`
}

type goalLedger struct {
	mu       sync.Mutex
	db       *sql.DB
	err      error
	onChange func(string)
}

var errGoalConflict = errors.New("goal ledger changed; refresh before trying again")

func goalLedgerDSN(path string) string {
	uri := (&url.URL{Scheme: "file", Path: path}).String()
	return uri + "?_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)&_txlock=immediate"
}

func openGoalLedger(dir string) *goalLedger {
	ledger := &goalLedger{}
	if ledger.err = os.MkdirAll(dir, 0700); ledger.err != nil {
		return ledger
	}
	ledger.db, ledger.err = sql.Open("sqlite", goalLedgerDSN(filepath.Join(dir, "goals.sqlite")))
	if ledger.err != nil {
		return ledger
	}
	ledger.db.SetMaxOpenConns(1)
	ledger.err = ledger.initialize()
	if ledger.err == nil {
		ledger.err = ledger.recover()
	}
	return ledger
}

func (ledger *goalLedger) initialize() error {
	var journal string
	if err := ledger.db.QueryRow("PRAGMA journal_mode").Scan(&journal); err != nil {
		return err
	}
	if journal != "wal" {
		if err := ledger.db.QueryRow("PRAGMA journal_mode=WAL").Scan(&journal); err != nil {
			return err
		}
		if journal != "wal" {
			return fmt.Errorf("goal ledger requires WAL journal mode, got %s", journal)
		}
	}
	var tables int
	err := ledger.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('goals', 'goal_observations', 'goal_observation_migrations', 'goal_objective_texts', 'goal_compact_observations')`).Scan(&tables)
	if err != nil || tables == 5 {
		return err
	}
	_, err = ledger.db.Exec(`
		CREATE TABLE IF NOT EXISTS goals (chat_id TEXT PRIMARY KEY, version INTEGER NOT NULL, document TEXT NOT NULL CHECK(json_valid(document)));
		CREATE TABLE IF NOT EXISTS goal_observation_migrations (
			chat_id TEXT PRIMARY KEY REFERENCES goals(chat_id) ON DELETE CASCADE,
			migrated INTEGER NOT NULL CHECK(migrated IN (0, 1)),
			copied INTEGER NOT NULL CHECK(copied >= 0)
		);
		CREATE TABLE IF NOT EXISTS goal_observations (
			chat_id TEXT NOT NULL REFERENCES goals(chat_id) ON DELETE CASCADE,
			sequence INTEGER NOT NULL CHECK(sequence > 0),
			payload TEXT NOT NULL CHECK(json_valid(payload)),
			PRIMARY KEY(chat_id, sequence)
		) WITHOUT ROWID;
	` + goalObjectiveSchema)
	return err
}

func (ledger *goalLedger) documents() ([]goalDocument, error) {
	ledger.mu.Lock()
	defer ledger.mu.Unlock()
	if ledger.err != nil {
		return nil, ledger.err
	}
	transaction, err := ledger.db.BeginTx(context.Background(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer transaction.Rollback()
	rows, err := transaction.Query("SELECT goals.document, coalesce(migrated, 0) FROM goals LEFT JOIN goal_observation_migrations USING(chat_id) ORDER BY goals.chat_id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	documents := []goalDocument{}
	var migratedDocuments []int
	for rows.Next() {
		var data []byte
		var document goalDocument
		var migrated bool
		if err = rows.Scan(&data, &migrated); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(data, &document); err != nil {
			return nil, err
		}
		if document.Schema != 1 {
			return nil, fmt.Errorf("unsupported goal schema")
		}
		if migrated {
			migratedDocuments = append(migratedDocuments, len(documents))
		}
		documents = append(documents, document)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if err = rows.Close(); err != nil {
		return nil, err
	}
	for _, index := range migratedDocuments {
		if err = loadGoalObservations(transaction, &documents[index]); err != nil {
			return nil, err
		}
	}
	return documents, nil
}

func (ledger *goalLedger) recover() error {
	rows, err := ledger.db.Query(`
		SELECT chat_id, json_extract(document, '$.harness')
		FROM goals
		WHERE json_extract(document, '$.state') IN ('active', 'continuing')
			OR EXISTS (SELECT 1 FROM json_each(document, '$.receipts') WHERE json_extract(value, '$.status') = 'dispatching')
	`)
	if err != nil {
		return err
	}
	defer rows.Close()
	var candidates []sdkChat
	for rows.Next() {
		var chat sdkChat
		if err = rows.Scan(&chat.ID, &chat.Harness); err != nil {
			return err
		}
		candidates = append(candidates, chat)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	if err = rows.Close(); err != nil {
		return err
	}
	for _, chat := range candidates {
		_, err = ledger.update(chat, func(document *goalDocument) error {
			for index := range document.Receipts {
				if document.Receipts[index].Status == "dispatching" {
					document.Receipts[index].Status = "uncertain"
					document.Receipts[index].Detail = "Server restarted before acknowledgement; not replayed."
					document.State = "uncertain"
				}
			}
			if document.State == "active" || document.State == "continuing" {
				document.State = "uncertain"
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func (ledger *goalLedger) update(chat sdkChat, change func(*goalDocument) error) (goalDocument, error) {
	return ledger.updateGoal(chat, change, change == nil)
}

// currentState reads the fields used to authorize recovery without replaying observations.
func (ledger *goalLedger) currentState(chat sdkChat) (goalDocument, error) {
	return ledger.updateGoal(chat, nil, false)
}

func (ledger *goalLedger) updateGoal(chat sdkChat, change func(*goalDocument) error, history bool) (goalDocument, error) {
	ledger.mu.Lock()
	defer ledger.mu.Unlock()
	var document goalDocument
	if ledger.err != nil {
		return document, ledger.err
	}
	transaction, err := ledger.db.BeginTx(context.Background(), &sql.TxOptions{ReadOnly: change == nil})
	if err != nil {
		return document, err
	}
	defer transaction.Rollback()
	var data []byte
	var migrated bool
	query := "SELECT goals.document, coalesce(migrated, 0) FROM goals LEFT JOIN goal_observation_migrations USING(chat_id) WHERE goals.chat_id = ?"
	if change == nil && !history {
		// Older ledgers store observations inside the document itself. Strip them
		// before transferring the JSON to Go, including during partial migration.
		query = "SELECT json_remove(document, '$.observations'), 0 FROM goals WHERE chat_id = ?"
	}
	err = transaction.QueryRow(query, chat.ID).Scan(&data, &migrated)
	newGoal := errors.Is(err, sql.ErrNoRows)
	if newGoal {
		err = nil
		document = goalDocument{Schema: 1, ChatID: chat.ID, Harness: chat.Harness, State: "not-set", Revisions: []goalRevision{}, Receipts: []goalReceipt{}, Observations: []goalObservation{}}
	} else if err != nil {
		return document, err
	} else if err = json.Unmarshal(data, &document); err != nil {
		return document, err
	}
	if document.Schema != 1 || document.ChatID != chat.ID {
		return document, fmt.Errorf("unsupported or invalid goal document")
	}
	if change == nil {
		if migrated && history {
			err = loadGoalObservations(transaction, &document)
		}
		return document, err
	}
	beforeChange, err := json.Marshal(document)
	if err != nil {
		return document, err
	}
	notificationBefore := goalNotificationSignature(document)
	previousVersion := document.Version
	previousObservationCount := len(document.Observations)
	if err = change(&document); err != nil {
		return document, err
	}
	unchanged, err := json.Marshal(document)
	if err != nil {
		return document, err
	}
	if bytes.Equal(beforeChange, unchanged) {
		if migrated && history {
			err = loadGoalObservations(transaction, &document)
		}
		return document, err
	}
	pending := document.Observations
	if migrated || newGoal {
		document.Observations = nil
	}
	document.Version++
	if migrated || newGoal {
		data, err = json.Marshal(struct {
			goalDocument
			Observations []goalObservation `json:"observations,omitempty"`
		}{goalDocument: document})
	} else {
		data, err = marshalLegacyGoal(document, data, previousObservationCount)
	}
	if err != nil {
		return document, err
	}
	result, err := transaction.Exec(`INSERT INTO goals(chat_id, version, document) VALUES(?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET version=excluded.version, document=excluded.document WHERE goals.version=?`, chat.ID, document.Version, string(data), previousVersion)
	if err != nil {
		return document, err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return document, err
	}
	if affected != 1 {
		return document, errGoalConflict
	}
	if newGoal {
		if _, err = transaction.Exec("INSERT INTO goal_observation_migrations VALUES(?, 1, 0)", chat.ID); err != nil {
			return document, err
		}
	}
	if (migrated || newGoal) && len(pending) != 0 {
		if err = appendGoalObservations(transaction, chat.ID, pending); err != nil {
			return document, err
		}
	}
	if (migrated || newGoal) && history {
		if err = loadGoalObservations(transaction, &document); err != nil {
			return document, err
		}
	}
	if err = transaction.Commit(); err != nil {
		return document, err
	}
	if ledger.onChange != nil && notificationBefore != goalNotificationSignature(document) {
		go ledger.onChange(chat.ID)
	}
	return document, nil
}

func nativePausedGoalInstallGap(harness string) string {
	switch harness {
	case "claude", "copilot", "amplifier", "antigravity", "opencode":
		return "The " + harness + " native runtime cannot install a different objective while paused. The filed condition and human pause were preserved. Use an explicit separate native assignment."
	}
	return ""
}

func nativeCompletedGoalResumeGap(harness string) string {
	if harness == "opencode" || harness == "amplifier-unified" || harness == "deepseek" {
		return "This native runtime resumes saved pauses; it cannot reset a completed objective through Resume. Set a new goal explicitly."
	}
	return ""
}

func goalCapabilityGap(harness string) string {
	switch harness {
	case "codex":
		return "Experimental native goal API; execution and continuation belong to Codex."
	case "amplifier-unified":
		return "Native Unified durable tasks. Pause stops future continuation; native frame suspension requires runtime support. Clear is unavailable. Idle resume arms the task without generating an input."
	case "amplifier":
		return "Native CLI /goal and loop-live continuation. Pause stops future continuation. Live resume preserves counters; explicit human reactivation uses the native CLI and resets its counters. Automatic settled resume is unsupported."
	case "claude":
		return "Native /goal commands. Suspend clears the native goal; reactivation resets native goal counters. Application awaits native observation."
	case "copilot":
		return "Native Copilot /goal objective and autopilot mode. Pause uses /goal off; resume refocuses the objective and resets native counters. This runtime does not support /goal clear."
	case "opencode":
		return "OpenCode built-in native /goal owns continuation and completion. Qualified scoped state is required; retained shared sessions are not migrated. Native paused installation is unavailable, and resume resets the native round budget."
	case "deepseek":
		return "Native DeepSeek goal service and round driver, with revision-fenced controls. Restart restores history with continuation disarmed; explicit resume is required."
	case "pi":
		return "Pi has no native goal lifecycle in its installed SDK. Goal-backed execution is unsupported; ordinary chat remains available."
	case "antigravity":
		return "Native /goal execution. Pause cancels the native goal and holds its unchanged objective; Resume explicitly starts it again. Cancellation requires its native lifecycle marker and completed request. Independent native goal reads are unavailable."
	default:
		return "Native goal controls are unavailable for this harness."
	}
}

func supportsNativeGoalControl(harness string) bool {
	return harness == "opencode" || harness == "deepseek" || harness == "amplifier-unified" || harness == "codex" || harness == "claude" || harness == "copilot" || harness == "amplifier" || harness == "antigravity"
}

func (h *sdkChatHost) observeGoalLocked(chat *sdkChat, event sdkEvent) bool {
	if event.Type != "goal.progress" && event.Type != "goal.snapshot" && event.Type != "goal.proposal" && event.Type != "goal.command" && event.Type != "goal.capability" && event.Type != "session.uncertain" && event.Type != "error" && event.Type != "turn.started" && event.Type != "turn.completed" && event.Type != "turn.cancelled" && event.Type != "generation.finished" {
		return true
	}
	staleSnapshot := false
	var accepted goalDocument
	_, err := h.goals.update(*chat, func(document *goalDocument) error {
		if event.Type == "goal.progress" || event.Type == "goal.snapshot" {
			document.Observations = append(document.Observations, goalObservation{At: time.Now().UTC(), NativeID: chat.NativeID, Event: event})
			previous := *document
			if document.Mode == "muxterm-work" || !adoptNativeGoal(chat, document, event) {
				staleSnapshot = true
				return nil
			}
			h.linkGoalWorkLocked(chat.ID, document, previous)
			if document.RequestedRevision != previous.RequestedRevision {
				document.PendingWorkIDs = append([]string(nil), document.LinkedWorkIDs...)
			}
			accepted = *document
			return nil
		}
		if document.RequestedRevision == 0 && event.Type != "goal.proposal" && event.Type != "goal.capability" {
			return nil
		}
		if event.Type == "goal.proposal" {
			if event.InputID == "" || event.Message == "" {
				return nil
			}
			for _, receipt := range document.Receipts {
				if receipt.ID == event.InputID {
					return nil
				}
			}
			document.Receipts = append(document.Receipts, goalReceipt{ID: event.InputID, Action: "propose", Objective: event.Message, Actor: chat.ID, Status: "recorded", At: time.Now().UTC()})
			document.ControlVersion++
		}
		document.Observations = append(document.Observations, goalObservation{At: time.Now().UTC(), NativeID: chat.NativeID, Event: event})
		if event.Type == "goal.command" {
			if document.NativeGoal == nil {
				document.State = "awaiting-native-observation"
			}
		} else if event.Type == "session.uncertain" {
			terminalNative := document.NativeGoal != nil && (document.NativeGoal.State == "complete" || document.NativeGoal.State == "cancelled")
			if chat.Harness == "antigravity" && terminalNative && (document.State == "complete" || document.State == "paused" || document.State == "cleared") {
				// Input/transport uncertainty does not undo an observed native
				// terminal state or the controller hold over that state.
				document.ExecutionState = event.Type
			} else {
				document.State = "uncertain"
			}
		} else if event.Type == "goal.capability" {
			document.Gap = event.Message
			if slices.Contains([]string{"active", "continuing", "awaiting-native-observation"}, document.State) {
				document.State = "uncertain"
				chat.GoalState, chat.GoalReason = "uncertain", event.Message
			}
		} else {
			document.ExecutionState = event.Type
		}
		return nil
	})
	if err != nil {
		chat.GoalReason = "Goal ledger unavailable: " + err.Error()
		return false
	}
	if !staleSnapshot && (accepted.NativeGoal != nil || accepted.Mode == "muxterm-work") {
		if err := h.syncGoalWorkScopeLocked(chat, accepted, event); err != nil {
			chat.GoalReason = "Native Work synchronization pending: " + err.Error()
			return false
		}
	}
	if !staleSnapshot && chat.Harness == "antigravity" && accepted.NativeGoal != nil {
		chat.Goal, chat.GoalState = accepted.NativeGoal.Condition, accepted.State
		if accepted.State == "cleared" {
			chat.Goal = ""
		}
	}
	return !staleSnapshot
}

// Repeated authenticated reads can advance the freshness watermark without
// changing anything a browser needs to reload. Do not turn those reads into a
// ledger-change -> read -> ledger-change feedback loop.
func goalNotificationSignature(document goalDocument) string {
	document.Version, document.Observations = 0, nil
	if document.NativeGoal != nil {
		native := *document.NativeGoal
		native.At, native.Sequence, native.SourceID = time.Time{}, 0, ""
		document.NativeGoal = &native
	}
	data, _ := json.Marshal(document)
	return string(data)
}
