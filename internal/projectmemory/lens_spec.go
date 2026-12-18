package projectmemory

import (
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

// LensSpec is KB configuration, never a source document or executable hook.
// Its enclosing capture-policy revision versions each custom definition.
type LensSpec struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Purpose      string   `json:"purpose"`
	Audience     string   `json:"audience"`
	Keep         []string `json:"keep"`
	Skip         []string `json:"skip"`
	PageTypes    []string `json:"pageTypes"`
	UpdateRules  []string `json:"updateRules"`
	ParentPreset string   `json:"parentPreset,omitempty"`
}

// LensPresets returns fresh values so callers cannot mutate built-in policy.
func LensPresets() []LensSpec {
	return []LensSpec{
		{
			ID: "worldbuilding", Name: "Worldbuilding", Purpose: "Build a linked world bible from the author’s decisions.", Audience: "Authors and collaborators",
			Keep:      []string{"Confirmed canon, names, aliases, motivations, conflicts, alliances and kinship", "Where places sit within regions, routes, travel constraints and landmarks", "Events, causes, consequences and how people, factions and locations change over time", "Rules of magic, science and society, including costs, limits and exceptions"},
			Skip:      []string{"Unaccepted suggestions, rejected alternatives and guesses presented as canon", "Empty template fields, invented dates, redundant pages and incidental chat"},
			PageTypes: []string{"Characters and relationships", "Regions and places", "Factions and cultures", "Timeline and story arcs", "World rules and artifacts", "Open questions and ideas", "Real-world references"},
			UpdateRules: []string{
				"Use only the fields that help. Start small with a useful summary, then expand recurring topics. Keep a stable page per subject and record aliases.",
				"Link related existing pages in both directions when supported by new evidence. Label the relationship. For missing entries keep a plain name until a page exists.",
				"Distinguish author-confirmed facts, in-world beliefs, secrets and who knows them. Keep tentative ideas separate and turn meaningful gaps into optional questions without inventing answers.",
				"Order events by in-world time when known. Distinguish an author correction from an in-world change. Update affected pages and summaries together and surface unresolved conflicts.",
				"Keep researched real-world analogues and citations separate from fictional canon. The author decides how the world differs.",
			},
		},
		{ID: "reference", Name: "Reference", Purpose: "Explain exact definitions, interfaces, limits and versioned examples.", Audience: "People and agents looking up precise behavior", Keep: []string{"Definitions, API contracts and exceptions", "Version-specific behavior and supported examples"}, Skip: []string{"Unverified assumptions"}, PageTypes: []string{"Reference entries", "Glossary", "Examples"}},
		{ID: "code-map", Name: "Code map", Purpose: "Locate components, entry points and their relationships in a codebase.", Audience: "Contributors and coding agents", Keep: []string{"Revision-linked implementation paths", "Component boundaries and execution flow"}, Skip: []string{"Invented code paths"}, PageTypes: []string{"Components", "Entry points", "Relationships"}},
		{ID: "project-handbook", Name: "Project handbook", Purpose: "Build a practical handbook of current project knowledge and working agreements.", Audience: "People and agents working on this project", Keep: []string{"Explicit human working preferences and corrections", "Verified project facts, important decisions and unresolved questions", "Evidence from successful and failed Work"}, Skip: []string{"Mechanical acknowledgements and illustrative examples"}, PageTypes: []string{"Overview", "Working agreements", "Decisions", "Lessons", "Glossary"}},
		{ID: "research-evidence", Name: "Research and evidence", Purpose: "Synthesize findings while keeping evidence, disagreements and uncertainty visible.", Audience: "Researchers and people assessing claims", Keep: []string{"Findings, claims and supporting sources", "Source quality, conflicting evidence and limitations", "Open questions and validation needs"}, Skip: []string{"Unsupported conclusions presented as facts"}, PageTypes: []string{"Topic syntheses", "Evidence notes", "Comparisons", "Open questions"}},
		{ID: "decisions-tradeoffs", Name: "Decisions and tradeoffs", Purpose: "Explain why decisions were made and when they should be revisited.", Audience: "Maintainers and future decision makers", Keep: []string{"Decision context, alternatives and constraints", "Rationale, consequences and verification", "Explicit supersession and changed assumptions"}, Skip: []string{"Unchosen suggestions presented as decisions"}, PageTypes: []string{"Decision records", "Decision index", "Constraints"}},
		{ID: "howtos-runbooks", Name: "How-tos and runbooks", Purpose: "Make repeatable tasks and recovery steps easy to follow and verify.", Audience: "People carrying out or supporting the work", Keep: []string{"Prerequisites and observed working steps", "Verification, expected results and limitations", "Known failures and successful recovery"}, Skip: []string{"Untested commands described as proven procedures"}, PageTypes: []string{"Procedures", "Reference", "Troubleshooting"}},
		{ID: "lessons-postmortems", Name: "Lessons and postmortems", Purpose: "Turn successful and failed outcomes into evidence-backed improvements.", Audience: "Teams improving how they work", Keep: []string{"Observed outcomes and contributing causes", "What worked, what failed and recovery attempts", "Preventive changes and recurring patterns"}, Skip: []string{"Blame or causal claims without evidence"}, PageTypes: []string{"Lessons", "Failure and recovery records", "Recurring patterns"}},
		{ID: "product-insights", Name: "Product and customer insights", Purpose: "Connect customer observations and feedback to validated product needs.", Audience: "Product, design and engineering teams", Keep: []string{"User needs, observations and direct feedback", "Evidence-linked themes and requirements", "Validation results and open assumptions"}, Skip: []string{"Invented user quotes or unvalidated demand claims"}, PageTypes: []string{"Insight notes", "Requirements", "Opportunities", "Validation"}},
		{ID: "learning-onboarding", Name: "Learning and onboarding", Purpose: "Help newcomers build understanding and find reliable answers.", Audience: "New contributors and learners", Keep: []string{"Core concepts, prerequisites and explanations", "Verified examples and common questions", "Useful terminology and learning sequences"}, Skip: []string{"Examples mistaken for actual project decisions"}, PageTypes: []string{"Learning paths", "Concepts", "FAQ", "Glossary"}},
	}
}

