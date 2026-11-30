package projectmemory

import (
	"bytes"
	"errors"
	"io/fs"
	"maps"
	"slices"
	"strconv"
	"strings"
	"testing/fstest"
	"unicode/utf8"
)

// CaptureSettings is an immutable project policy snapshot once saved.
type CaptureSettings struct {
	Enabled      bool   `json:"enabled"`
	Lens         string `json:"lens"`
	Revision     uint64 `json:"revision"`
	EnabledSince uint64 `json:"-"`
}

const capturePolicyBundle = "capture-policy"

const StarterLens = `# Purpose

Keep project knowledge that can be supported by a completed session or verified Work outcome.

## Keep

- verified
- decision
- contract
- recovery

## Skip

- speculation
- unverified
- credential

## Questions

What did we decide and what evidence supports it?

## Page type

- finding
`

// ReservedBundle identifies policy data managed through the capture settings API.
func ReservedBundle(bundle string) bool { return bundle == capturePolicyBundle }

// ReadCaptureSettings loads the current policy when requested is zero.
func (store Store) ReadCaptureSettings(project string, requested uint64) (CaptureSettings, error) {
	snapshot, revision, err := store.Read(project, capturePolicyBundle, requested)
	if requested == 0 && errors.Is(err, fs.ErrNotExist) {
		return CaptureSettings{Lens: StarterLens}, nil
	}
	if err != nil {
		return CaptureSettings{}, err
	}
	var settings CaptureSettings
	settings.Revision = revision
	err = snapshot.WriteFiles(func(name string, data []byte) error {
		switch name {
		case "lens.md":
			settings.Lens = string(data)
		case "capture.md":
			settings.Enabled = bytes.Equal(data, []byte("enabled\n"))
		case "enabled-since.md":
			var err error
			settings.EnabledSince, err = strconv.ParseUint(strings.TrimSpace(string(data)), 10, 64)
			return err
		}
		return nil
	})
	return settings, err
}

func (settings CaptureSettings) Validate() error {
	if !utf8.ValidString(settings.Lens) || strings.ContainsRune(settings.Lens, 0) ||
		len(settings.Lens) > 32<<10 || strings.TrimSpace(settings.Lens) == "" {
		return errors.New("lens must be nonempty UTF-8 text up to 32 KiB")
	}
	_, err := parseDocument([]byte(settings.Lens))
	return err
}

func (store Store) SaveCaptureSettings(project string, settings CaptureSettings) (CaptureSettings, error) {
	if err := settings.Validate(); err != nil {
		return CaptureSettings{}, err
	}
	previous, err := store.ReadCaptureSettings(project, 0)
	if err != nil {
		return CaptureSettings{}, err
	}
	if previous.Revision != settings.Revision {
		return CaptureSettings{}, ErrConflict
	}
	settings.EnabledSince = 0
	mode := "disabled\n"
	if settings.Enabled {
		mode = "enabled\n"
		if previous.Enabled {
			settings.EnabledSince = previous.EnabledSince
		} else {
			settings.EnabledSince = settings.Revision + 1
		}
	}
	snapshot, err := ReadFolder(fstest.MapFS{
		"index.md":         {Data: []byte("---\nokf_version: '0.3'\n---\n# Capture policy\n")},
		"lens.md":          {Data: []byte(settings.Lens)},
		"capture.md":       {Data: []byte(mode)},
		"enabled-since.md": {Data: []byte(strconv.FormatUint(settings.EnabledSince, 10))},
	})
	if err != nil {
		return CaptureSettings{}, err
	}
	settings.Revision, err = store.Save(project, capturePolicyBundle, settings.Revision, snapshot)
	return settings, err
}

// Select applies the Markdown lens to observed lines. Keep and Skip contain
// literal phrases, one per list item. Skip wins when both match.
func (settings CaptureSettings) Select(source CaptureSource) (string, []Excerpt) {
	var section, pageType string
	var keep, skip []string
	for _, line := range strings.Split(settings.Lens, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "#") {
			section = strings.ToLower(strings.TrimSpace(strings.TrimLeft(line, "#")))
			continue
		}
		phrase, item := strings.CutPrefix(line, "- ")
		if !item {
			continue
		}
		phrase = strings.ToLower(strings.TrimSpace(phrase))
		if phrase == "" {
			continue
		}
		switch section {
		case "keep":
			keep = append(keep, phrase)
		case "skip":
			skip = append(skip, phrase)
		case "page type":
			if pageType == "" && ValidIdentity(phrase) {
				pageType = phrase
			}
		}
	}
	if pageType == "" {
		pageType = "finding"
	}
	var excerpts []Excerpt
	for _, id := range slices.Sorted(maps.Keys(source.Evidence)) {
		observed := source.Evidence[id]
		if !SafeEvidence(observed) {
			continue
		}
		for _, line := range strings.Split(observed, "\n") {
			line = strings.TrimSpace(line)
			lower := strings.ToLower(line)
			if len(line) > 4000 || !matchesLensPhrase(lower, keep) || matchesLensPhrase(lower, skip) {
				continue
			}
			excerpts = append(excerpts, Excerpt{EventID: id, Quote: line})
			if len(excerpts) == 12 {
				return pageType, excerpts
			}
		}
	}
	return pageType, excerpts
}

func matchesLensPhrase(text string, phrases []string) bool {
	return slices.ContainsFunc(phrases, func(phrase string) bool {
		return strings.Contains(text, phrase)
	})
}
