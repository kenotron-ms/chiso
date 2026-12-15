package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

var resolveRepositoryName = regexp.MustCompile(`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`)

type resolveRepositoryAccess struct {
	Repository  string            `json:"repository"`
	BaseRef     string            `json:"base_ref"`
	BaseSHA     string            `json:"base_sha"`
	HeadRef     string            `json:"head_ref"`
	Route       string            `json:"route"`
	Permissions map[string]string `json:"permissions"`
}

// This is a request for service validation, never a claim about installed App
// grants. Only explicit source/ref/SHA evidence can supply its default read scope.
func prepareResolveRepositoryAccess(inputs, envelope map[string]any, source sdkWorkResolveSource, operationID string, allowed []string, supply bool) error {
	repository := stringValue(inputs["repo_url"])
	if repository == "" {
		// Archive upload validation stays on its existing receipt path. Pinned
		// workspace access remains caller-supplied, rather than deriving grants.
		return nil
	}
	name, err := resolveGitHubRepository(repository)
	if err != nil {
		return err
	}
	sourceName, err := resolveGitHubRepository(source.Repository)
	if err != nil || !strings.EqualFold(sourceName, name) || !resolveSourceRevision.MatchString(source.Revision) {
		return fmt.Errorf("repository must match the pinned source")
	}
	if stringValue(inputs["repo_archive"]) != "" || stringValue(inputs["workspace"]) != "" {
		return fmt.Errorf("select one source path")
	}
	access, singular := envelope["repository_access"]
	singular = singular && access != nil
	accesses, plural := envelope["repository_accesses"]
	plural = plural && accesses != nil
	if singular && plural {
		return fmt.Errorf("select one repository access request")
	}
	if !singular && !plural {
		if !supply || !resolveRepositoryRef(source.BaseRef) {
			return fmt.Errorf("explicit repository base ref and access required")
		}
		// A distinct branch is required by the canonical request even for
		// handback analysis. It confers no write or publication authority.
		access = resolveRepositoryAccess{Repository: name, BaseRef: source.BaseRef, BaseSHA: source.Revision,
			HeadRef: "resolve/" + operationID, Route: "platform", Permissions: map[string]string{"contents": "read"}}
		envelope["repository_access"] = access
		singular = true
	}
	var requests []resolveRepositoryAccess
	value := accesses
	if singular {
		value = []any{access}
	}
	body, err := json.Marshal(value)
	if err != nil {
		return fmt.Errorf("invalid repository access request")
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&requests) != nil || len(requests) != 1 {
		return fmt.Errorf("select access for the source repository")
	}
	request := requests[0]
	if !strings.EqualFold(request.Repository, name) || request.BaseSHA != source.Revision || source.BaseRef != "" && request.BaseRef != source.BaseRef {
		return fmt.Errorf("repository access must match the pinned source")
	}
	if !resolveRepositoryRef(request.BaseRef) || !resolveRepositoryRef(request.HeadRef) || request.BaseRef == request.HeadRef || !slices.Contains([]string{"platform", "actor"}, request.Route) {
		return fmt.Errorf("explicit repository refs and route required")
	}
	if len(request.Permissions) == 0 || len(request.Permissions) > 20 || !slices.Contains([]string{"read", "write"}, request.Permissions["contents"]) {
		return fmt.Errorf("explicit repository contents permission required")
	}
	for permission, level := range request.Permissions {
		if strings.TrimSpace(permission) == "" || !slices.Contains([]string{"read", "write"}, level) {
			return fmt.Errorf("invalid repository permission request")
		}
		if level == "write" && !slices.Contains(allowed, "publish") {
			return fmt.Errorf("repository write requires publication scope")
		}
	}
	if !slices.Contains(allowed, "publish") && stringValue(inputs["delivery_mode"]) != "handback" {
		return fmt.Errorf("select handback for read-only repository Work")
	}
	// The canonical client currently requires singular access for repo_url.
	// Preserve a supplied plural envelope by refusing it before freeze rather
	// than silently changing its representation or falling back at create.
	if plural {
		return fmt.Errorf("repo_url requires repository_access")
	}
	return nil
}

func resolveGitHubRepository(value string) (string, error) {
	name := value
	if strings.Contains(value, "://") {
		u, err := url.Parse(value)
		if err != nil || u.Scheme != "https" || !strings.EqualFold(u.Host, "github.com") || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
			return "", fmt.Errorf("explicit GitHub repository required")
		}
		name = strings.TrimPrefix(u.Path, "/")
	}
	name = strings.TrimSuffix(name, ".git")
	if len(name) > 200 || !resolveRepositoryName.MatchString(name) || strings.Contains(name, "..") {
		return "", fmt.Errorf("explicit GitHub repository required")
	}
	return name, nil
}

func resolveRepositoryRef(value string) bool {
	if value == "" || len(value) > 200 || value == "@" || strings.HasPrefix(value, "-") || strings.HasPrefix(value, "/") || strings.HasSuffix(value, "/") || strings.HasSuffix(value, ".") || strings.Contains(value, "..") || strings.Contains(value, "@{") || strings.Contains(value, "//") {
		return false
	}
	for _, c := range value {
		if c < 33 || c == 127 || strings.ContainsRune("~^:?*[\\", c) {
			return false
		}
	}
	for _, part := range strings.Split(value, "/") {
		if strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return false
		}
	}
	return true
}
