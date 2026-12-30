// internal/server/update_handler.go
package server

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/githubapi"
	"github.com/kenotron-ms/chiso/internal/update"
)

// The /api/update/* family lets the owner upgrade chiso from the browser.
// Both routes are protected by AuthMiddleware at mux registration, exactly
// like the config and AI routes: applying an update rewrites the binary this
// process is running from, so it is an owner-only operation.

func writeUpdateJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v) //nolint:errcheck
}

func writeUpdateError(w http.ResponseWriter, code int, reason string) {
	writeUpdateJSON(w, code, map[string]any{"error": reason})
}

// handleUpdateStatus reports whether an update exists and whether this build
// can install it. update.Check never fails: a release-check error surfaces in
// the payload's error field rather than as a 500.
//
// AuthMiddleware protects this route at mux registration.
func (s *Server) handleUpdateStatus(w http.ResponseWriter, r *http.Request) {
	st, _ := s.checkUpdate(r.Context(), false)
	writeUpdateJSON(w, http.StatusOK, st)
}

func (s *Server) handleUpdateCheck(w http.ResponseWriter, r *http.Request) {
	st, _ := s.checkUpdate(r.Context(), true)
	writeUpdateJSON(w, http.StatusOK, st)
}

func (s *Server) checkUpdate(ctx context.Context, force bool) (update.Status, *update.Release) {
	return update.CheckForServerWithLookup(ctx, s.version, s.noAuth, func(ctx context.Context) (*update.Release, error) { return s.updateRelease(ctx, force) })
}

func (s *Server) updateRelease(ctx context.Context, force bool) (*update.Release, error) {
	if binary, err := githubDiscoveryBinary(); err == nil {
		ctx = githubapi.WithCLI(ctx, binary, githubEnvironment())
	}
	// An explicitly enabled Connections account wins over inherited tokens.
	if _, err := os.Stat(s.connections.markerPath); os.IsNotExist(err) && update.EnvironmentToken() != "" {
		return update.LatestReleaseWithToken(ctx, "", force)
	}
	token, account, err := inboxCredentials(ctx, "")
	if err != nil {
		// gh is signed out, unavailable or its selected credential is invalid.
		// The user's public fallback policy is enforced by the shared hourly gate.
		token = ""
		account = "anonymous"
	}
	return update.LatestReleaseWithCredentials(ctx, token, account, force)
}

// Native updater discovery goes through the same credential/cache/rate boundary
// as browser checks. Only public metadata leaves the host; never credentials.
func (s *Server) handleUpdateMetadata(w http.ResponseWriter, r *http.Request) {
	release, err := s.updateRelease(r.Context(), true)
	if err != nil {
		writeUpdateError(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	assets := make([]map[string]string, 0, len(release.Assets))
	for name, url := range release.Assets {
		assets = append(assets, map[string]string{"name": name, "browser_download_url": url})
	}
	writeUpdateJSON(w, http.StatusOK, map[string]any{"tag_name": release.Tag, "assets": assets})
}

// handleUpdateApply downloads, verifies, and installs the latest release, then
// restarts the process so the new binary takes effect.
//
// The 200 is written and flushed BEFORE the restart is scheduled: once the
// process is replaced the connection dies, so the client would otherwise never
// learn whether the update succeeded.
//
// AuthMiddleware protects this route at mux registration.
func (s *Server) handleUpdateApply(w http.ResponseWriter, r *http.Request) {
	// Claim the update slot first so two concurrent clients cannot both reach
	// the binary rewrite.
	if !s.updating.CompareAndSwap(false, true) {
		writeUpdateError(w, http.StatusConflict, "an update is already in progress")
		return
	}
	// Released on every failure path. On success the flag deliberately stays
	// set: the process is about to be replaced and must not start a second
	// update in the window before that happens.
	applied := false
	defer func() {
		if !applied {
			s.updating.Store(false)
		}
	}()

	// Check hands back the release it resolved, so the install below reuses
	// that exact release instead of fetching it again.
	st, rel := s.checkUpdate(r.Context(), false)
	if !st.CanUpdate {
		reason := st.Reason
		if reason == "" {
			reason = st.Error
		}
		if reason == "" {
			reason = "already up to date"
		}
		writeUpdateError(w, http.StatusConflict, reason)
		return
	}
	if rel == nil {
		// Unreachable while Check keeps its contract (CanUpdate implies a
		// resolved release). Guarded anyway: a nil deref here would take the
		// whole server down rather than fail one request.
		log.Printf("update_handler: CanUpdate with no resolved release")
		writeUpdateError(w, http.StatusInternalServerError, "could not resolve the latest release")
		return
	}

	version := strings.TrimPrefix(rel.Tag, "v")
	var executable string
	var err error
	if st.Method == update.MethodHomebrew {
		// Finish the requested upgrade even if the browser disconnects.
		executable, version, err = update.UpgradeHomebrew(context.WithoutCancel(r.Context()), rel.Tag)
	} else {
		err = update.Apply(r.Context(), rel)
	}
	if err != nil {
		// The wrapped message (asset name, checksum digests, paths) is safe to
		// return here: this surface is owner-only and auth-protected, and the
		// detail is what makes a failed update diagnosable.
		log.Printf("update_handler: apply %s: %v", rel.Tag, err)
		writeUpdateError(w, http.StatusInternalServerError, err.Error())
		return
	}

	applied = true
	// The replacement server may find these turns uncertain after the old
	// sidecar exits. Only this successful update marks them for auto-continue.
	s.sdkChats.markUpdateRecovery()

	// Probe the daemon HERE, not inside Restart: the 200 below is written and
	// flushed before the restart is even scheduled, so this is the only moment
	// at which the client can be told what is about to happen to sessiond (and
	// therefore to its panes). The same value is handed to Restart so the
	// browser's answer and the actual behavior cannot diverge.
	restore := update.CheckRestoreCapability()

	writeUpdateJSON(w, http.StatusOK, map[string]any{
		"status":          "ok",
		"version":         version,
		"sessiondRestart": restore.OK,
		"sessiondReason":  restore.Reason,
	})
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}

	// Restart out of band, after a short grace period, so the response above
	// actually reaches the browser before this process goes away.
	go func() {
		time.Sleep(500 * time.Millisecond)
		// A turn may have started during the response grace period.
		s.sdkChats.markUpdateRecovery()
		if err := update.RestartWithExecutable(restore, executable); err != nil {
			s.sdkChats.clearUpdateRecovery()
			s.updating.Store(false)
			log.Printf("update_handler: restart after update: %v", err)
		}
	}()
}
