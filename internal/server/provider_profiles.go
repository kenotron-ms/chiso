package server

import (
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	crush "github.com/charmbracelet/crush/chisoembedded"
	"github.com/kenotron-ms/chiso/internal/atomicfile"
	"github.com/kenotron-ms/chiso/internal/crushchat"
)

var modelIDPattern = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9._:+/@-]{0,254}$`)

func normalizeProfile(p *crushchat.Profile, key string) string {
	p.Name = strings.TrimSpace(p.Name)
	if len(p.Name) == 0 || len(p.Name) > 100 || strings.ContainsAny(p.Name, "\r\n\x00$`{}") {
		return "Enter a connection name"
	}
	if strings.ContainsAny(key, "\x00\r\n") {
		return "Invalid key"
	}
	if p.Protocol == "subscription" {
		if crush.SubscriptionProviders()[p.Provider] == "" || key != "" || p.BaseURL != "" || len(p.Models) > 0 {
			return "Invalid subscription"
		}
		return ""
	}
	if p.Provider != "custom" {
		if key == "" {
			return "Enter an API key"
		}
		endpoint, protocol, models := crush.ProfileDefaults(p.Provider)
		if endpoint == "" {
			return "Choose a compatible provider"
		}
		p.BaseURL, p.Protocol = endpoint, protocol
		if len(p.Models) == 0 {
			p.Models = models
		}
	}
	if !slices.Contains([]string{"responses", "completions", "messages"}, p.Protocol) {
		return "Choose an API format"
	}
	p.BaseURL = strings.TrimRight(strings.TrimSpace(p.BaseURL), "/")
	switch p.Protocol {
	case "messages":
		p.BaseURL = strings.TrimSuffix(strings.TrimSuffix(p.BaseURL, "/messages"), "/v1")
	case "completions":
		p.BaseURL = strings.TrimSuffix(p.BaseURL, "/chat/completions")
	case "responses":
		p.BaseURL = strings.TrimSuffix(p.BaseURL, "/responses")
	}
	u, err := url.Parse(p.BaseURL)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.ContainsAny(p.BaseURL, "$\r\n\t `{}\\?#") || u.Scheme != "http" && u.Scheme != "https" {
		return "Enter an HTTP or HTTPS base URL"
	}
	if len(p.Models) == 0 || len(p.Models) > 512 {
		return "Enter model IDs"
	}
	for i, id := range p.Models {
		if !modelIDPattern.MatchString(id) || slices.Contains(p.Models[:i], id) {
			return "Check model IDs"
		}
	}
	return ""
}
func (s *Server) handleProviderProfiles(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !s.connectionRequestMutation(w, r) {
		return
	}
	root := s.sdkChats.dir
	sharedProviderMu.Lock()
	defer sharedProviderMu.Unlock()
	list, err := crushchat.ReadProfiles(root)
	if err != nil {
		writeAIError(w, 500, "Could not read connections")
		return
	}
	var p crushchat.Profile
	remove := r.Method == http.MethodDelete
	if remove {
		i := slices.IndexFunc(list, func(v crushchat.Profile) bool { return v.ID == r.PathValue("profile") })
		if i < 0 {
			writeAIError(w, 404, "Unknown connection")
			return
		}
		p = list[i]
		if p.Protocol == "subscription" {
			status, err := s.providerAuth.snapshotProfile(p.ID, p.Provider, p.Account(root))
			if err != nil || status.SignedIn || !slices.Contains([]string{"disconnected", "cancelled", "expired", "failed"}, status.State) {
				writeAIError(w, 409, "Disconnect first")
				return
			}
		}
		list = slices.Delete(list, i, i+1)
	} else {
		var req struct {
			crushchat.Profile
			APIKey string `json:"apiKey"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 65536)).Decode(&req) != nil {
			writeAIError(w, 400, "Invalid connection")
			return
		}
		p = req.Profile
		p.ID = "chiso-" + sdkID()
		key := strings.TrimSpace(req.APIKey)
		if msg := normalizeProfile(&p, key); msg != "" {
			writeAIError(w, 400, msg)
			return
		}
		for _, old := range list {
			if strings.EqualFold(old.Name, p.Name) {
				writeAIError(w, 409, "Choose a different name")
				return
			}
		}
		if p.Protocol == "subscription" && os.MkdirAll(filepath.Dir(p.Account(root)), 0700) != nil {
			writeAIError(w, 500, "Could not prepare sign-in")
			return
		}
		if key != "" && p.Key(root).Save(key) != nil {
			writeAIError(w, 500, "Could not store key")
			return
		}
		list = append(list, p)
	}
	data, _ := json.Marshal(list)
	if os.MkdirAll(root, 0700) != nil || atomicfile.Write(filepath.Join(root, "provider-profiles.json"), data, 0600) != nil {
		if !remove {
			_ = p.Key(root).Clear()
		}
		writeAIError(w, 500, "Could not save connections")
		return
	}
	if remove {
		if err := p.Key(root).Clear(); err != nil {
			writeAIError(w, 500, "Could not clear key")
			return
		}
	}
	s.sdkChats.reads.invalidate()
	writeAIJSON(w, 200, map[string]string{"id": p.ID})
}
