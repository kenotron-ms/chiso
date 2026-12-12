package server

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"go.yaml.in/yaml/v4"
)

type unifiedEndpoint struct {
	URL       string
	TokenFile string
	CAFile    string
}

// Discover the local listener from Unified's own configuration. Older installs
// without server.yaml retain the HTTP default. Never fall back to HTTP when
// HTTPS is configured, or learn certificate trust from the network.
func localUnifiedEndpoint(dataDir string) (unifiedEndpoint, error) {
	endpoint := unifiedEndpoint{
		URL:       unifiedLocalURL,
		TokenFile: filepath.Join(dataDir, "config", "auth", "control-token"),
	}
	data, err := os.ReadFile(filepath.Join(dataDir, "config", "server.yaml"))
	if errors.Is(err, os.ErrNotExist) {
		return endpoint, nil
	}
	if err != nil {
		return endpoint, fmt.Errorf("Could not read Unified server configuration: %w", err)
	}
	var config struct {
		Port *int `yaml:"port"`
		TLS  struct {
			Method string `yaml:"method"`
		} `yaml:"tls"`
	}
	if err := yaml.Unmarshal(data, &config); err != nil {
		return endpoint, fmt.Errorf("Could not read Unified server configuration: %w", err)
	}
	address, err := url.Parse(endpoint.URL)
	if err != nil {
		return endpoint, err
	}
	if config.Port != nil {
		if *config.Port < 1 || *config.Port > 65535 {
			return endpoint, errors.New("Invalid port in Unified server configuration")
		}
		address.Host = "127.0.0.1:" + strconv.Itoa(*config.Port)
	}
	switch config.TLS.Method {
	case "", "none":
	case "ca":
		address.Scheme = "https"
		endpoint.CAFile = filepath.Join(dataDir, "config", "tls", "ca.crt")
	default:
		return endpoint, errors.New("Unsupported TLS method in Unified server configuration")
	}
	endpoint.URL = address.String()
	return endpoint, nil
}

func (endpoint unifiedEndpoint) client(timeout time.Duration) (*http.Client, error) {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	if endpoint.CAFile != "" {
		ca, err := os.ReadFile(endpoint.CAFile)
		if err != nil {
			return nil, errors.New("Could not read Unified's local CA certificate")
		}
		roots := x509.NewCertPool()
		if !roots.AppendCertsFromPEM(ca) {
			return nil, errors.New("Invalid Unified local CA certificate")
		}
		transport.TLSClientConfig = &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}
	}
	return &http.Client{
		Transport: transport,
		Timeout:   timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}, nil
}
