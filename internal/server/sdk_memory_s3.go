package server

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/kenotron-ms/chiso/internal/identity"
	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

type memoryS3 struct {
	endpoint    *url.URL
	bucket      string
	region      string
	credentials aws.Credentials
}

func configuredMemoryS3() (memoryS3, error) {
	endpoint, err := url.Parse(identity.Getenv("MUXTERM_MEMORY_S3_ENDPOINT"))
	bucket := identity.Getenv("MUXTERM_MEMORY_S3_BUCKET")
	region := identity.Getenv("MUXTERM_MEMORY_S3_REGION")
	credentials := aws.Credentials{
		AccessKeyID:     identity.Getenv("MUXTERM_MEMORY_S3_ACCESS_KEY_ID"),
		SecretAccessKey: identity.Getenv("MUXTERM_MEMORY_S3_SECRET_ACCESS_KEY"),
		SessionToken:    identity.Getenv("MUXTERM_MEMORY_S3_SESSION_TOKEN"),
	}
	if err != nil || endpoint.Hostname() == "" || endpoint.User != nil ||
		endpoint.RawQuery != "" || endpoint.Fragment != "" ||
		(endpoint.Scheme != "https" && !(endpoint.Scheme == "http" && endpoint.Hostname() == "127.0.0.1")) ||
		!projectmemory.ValidIdentity(bucket) || region == "" || !credentials.HasKeys() {
		return memoryS3{}, errors.New("configure the Memory S3 endpoint, bucket, region and credentials")
	}
	return memoryS3{endpoint, bucket, region, credentials}, nil
}

var memoryS3Client = &http.Client{
	Timeout:       45 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (store memoryS3) archiveName(digest string) string {
	return "knowledge/" + strings.TrimPrefix(digest, "sha256:") + ".zip"
}

func (store memoryS3) request(ctx context.Context, method, digest string, data []byte) (*http.Response, error) {
	target := store.endpoint.JoinPath(store.bucket, store.archiveName(digest))
	request, err := http.NewRequestWithContext(ctx, method, target.String(), bytes.NewReader(data))
	if err != nil {
		return nil, errors.New("invalid Memory S3 destination")
	}
	hash := strings.TrimPrefix(projectmemory.ArchiveDigest(data), "sha256:")
	request.Header.Set("X-Amz-Content-Sha256", hash)
	if method == http.MethodPut {
		request.Header.Set("If-None-Match", "*")
		request.Header.Set("Content-Type", "application/zip")
	}
	signer := v4.NewSigner(func(options *v4.SignerOptions) { options.DisableURIPathEscaping = true })
	if err := signer.SignHTTP(ctx, store.credentials, request, hash, "s3", store.region, time.Now()); err != nil {
		return nil, errors.New("Memory S3 request could not be signed")
	}
	response, err := memoryS3Client.Do(request)
	if err != nil {
		return nil, errors.New("Memory S3 endpoint could not be reached")
	}
	return response, nil
}

func (store memoryS3) read(ctx context.Context, digest string) ([]byte, error) {
	response, err := store.request(ctx, http.MethodGet, digest, nil)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, errors.New("Memory S3 archive could not be retrieved")
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, projectmemory.MaxZIPBytes+1))
	if err != nil || len(data) > projectmemory.MaxZIPBytes || projectmemory.ArchiveDigest(data) != digest {
		return nil, errors.New("Memory S3 archive does not match its receipt")
	}
	return data, nil
}

func (store memoryS3) publish(ctx context.Context, digest string, data []byte) (string, error) {
	response, err := store.request(ctx, http.MethodPut, digest, data)
	if err != nil {
		return "", err
	}
	response.Body.Close()
	if response.StatusCode == http.StatusPreconditionFailed {
		if _, err := store.read(ctx, digest); err != nil {
			return "", err
		}
	} else if response.StatusCode != http.StatusOK && response.StatusCode != http.StatusCreated {
		return "", errors.New("Memory S3 publication could not be confirmed")
	}
	return (&url.URL{Scheme: "s3", Host: store.bucket, Path: "/" + store.archiveName(digest)}).String(), nil
}
