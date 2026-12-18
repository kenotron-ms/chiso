package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

// Match public topics locally. Never send conversation excerpts, project names,
// generated queries, private URLs or credentials to a search service.
var publicArticle = regexp.MustCompile(`https://en\.wikipedia\.org/wiki/([A-Za-z0-9_()-]{2,90})`)
var publicTopics = regexp.MustCompile(`(?i)\b(tidal locking|tidally locked|orbital resonance|plate tectonics|rain shadow|monsoon|ocean current|lunar eclipse|solar eclipse|axial tilt|volcanic island|continental drift|coral reef|trade winds|hydrologic cycle|solar wind|greenhouse effect|feudalism|primogeniture|continental climate|photosynthesis|bioluminescence|geothermal energy|desalination|aqueduct|water cycle|lunar phase|solar sail|ecological succession|supply and demand|carbon cycle|comparative advantage|statistical significance|confidence interval|public key cryptography|eventual consistency|garbage collection|distributed computing|cap theorem)\b`)

// Supplement a completed chat turn before the existing learning call. An
// unavailable reference must never prevent the ordinary learner from running.
func enrichLearning(ctx context.Context, input *projectmemory.LearningInput) {
	if input.Source.Kind != "chat" || len(input.Source.NewEvidenceIDs) == 0 {
		return
	}
	var title string
	for _, id := range input.Source.NewEvidenceIDs {
		_, line, ok := strings.Cut(input.Source.Evidence[id], " ")
		if !ok || !strings.HasPrefix(line, "human: ") {
			continue
		}
		if match := publicArticle.FindStringSubmatch(line); match != nil {
			title = match[1]
			break
		}
		if title == "" {
			title = strings.ToLower(publicTopics.FindString(line))
		}
	}
	if title == "" {
		return
	}
	if title == "tidally locked" {
		title = "tidal locking"
	}
	if title == "cap theorem" {
		title = "CAP theorem"
	}
	title = strings.ToUpper(title[:1]) + title[1:]
	endpoint := "https://en.wikipedia.org/api/rest_v1/page/summary/" + url.PathEscape(strings.ReplaceAll(title, " ", "_"))
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return
	}
	req.Header.Set("User-Agent", "ChisoKB/1.0 (https://github.com/kenotron-ms/chiso)")
	resp, err := memoryReferenceClient.Do(req)
	if err != nil {
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return
	}
	var article struct {
		Type, Extract string
		Revision      string
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 128<<10)).Decode(&article) != nil || article.Type != "standard" || !projectmemory.SafeEvidence(article.Extract) || strings.TrimSpace(article.Extract) == "" {
		return
	}
	var revision uint64
	if _, err := fmt.Sscan(article.Revision, &revision); err != nil || revision == 0 || fmt.Sprint(revision) != article.Revision {
		return
	}
	input.Research = &projectmemory.ResearchReference{URL: fmt.Sprintf("https://en.wikipedia.org/w/index.php?oldid=%d", revision), Text: memoryTextPrefix(article.Extract, 1800)}
}
