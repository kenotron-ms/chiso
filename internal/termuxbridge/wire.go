package termuxbridge

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"strconv"
	"time"
)

const maxFrame = 1024 * 1024
const handshakeTimeout = 8 * time.Second

type Bootstrap struct {
	Executable  string `json:"executable"`
	ID          string `json:"id"`
	Operation   string `json:"operation"`
	Nonce       string `json:"nonce"`
	Callback    string `json:"callback"`
	Certificate string `json:"certificate"`
	Build       string `json:"build"`
}
type PeerInfo struct {
	ID          string `json:"id"`
	Address     string `json:"address"`
	Certificate string `json:"certificate"`
	Generation  string `json:"generation"`
	Build       string `json:"build"`
	Home        string `json:"home"`
	Binary      string `json:"binary"`
	User        string `json:"user"`
	PID         int    `json:"pid"`
}
type message struct {
	BrowserRequest  *BrowserRequest   `json:"browserRequest,omitempty"`
	BrowserResponse *BrowserResponse  `json:"browserResponse,omitempty"`
	Kind            string            `json:"kind"`
	Nonce           string            `json:"nonce,omitempty"`
	Generation      string            `json:"generation,omitempty"`
	Bootstrap       *Bootstrap        `json:"bootstrap,omitempty"`
	Info            *PeerInfo         `json:"info,omitempty"`
	Providers       map[string]string `json:"providers,omitempty"`
	PhoneAction     string            `json:"phoneAction,omitempty"`
	PhoneBody       json.RawMessage   `json:"phoneBody,omitempty"`
	Error           string            `json:"error,omitempty"`
}

func randomID() (string, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(b[:]), nil
}
func writeMessage(w io.Writer, m message) error {
	b, err := json.Marshal(m)
	if err != nil {
		return err
	}
	if len(b) > maxFrame {
		return errors.New("Workspace request exceeds bound")
	}
	b = append(b, '\n')
	_, err = w.Write(b)
	return err
}
func readMessage(r *bufio.Reader) (message, error) {
	var m message
	b, err := r.ReadSlice('\n')
	if err != nil {
		return m, err
	}
	if len(b) > maxFrame {
		return m, errors.New("Workspace response exceeds bound")
	}
	err = json.Unmarshal(b, &m)
	return m, err
}
func reader(r io.Reader) *bufio.Reader { return bufio.NewReaderSize(r, maxFrame+1) }
func loopback(address string) bool {
	host, port, err := net.SplitHostPort(address)
	if err != nil || host != "127.0.0.1" {
		return false
	}
	n, err := strconv.Atoi(port)
	return err == nil && n > 0 && n <= 65535
}
func relay(a net.Conn, b net.Conn) {
	done := make(chan struct{})
	go func() { _, _ = io.Copy(a, b); _ = a.Close(); close(done) }()
	_, _ = io.Copy(b, a)
	_ = b.Close()
	<-done
}

// bufferedConn retains any bytes read ahead while admitting a binary stream.
type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (c *bufferedConn) Read(b []byte) (int, error) { return c.r.Read(b) }
func withDeadline(ctx context.Context, c net.Conn) {
	deadline := time.Now().Add(handshakeTimeout)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	_ = c.SetDeadline(deadline)
}