func LensPreset(id string) (LensSpec, bool) {
	for _, preset := range LensPresets() {
		if preset.ID == id {
			return preset, true
		}
	}
	return LensSpec{}, false
}

func (spec LensSpec) Validate() error {
	if !ValidIdentity(spec.ID) || len(spec.ID) > 80 || strings.TrimSpace(spec.Name) == "" || len(spec.Name) > 120 || strings.TrimSpace(spec.Purpose) == "" || len(spec.Purpose) > 2000 || len(spec.Audience) > 1000 {
		return errors.New("provide a lens ID, name, purpose and bounded audience")
	}
	if spec.ParentPreset != "" {
		if _, ok := LensPreset(spec.ParentPreset); !ok {
			return errors.New("unknown parent preset")
		}
	}
	if len(spec.Keep) == 0 || len(spec.PageTypes) == 0 {
		return errors.New("a lens needs retention criteria and page types")
	}
	text := spec.Name + spec.Purpose + spec.Audience
	for _, group := range [][]string{spec.Keep, spec.Skip, spec.PageTypes, spec.UpdateRules} {
		if len(group) > 16 {
			return errors.New("a lens section can have at most 16 entries")
		}
		for _, entry := range group {
			if strings.TrimSpace(entry) == "" || len(entry) > 1000 {
				return errors.New("lens entries must be nonempty and at most 1000 bytes")
			}
			text += entry
		}
	}
	if !utf8.ValidString(text) || strings.ContainsRune(text, 0) || len(text) > 24<<10 {
		return errors.New("lens definition must be bounded UTF-8 text")
	}
	return nil
}

func (spec LensSpec) Markdown() string {
	var out strings.Builder
	fmt.Fprintf(&out, "# %s\n\n## Purpose\n\n%s\n\n## Audience\n\n%s\n", spec.Name, spec.Purpose, spec.Audience)
	for _, group := range []struct {
		title string
		items []string
	}{{"Keep", spec.Keep}, {"Skip", spec.Skip}, {"Page types", spec.PageTypes}, {"Update rules", spec.UpdateRules}} {
		fmt.Fprintf(&out, "\n## %s\n", group.title)
		for _, entry := range group.items {
			fmt.Fprintf(&out, "\n- %s\n", strings.ReplaceAll(entry, "\n", "\n  "))
		}
	}
	return out.String()
}
