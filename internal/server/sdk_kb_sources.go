package server

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
	"golang.org/x/net/html"
)

func loadKBSource(ctx context.Context, row *projectmemory.Connection) (*projectmemory.Bundle, error) {
	files := map[string][]byte{}
	switch row.Kind {
	case "local":
		if strings.HasPrefix(row.Location, "~/") {
			home, err := os.UserHomeDir()
			if err != nil {
				return nil, err
			}
			row.Location = filepath.Join(home, row.Location[2:])
		}
		if !filepath.IsAbs(row.Location) {
			return nil, errors.New("Choose an absolute directory path.")
		}
		row.Location = filepath.Clean(row.Location)
		root, err := os.OpenRoot(row.Location)
		if err != nil {
			return nil, errors.New("The directory could not be opened.")
		}
		defer root.Close()
		remaining := 32 << 20
		err = fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if name == "." {
				return nil
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if strings.HasPrefix(entry.Name(), ".") {
				if entry.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			if entry.IsDir() {
				return nil
			}
			if !projectmemory.SourceFile(name) {
				return nil
			}
			info, err := entry.Info()
			if err != nil {
				return err
			}
			if !info.Mode().IsRegular() || info.Mode().Perm()&0111 != 0 {
				return errors.New("Knowledge sources must contain regular, non-executable files.")
			}
			if len(files) >= 4094 {
				return errors.New("The directory has too many source files.")
			}
			f, err := root.Open(name)
			if err != nil {
				return err
			}
			data, readErr := io.ReadAll(io.LimitReader(f, int64(remaining)+1))
			closeErr := f.Close()
			if err := errors.Join(readErr, closeErr); err != nil {
				return err
			}
			remaining -= len(data)
			if remaining < 0 {
				return errors.New("The directory exceeds the 32 MiB snapshot limit.")
			}
			files[name] = data
			return nil
		})
		if err != nil {
			return nil, err
		}
	case "url":
		u, err := validatedPublicURL(row.Location)
		if err != nil {
			return nil, err
		}
		row.Location = u.String()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
		if err != nil {
			return nil, err
		}
		resp, err := memoryReferenceClient.Do(req)
		if err != nil {
			return nil, errors.New("The page could not be loaded.")
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			return nil, fmt.Errorf("The page returned HTTP %d.", resp.StatusCode)
		}
		data, err := io.ReadAll(io.LimitReader(resp.Body, (2<<20)+1))
		if err != nil || len(data) > 2<<20 {
			return nil, errors.New("The page exceeds the 2 MiB source limit.")
		}
		text := string(data)
		if strings.Contains(resp.Header.Get("Content-Type"), "html") || strings.HasPrefix(strings.TrimSpace(text), "<!DOCTYPE") || strings.HasPrefix(strings.TrimSpace(text), "<html") {
			doc, err := html.Parse(bytes.NewReader(data))
			if err != nil {
				return nil, errors.New("The page could not be read.")
			}
			var out strings.Builder
			var visit func(*html.Node)
			visit = func(n *html.Node) {
				if n.Type == html.ElementNode && (n.Data == "script" || n.Data == "style" || n.Data == "nav" || n.Data == "footer") {
					return
				}
				if n.Type == html.TextNode {
					if t := strings.TrimSpace(n.Data); t != "" {
						out.WriteString(t)
						out.WriteByte('\n')
					}
				}
				for c := n.FirstChild; c != nil; c = c.NextSibling {
					visit(c)
				}
			}
			visit(doc)
			text = out.String()
		} else if !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/") && resp.Header.Get("Content-Type") != "application/octet-stream" {
			return nil, errors.New("Choose a text or HTML page URL.")
		}
		if strings.TrimSpace(text) == "" {
			return nil, errors.New("The page contains no readable text.")
		}
		files["page.md"] = []byte("Source: <" + u.String() + ">\n\n" + text)
		row.ResolvedRef = time.Now().UTC().Format(time.RFC3339)
	case "github":
		repo := strings.TrimSuffix(strings.TrimSuffix(strings.TrimSpace(row.Location), "/"), ".git")
		if strings.HasPrefix(repo, "https://") {
			u, err := url.Parse(repo)
			if err != nil || u.Host != "github.com" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
				return nil, errors.New("Enter owner/repository or its GitHub URL.")
			}
			repo = strings.Trim(u.Path, "/")
		}
		owner, name, ok := strings.Cut(repo, "/")
		if !ok || !validWorkGitHubRepoPart(owner) || !validWorkGitHubRepoPart(name) {
			return nil, errors.New("Enter a GitHub owner/repository.")
		}
		row.Location = repo
		row.Folder = strings.Trim(row.Folder, "/")
		if row.Folder != "" && (!fs.ValidPath(row.Folder) || strings.Contains(row.Folder, "\\")) {
			return nil, errors.New("Choose a repository-relative folder.")
		}
		ref := row.Ref
		if ref == "" {
			ref = "HEAD"
		}
		if len(ref) > 256 || strings.ContainsAny(ref, "\x00\r\n") {
			return nil, errors.New("Invalid repository ref.")
		}
		base := "repos/" + repo
		// Use the established GitHub connection when available, with no tokens in URLs.
		commit, err := memoryGitHubGET(ctx, base+"/commits/"+url.PathEscape(ref), true, 4<<20)
		if err != nil {
			commit, err = memoryGitHubGET(ctx, base+"/commits/"+url.PathEscape(ref), false, 4<<20)
		}
		var resolved struct{ SHA string }
		if err != nil || json.Unmarshal(commit, &resolved) != nil || !memoryGitHubSHA.MatchString(resolved.SHA) {
			return nil, errors.New("The repository or ref could not be resolved.")
		}
		data, err := memoryGitHubGET(ctx, base+"/zipball/"+resolved.SHA, true, projectmemory.MaxZIPBytes)
		if err != nil {
			data, err = memoryGitHubGET(ctx, base+"/zipball/"+resolved.SHA, false, projectmemory.MaxZIPBytes)
		}
		if err != nil {
			return nil, errors.New("The repository could not be loaded within the archive limit.")
		}
		archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
		if err != nil {
			return nil, err
		}
		if len(archive.File) > 20000 {
			return nil, errors.New("The repository archive has too many files.")
		}
		remaining := 32 << 20
		for _, entry := range archive.File {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			_, name, _ := strings.Cut(entry.Name, "/")
			if row.Folder != "" {
				var included bool
				name, included = strings.CutPrefix(name, row.Folder+"/")
				if !included {
					continue
				}
			}
			if entry.FileInfo().IsDir() || !projectmemory.SourceFile(name) {
				continue
			}
			if !entry.Mode().IsRegular() || entry.Mode().Perm()&0111 != 0 || !fs.ValidPath(name) || strings.Contains(name, "\\") {
				return nil, errors.New("Unsupported repository source file.")
			}
			if len(files) >= 4094 {
				return nil, errors.New("Too many Markdown source files.")
			}
			f, err := entry.Open()
			if err != nil {
				return nil, err
			}
			body, readErr := io.ReadAll(io.LimitReader(f, int64(remaining)+1))
			closeErr := f.Close()
			if err := errors.Join(readErr, closeErr); err != nil {
				return nil, err
			}
			remaining -= len(body)
			if remaining < 0 {
				return nil, errors.New("The repository folder exceeds 32 MiB.")
			}
			if _, dup := files[name]; dup {
				return nil, errors.New("Duplicate source file.")
			}
			files[name] = body
		}
		row.ResolvedRef = resolved.SHA
	default:
		return nil, errors.New("Choose a directory, URL or GitHub repository.")
	}
	if row.Name == "" {
		row.Name = strings.TrimSuffix(path.Base(strings.TrimRight(row.Location, "/")), ".md")
		if row.Name == "" || row.Name == "." || row.Name == "/" {
			row.Name = "Knowledge base"
		}
	}
	return projectmemory.SourceSnapshot(row.Name, files)
}
