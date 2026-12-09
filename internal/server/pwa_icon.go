package server

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
)

// Backdrop bowls and Plain's color-theme bowls share the generated brand family.
// The persisted appearance is authoritative for every browser and install.
var pwaBackdrops = []string{
	"none", "contours", "ridgeline", "botanical", "arcade", "orbits",
	"rainfall", "confetti", "dunes", "fan", "citylights", "petals",
	"geometry", "night-grid", "wayfarer", "skybound", "moon-keep",
}

// Bump this together with artworkRevision in web/src/lib/pwa-icon.ts when the
// raster artwork changes, so installed browsers request fresh icon bytes.
const pwaIconArtworkRevision = "4"

func validPwaArtworkRevision(revision string) bool {
	return revision == "1" || revision == "2" || revision == "3" || revision == pwaIconArtworkRevision
}

var pwaThemes = []string{
	"neutral", "mist", "linden", "iris", "coral", "lagoon", "pearl",
	"cobalt", "plum", "sage", "champagne", "rose", "tangerine",
}

func validPwaTheme(theme string) bool {
	for _, name := range pwaThemes {
		if theme == name {
			return true
		}
	}
	return false
}

func validPwaBackdrop(backdrop string) bool {
	for _, name := range pwaBackdrops {
		if backdrop == name {
			return true
		}
	}
	return false
}

func resolvedPwaBackdrop(backdrop string) string {
	if validPwaBackdrop(backdrop) {
		return backdrop
	}
	return "contours"
}

func (s *Server) selectedPwaAppearance() (string, string) {
	s.cfgMu.RLock()
	defer s.cfgMu.RUnlock()
	theme := s.cfg.Theme.App
	if !validPwaTheme(theme) {
		theme = "neutral"
	}
	return resolvedPwaBackdrop(s.cfg.Theme.Backdrop), theme
}

func pwaIconAssetPath(backdrop, theme, filename string) string {
	if backdrop == "none" {
		return fmt.Sprintf("pwa/themes/%s/%s", theme, filename)
	}
	return fmt.Sprintf("pwa/backdrops/%s/%s", backdrop, filename)
}

// The link's v= parameter prompts browser manifest reinspection. Historical
// versioned icon URLs remain available after a backdrop change.
func (s *Server) handlePWAManifest(w http.ResponseWriter, r *http.Request) {
	mount := "/"
	if raw := r.URL.Query().Get("mount"); raw != "" {
		target, err := url.Parse(raw)
		if err != nil || target.IsAbs() || target.Host != "" || target.RawQuery != "" || target.Fragment != "" || !strings.HasPrefix(target.Path, "/") || strings.HasPrefix(target.Path, "//") || !strings.HasSuffix(target.Path, "/") || strings.Contains(target.Path, "\\") || len(raw) > 1024 || (target.Path != "/" && path.Clean(target.Path)+"/" != target.Path) {
			http.Error(w, "Invalid app mount", http.StatusBadRequest)
			return
		}
		mount = target.EscapedPath()
	}
	backdrop, theme := s.selectedPwaAppearance()
	version := backdrop + "." + theme + "." + pwaIconArtworkRevision
	icons := []map[string]string{
		{"src": "pwa/icon-192.png?v=" + version, "sizes": "192x192", "type": "image/png", "purpose": "any"},
		{"src": "pwa/icon-512.png?v=" + version, "sizes": "512x512", "type": "image/png", "purpose": "any"},
		{"src": "pwa/icon-maskable-512.png?v=" + version, "sizes": "512x512", "type": "image/png", "purpose": "maskable"},
	}
	manifest := map[string]any{
		"name": "Chiso", "short_name": "Chiso",
		"description": "Your workspace for AI conversations, tasks, files and terminals.",
		"id":          mount, "start_url": ".", "scope": ".",
		"display": "standalone", "display_override": []string{"window-controls-overlay"},
		"orientation": "any", "background_color": "#1a1b26", "theme_color": "#1a1b26",
		"icons": icons,
	}
	w.Header().Set("Content-Type", "application/manifest+json")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_ = json.NewEncoder(w).Encode(manifest)
}

func (s *Server) handlePWAIcon(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/")
	switch name {
	case "favicon-32.png", "apple-touch-icon.png":
	case "pwa/icon-192.png":
		name = "icon-192.png"
	case "pwa/icon-512.png":
		name = "icon-512.png"
	case "pwa/icon-maskable-512.png":
		name = "icon-maskable-512.png"
	default:
		http.NotFound(w, r)
		return
	}
	backdrop, theme := s.selectedPwaAppearance()
	cacheControl := "no-store"
	if version := r.URL.Query().Get("v"); version != "" {
		parts := strings.Split(version, ".")
		if len(parts) > 3 || !validPwaBackdrop(parts[0]) {
			http.NotFound(w, r)
			return
		}
		backdrop = parts[0]
		// Older installed manifests encode only the backdrop. Keep their URLs
		// available with the canonical Lagoon bowl while new manifests include
		// the palette, so Plain can change without reusing immutable icon URLs.
		theme = "lagoon"
		if len(parts) == 2 && !validPwaArtworkRevision(parts[1]) {
			http.NotFound(w, r)
			return
		}
		if len(parts) == 3 {
			if !validPwaTheme(parts[1]) || !validPwaArtworkRevision(parts[2]) {
				http.NotFound(w, r)
				return
			}
			theme = parts[1]
		}
		cacheControl = "public, max-age=31536000, immutable"
	}
	if s.pwaStaticFS == nil {
		http.Error(w, "app icon assets unavailable", http.StatusServiceUnavailable)
		return
	}
	data, err := fs.ReadFile(s.pwaStaticFS, pwaIconAssetPath(backdrop, theme, name))
	if err != nil {
		http.Error(w, "app icon assets unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = w.Write(data)
}
