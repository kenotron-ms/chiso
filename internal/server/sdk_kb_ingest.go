package server

import (
	"crypto/sha256"
	"fmt"
	"net/url"
	"strconv"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

// Source ingestion uses the same bounded learner and atomic receipt as chat
// learning. Its key changes only when source content or the lens changes.
func (h *sdkChatHost) captureConnectedSources() {
	h.mu.Lock()
	projects := make([]string, 0, len(h.projects))
	for id := range h.projects {
		if h.memoryPolicies[id].Enabled {
			projects = append(projects, id)
		}
	}
	h.mu.Unlock()
	for _, project := range projects {
		if h.goalDispatch.ctx.Err() != nil {
			return
		}
		store := h.memoryStore()
		connections, _, err := store.Connections(project)
		if err != nil {
			continue
		}
		for _, row := range connections {
			if h.goalDispatch.ctx.Err() != nil {
				return
			}
			if row.Disconnected || row.Storage == "" || row.Start == 0 || row.ObservedAt.IsZero() {
				continue
			}
			source := row.ImportSource()
			policy, err := store.ReadCaptureSettings(project, 0)
			if err != nil || !policy.Enabled {
				continue
			}
			// Consult the archive directory, not every document, on each polling
			// pass. A committed import never causes another paid request.
			processed, err := store.SourceIndexed(project, row)
			if err != nil || processed {
				continue
			}
			snapshot, _, err := store.Read(project, row.ID, row.Start)
			if err != nil {
				continue
			}
			source.Evidence = map[string]string{}
			source.SourceCitations = map[string]string{}
			remaining := 96 << 10
			_ = snapshot.WriteFiles(func(name string, data []byte) error {
				if _, ok := snapshot.Page(name); !ok {
					return nil
				}
				if len(source.Evidence) == 64 || len(data) > remaining {
					source.Truncated = true
					return nil
				}
				if !projectmemory.SafeEvidence(string(data)) {
					return nil
				}
				key := fmt.Sprintf("%x", sha256.Sum256([]byte(name)))
				source.Evidence[key] = string(data)
				source.NewEvidenceIDs = append(source.NewEvidenceIDs, key)
				source.SourceCitations[key] = "/api/sdk-projects/" + project + "/memory/" + row.ID + "?" + url.Values{"revision": {strconv.FormatUint(row.Start, 10)}, "page": {name}}.Encode()
				remaining -= len(data)
				return nil
			})
			if len(source.Evidence) == 0 {
				continue
			}
			stamp := &sdkMemoryCapture{ProjectID: project, LensRevision: policy.Revision, SourceID: source.CompletionID, AdmittedAt: row.ObservedAt}
			h.publishCapturedToBundle(stamp, source)
		}
	}
}
