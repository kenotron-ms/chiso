package projectmemory

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing/fstest"
	"time"
	"unicode/utf8"
)

// CaptureSettings is an immutable project policy snapshot once saved.
type CaptureSettings struct {
	Automatic     bool      `json:"automatic,omitempty"`
	TargetBundle  string    `json:"-"`
	Enabled       bool      `json:"enabled"`
	Processor     string    `json:"processor,omitempty"`
	LearningModel string    `json:"learningModel,omitempty"`
	EnabledAt     time.Time `json:"-"`
	Lens          string    `json:"lens"`
	LensSpec      *LensSpec `json:"lensSpec,omitempty"`
	Revision      uint64    `json:"revision"`
	EnabledSince  uint64    `json:"-"`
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
func ReservedBundle(bundle string) bool {
	return bundle == capturePolicyBundle || bundle == lensCatalogBundle || bundle == connectionsBundle
}

// ReadCaptureSettings loads the current policy when requested is zero.
func (store Store) ReadCaptureSettings(project string, requested uint64) (CaptureSettings, error) {
	snapshot, revision, err := store.Read(project, capturePolicyBundle, requested)
	if requested == 0 && errors.Is(err, fs.ErrNotExist) {
		preset, _ := LensPreset("project-handbook")
		return CaptureSettings{Lens: preset.Markdown(), LensSpec: &preset}, nil
	}
	if err != nil {
		return CaptureSettings{}, err
	}
	var settings CaptureSettings
	settings.Revision = revision
	err = snapshot.WriteFiles(func(name string, data []byte) error {
		switch name {
		case "enabled-at.md":
			_ = settings.EnabledAt.UnmarshalText(bytes.TrimSpace(data))
		case "lens.md":
			settings.Lens = string(data)
		case "lens-spec.md":
			if len(data) > 0 {
				return json.Unmarshal(data, &settings.LensSpec)
			}
		case "processor.md":
			settings.Processor = strings.TrimSpace(string(data))
		case "learning-model.md":
			settings.LearningModel = strings.TrimSpace(string(data))
		case "participation.md":
			settings.Automatic = bytes.Equal(data, []byte("automatic\n"))
		case "capture.md":
			settings.Enabled = bytes.Equal(data, []byte("enabled\n"))
		case "enabled-since.md":
			var err error
			settings.EnabledSince, err = strconv.ParseUint(strings.TrimSpace(string(data)), 10, 64)
			return err
		}
		return nil
	})
	// Older capture policies recorded the enable revision before they recorded
	// its timestamp. Retain that original opt-in boundary when adding a model.
	if err == nil && settings.Enabled && settings.EnabledAt.IsZero() && settings.EnabledSince != 0 {
		if directory, pathErr := store.directory(project, capturePolicyBundle); pathErr == nil {
			if info, statErr := os.Stat(revisionPath(directory, settings.EnabledSince)); statErr == nil {
				settings.EnabledAt = info.ModTime().UTC()
			}
		}
	}
	return settings, err
}

func (settings CaptureSettings) Validate() error {
	if settings.LensSpec != nil {
		if err := settings.LensSpec.Validate(); err != nil {
			return err
		}
	}
	if settings.Processor != "" && settings.Processor != "default" {
		return errors.New("select the default AI processor")
	}
	if len(settings.LearningModel) > 120 || strings.ContainsAny(settings.LearningModel, "\r\n\x00") {
		return errors.New("invalid learning model")
	}
	if !utf8.ValidString(settings.Lens) || strings.ContainsRune(settings.Lens, 0) ||
		len(settings.Lens) > 32<<10 || strings.TrimSpace(settings.Lens) == "" {
		return errors.New("lens must be nonempty UTF-8 text up to 32 KiB")
	}
	_, err := parseDocument([]byte(settings.Lens))
	return err
}

func (store Store) SaveCaptureSettings(project string, settings CaptureSettings) (CaptureSettings, error) {
	if settings.LensSpec != nil {
		// Built-ins are immutable. A tailored definition gets a custom ID.
		if preset, ok := LensPreset(settings.LensSpec.ID); ok {
			settings.LensSpec = &preset
		}
		settings.Lens = settings.LensSpec.Markdown()
	}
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
	settings.EnabledAt = previous.EnabledAt
	mode := "disabled\n"
	if settings.Enabled {
		mode = "enabled\n"
		if !previous.Enabled || settings.EnabledAt.IsZero() || previous.Processor != settings.Processor || settings.Automatic && !previous.Automatic {
			settings.EnabledAt = time.Now().UTC()
		}
		if previous.Enabled && previous.Processor == settings.Processor && (!settings.Automatic || previous.Automatic) {
			settings.EnabledSince = previous.EnabledSince
		} else {
			settings.EnabledSince = settings.Revision + 1
		}
	}
	specData := []byte{}
	if settings.LensSpec != nil {
		specData, err = json.Marshal(settings.LensSpec)
		if err != nil {
			return CaptureSettings{}, err
		}
	}
	participation := []byte{}
	if settings.Automatic {
		participation = []byte("automatic\n")
	}
	snapshot, err := ReadFolder(fstest.MapFS{
		"participation.md":  {Data: participation},
		"lens-spec.md":      {Data: specData},
		"enabled-at.md":     {Data: []byte(settings.EnabledAt.Format(time.RFC3339Nano))},
		"index.md":          {Data: []byte("---\nokf_version: '0.3'\n---\n# Capture policy\n")},
		"lens.md":           {Data: []byte(settings.Lens)},
		"learning-model.md": {Data: []byte(settings.LearningModel)},
		"processor.md":      {Data: []byte(settings.Processor)},
		"capture.md":        {Data: []byte(mode)},
		"enabled-since.md":  {Data: []byte(strconv.FormatUint(settings.EnabledSince, 10))},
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
