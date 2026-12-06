// This command observes a real SSH/browser/sessiond DTU fixture, never a unit.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/sessiond"
	"github.com/kenotron-ms/chiso/internal/transport"
	sshtransport "github.com/kenotron-ms/chiso/internal/transport/ssh"
)

func main() {
	if err := verify(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func verify() error {
	temp := os.Getenv("RUNNER_TEMP")
	config := os.Getenv("CHISO_SSH_CONFIG")
	legacyFixture := len(os.Args) == 3 && os.Args[2] == "legacy"
	fixtureName, fixturePort := "chiso-ssh-fixture", "2222"
	addr := "root@chiso-dtu"
	if legacyFixture {
		fixtureName, fixturePort = "chiso-ssh-legacy-fixture", "2223"
		user := os.Getenv("USER")
		if user == "" || strings.ContainsAny(user, " /\\\r\n@") || os.Geteuid() == 0 {
			return fmt.Errorf("legacy fixture requires the hosted runner's ordinary user")
		}
		addr = user + "@chiso-legacy-dtu"
	}
	if os.Getenv("GITHUB_ACTIONS") != "true" || temp == "" ||
		!strings.HasPrefix(config, filepath.Join(temp, fixtureName)+string(os.PathSeparator)) ||
		(len(os.Args) != 2 && !legacyFixture) || (os.Args[1] != "chiso" && os.Args[1] != "muxterm") {
		return fmt.Errorf("refusing SSH compatibility observation outside the owned DTU")
	}
	data, err := os.ReadFile(config)
	if err != nil || !strings.Contains(string(data), "HostName 127.0.0.1") ||
		!strings.Contains(string(data), "Port "+fixturePort) {
		return fmt.Errorf("SSH fixture config is not the expected loopback server")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	host := transport.HostRef{ID: "ssh:" + addr, DisplayName: "owned SSH DTU", Addr: addr}
	tr := sshtransport.New()
	probe, err := tr.Probe(ctx, host)
	if err != nil {
		return err
	}
	if probe.State != sshtransport.ProbePresent || filepath.Base(probe.Path) != os.Args[1] {
		return fmt.Errorf("unexpected remote command discovery: %+v", probe)
	}
	conn, err := tr.Dial(ctx, host)
	if err != nil {
		return err
	}
	deadline := time.AfterFunc(20*time.Second, func() { _ = conn.Close() })
	defer deadline.Stop()
	client := sessiond.DialConn(conn)
	defer client.Close()
	go func() { _ = client.Run() }()
	workspaces, err := client.ListWorkspaces()
	if err != nil || len(workspaces) == 0 {
		return fmt.Errorf("real SSH sessiond workspace response: %v", err)
	}
	chat, err := tr.DialChat(ctx, host)
	if err != nil {
		return err
	}
	defer chat.Close()
	chatDeadline := time.AfterFunc(20*time.Second, func() { _ = chat.Close() })
	defer chatDeadline.Stop()
	request, err := http.NewRequest(http.MethodGet, "http://localhost:8080/api/sdk-work", nil)
	if err != nil {
		return err
	}
	request.Close = true
	if err := request.Write(chat); err != nil {
		return err
	}
	response, err := http.ReadResponse(bufio.NewReader(chat), request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil || response.StatusCode != http.StatusOK || !json.Valid(body) {
		return fmt.Errorf("real SSH chat bridge response: status=%d error=%v body=%s", response.StatusCode, err, body)
	}
	if legacyFixture && !strings.Contains(string(body), "migration-work") {
		return fmt.Errorf("legacy chat bridge did not return its known Work fixture")
	}
	pinned := sshtransport.New()
	pinned.RemoteBinary = "/chiso-dtu-deliberately-absent-pin"
	pin, err := pinned.Probe(ctx, host)
	if err != nil || pin.State != sshtransport.ProbeAbsent {
		return fmt.Errorf("explicit remote binary unexpectedly fell back: %+v %v", pin, err)
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]any{
		"command": probe.Path, "probe": probe.State.String(), "workspaceCount": len(workspaces),
		"chatHTTPStatus": response.StatusCode, "explicitProbePinHonored": true,
		"actualLegacyFixture": legacyFixture,
	})
}
