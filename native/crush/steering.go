package crushembedded

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/charmbracelet/crush/internal/agent"
	"github.com/charmbracelet/crush/internal/message"
)

type steeringReceipt struct {
	generation string
	consumed   bool
}

func (r *Runtime) watch(id string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return errors.New("Crush session is closed")
	}
	if r.watching[id] != nil {
		return nil
	}
	if id == "" || r.ws.Coordinator() == nil {
		return errors.New("Crush session is not initialized")
	}
	r.watching[id] = agent.ChisoObserve(r.ws.Coordinator(), id, func(generation string) {
		r.mu.Lock()
		if r.closed || r.active[id] == generation {
			r.mu.Unlock()
			return
		}
		r.active[id] = generation
		delete(r.lastAssistant, id)
		r.mu.Unlock()
		r.emit(Event{SessionID: id, RunID: generation, InputID: generation, Type: "turn.started"})
	})
	return nil
}

func (r *Runtime) Busy(id string) bool {
	coord := r.ws.Coordinator()
	return id != "" && coord != nil && coord.IsSessionBusy(id)
}

func (r *Runtime) CancelCurrent(id, expected string, allowPreparing bool) string {
	return agent.ChisoCancel(r.ws.Coordinator(), id, expected, allowPreparing)
}

// Steer returns an empty generation only for a native pre-admission idle
// refusal. The caller may then submit a direct human message as a new turn.
// A receipt accepted into the native queue is never replayed by this facade.
func (r *Runtime) Steer(ctx context.Context, id, inputID, expected, text string, attachments json.RawMessage) (string, error) {
	if err := r.watch(id); err != nil {
		return "", err
	}
	var files []json.RawMessage
	if len(attachments) > 0 && string(attachments) != "null" {
		if err := json.Unmarshal(attachments, &files); err != nil {
			return "", err
		}
	}
	var media []message.Attachment
	if len(files) > 0 {
		media = make([]message.Attachment, len(files))
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return "", errors.New("Crush session is closed")
	}
	generation, err := agent.ChisoSteer(ctx, r.ws.Coordinator(), id, inputID, expected, r.client, text, media,
		func(kind, input, generation, nativeMessage string) {
			r.mu.Lock()
			receipt := r.steering[input]
			if r.closed || receipt == nil || receipt.consumed {
				r.mu.Unlock()
				return
			}
			receipt.consumed = true
			r.mu.Unlock()
			r.emit(Event{SessionID: id, RunID: generation, InputID: input, ItemID: nativeMessage, Type: "input.delivered", Raw: map[string]string{"delivery": kind, "nativeMessageId": nativeMessage}})
		})
	if errors.Is(err, agent.ErrChisoSteeringIdle) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	r.steering[inputID] = &steeringReceipt{generation: generation}
	return generation, nil
}
