package resolvetool

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

var liveOperations sync.Map

// Operation is Chiso's local invocation receipt. Its state is independent of the
// library's client outcome and of the hosted job's lifecycle and acceptance.
type Operation struct {
	ID       string     `json:"id"`
	State    string     `json:"state"`
	Started  time.Time  `json:"started"`
	Finished *time.Time `json:"finished,omitempty"`
	Result   *Result    `json:"result,omitempty"`
	Error    string     `json:"error,omitempty"`
}

type operationInput struct {
	ID      string    `json:"id"`
	Started time.Time `json:"started"`
	Request Request   `json:"request"`
}

func operationPath(root, id string) string {
	digest := sha256.Sum256([]byte(id))
	return filepath.Join(root, "chiso-operations", hex.EncodeToString(digest[:]))
}

// Begin durably reserves an invocation before starting a process. The same ID
// only ever returns its original invocation; a lost response cannot create a
// second submission. The canonical tool separately fences remote effects.
func (c Client) Begin(root, id string, request Request) (Operation, error) {
	return c.BeginContext(context.Background(), root, id, request)
}

// BeginContext gives server-owned read-only observations the server lifetime.
// Effectful calls continue to use Begin and retain their original receipt.
func (c Client) BeginContext(parent context.Context, root, id string, request Request) (Operation, error) {
	if id == "" || len(id) > 256 || root == "" {
		return Operation{}, errors.New("private operation root and bounded identity required")
	}
	path := operationPath(root, id)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return Operation{}, err
	}
	if err := os.Mkdir(path, 0700); err != nil {
		if !os.IsExist(err) {
			return Operation{}, err
		}
		data, err := os.ReadFile(filepath.Join(path, "input.json"))
		if err != nil {
			return Operation{}, errors.New("operation reservation is incomplete; inspect private state without replaying")
		}
		var prior operationInput
		if json.Unmarshal(data, &prior) != nil || prior.ID != id {
			return Operation{}, errors.New("invalid operation reservation")
		}
		original, _ := json.Marshal(prior.Request)
		current, _ := json.Marshal(request)
		if string(original) != string(current) {
			return Operation{}, errors.New("operation identity already retained with different input")
		}
		return ReadOperation(root, id)
	}
	input := operationInput{ID: id, Started: time.Now().UTC(), Request: request}
	data, err := json.Marshal(input)
	if err != nil {
		return Operation{}, err
	}
	if err = atomicfile.Write(filepath.Join(path, "input.json"), data, 0600); err != nil {
		return Operation{}, err
	}
	liveOperations.Store(path, true)
	go func() {
		defer liveOperations.Delete(path)
		// This is a local observation bound. Expiry never means hosted cancellation.
		ctx, cancel := context.WithTimeout(parent, 15*time.Minute)
		defer cancel()
		result, invokeErr := c.Invoke(ctx, request)
		finished := time.Now().UTC()
		receipt := Operation{ID: id, Started: input.Started, Finished: &finished, State: "returned", Result: &result}
		if invokeErr != nil {
			receipt.State = "uncertain"
			receipt.Result = nil
			receipt.Error = invokeErr.Error()
		}
		body, err := json.Marshal(receipt)
		if err == nil {
			_ = atomicfile.Write(filepath.Join(path, "result.json"), body, 0600)
		}
		// A failed result write deliberately leaves an uncertain reservation.
	}()
	return Operation{ID: id, State: "running", Started: input.Started}, nil
}

// ReadOperation never starts a process. After restart, an invocation without a
// durable response is uncertain and must be reconciled via its original tool
// receipt; an elapsed observation is never permission to replay.
func ReadOperation(root, id string) (Operation, error) {
	path := operationPath(root, id)
	if body, err := os.ReadFile(filepath.Join(path, "result.json")); err == nil {
		var result Operation
		if json.Unmarshal(body, &result) != nil || result.ID != id {
			return Operation{}, errors.New("invalid retained Resolve result")
		}
		return result, nil
	} else if !os.IsNotExist(err) {
		return Operation{}, err
	}
	body, err := os.ReadFile(filepath.Join(path, "input.json"))
	if err != nil {
		return Operation{}, err
	}
	var input operationInput
	if json.Unmarshal(body, &input) != nil || input.ID != id {
		return Operation{}, errors.New("invalid retained Resolve request")
	}
	state := "uncertain"
	if _, live := liveOperations.Load(path); live {
		state = "running"
	}
	return Operation{ID: id, State: state, Started: input.Started}, nil
}

// ReadRequest is for scoped app recovery only. It never starts a process and
// must not be exposed as public progress: it includes the caller's private input.
func ReadRequest(root, id string) (Request, error) {
	data, err := os.ReadFile(filepath.Join(operationPath(root, id), "input.json"))
	if err != nil {
		return Request{}, err
	}
	var input operationInput
	if json.Unmarshal(data, &input) != nil || input.ID != id {
		return Request{}, errors.New("invalid retained Resolve request")
	}
	return input.Request, nil
}
