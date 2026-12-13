package files

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// S3Config configures an S3-compatible object store (such as MinIO).
type S3Config struct {
	Endpoint        string
	Region          string
	Bucket          string
	AccessKeyID     string
	SecretAccessKey string
	ForcePathStyle  bool
}

// S3Client is a zero-dependency AWS SigV4 HTTP client for MinIO / S3.
type S3Client struct {
	cfg  S3Config
	http *http.Client
}

// NewS3Client constructs an S3Client when endpoint, bucket, and credentials are present.
func NewS3Client(cfg S3Config) *S3Client {
	if strings.TrimSpace(cfg.Endpoint) == "" || strings.TrimSpace(cfg.Bucket) == "" ||
		strings.TrimSpace(cfg.AccessKeyID) == "" || strings.TrimSpace(cfg.SecretAccessKey) == "" {
		return nil
	}
	if strings.TrimSpace(cfg.Region) == "" {
		cfg.Region = "us-east-1"
	}
	cfg.Endpoint = strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/")
	return &S3Client{
		cfg:  cfg,
		http: &http.Client{Timeout: 60 * time.Second},
	}
}

func (c *S3Client) Bucket() string {
	if c == nil {
		return ""
	}
	return c.cfg.Bucket
}

func (c *S3Client) objectURL(key string, query url.Values) (string, string, error) {
	u, err := url.Parse(c.cfg.Endpoint)
	if err != nil || u.Host == "" {
		return "", "", fmt.Errorf("s3: invalid endpoint")
	}
	cleanKey := strings.TrimLeft(key, "/")
	if c.cfg.ForcePathStyle {
		basePath := strings.TrimRight(u.Path, "/")
		if cleanKey != "" {
			u.Path = basePath + "/" + c.cfg.Bucket + "/" + cleanKey
		} else {
			u.Path = basePath + "/" + c.cfg.Bucket
		}
	} else {
		u.Host = c.cfg.Bucket + "." + u.Host
		if cleanKey != "" {
			u.Path = strings.TrimRight(u.Path, "/") + "/" + cleanKey
		}
	}
	if len(query) > 0 {
		u.RawQuery = query.Encode()
	}
	return u.String(), u.Host, nil
}

func (c *S3Client) doSigned(ctx context.Context, method, key string, query url.Values, body []byte, headers map[string]string) (*http.Response, error) {
	targetURL, host, err := c.objectURL(key, query)
	if err != nil {
		return nil, err
	}
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, targetURL, reader)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")
	sum := sha256.Sum256(body)
	payloadHash := hex.EncodeToString(sum[:])

	req.Host = host
	req.Header.Set("Host", host)
	req.Header.Set("x-amz-date", amzDate)
	req.Header.Set("x-amz-content-sha256", payloadHash)
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	signedHeaderNames := []string{"host", "x-amz-content-sha256", "x-amz-date"}
	canonicalHeaders := map[string]string{
		"host":                 host,
		"x-amz-content-sha256": payloadHash,
		"x-amz-date":           amzDate,
	}
	for k, v := range headers {
		lk := strings.ToLower(strings.TrimSpace(k))
		if _, exists := canonicalHeaders[lk]; !exists {
			signedHeaderNames = append(signedHeaderNames, lk)
		}
		canonicalHeaders[lk] = strings.TrimSpace(v)
	}
	sort.Strings(signedHeaderNames)

	var canonHeaderBuf strings.Builder
	for _, h := range signedHeaderNames {
		canonHeaderBuf.WriteString(h)
		canonHeaderBuf.WriteByte(':')
		canonHeaderBuf.WriteString(canonicalHeaders[h])
		canonHeaderBuf.WriteByte('\n')
	}
	signedHeadersStr := strings.Join(signedHeaderNames, ";")

	parsed, _ := url.Parse(targetURL)
	canonQuery := canonicalQueryString(parsed.Query())
	canonReq := strings.Join([]string{
		method,
		parsed.EscapedPath(),
		canonQuery,
		canonHeaderBuf.String(),
		signedHeadersStr,
		payloadHash,
	}, "\n")

	reqHash := sha256.Sum256([]byte(canonReq))
	scope := dateStamp + "/" + c.cfg.Region + "/s3/aws4_request"
	stringToSign := "AWS4-HMAC-SHA256\n" + amzDate + "\n" + scope + "\n" + hex.EncodeToString(reqHash[:])

	kDate := hmacSHA256([]byte("AWS4"+c.cfg.SecretAccessKey), dateStamp)
	kRegion := hmacSHA256(kDate, c.cfg.Region)
	kService := hmacSHA256(kRegion, "s3")
	kSigning := hmacSHA256(kService, "aws4_request")
	sig := hex.EncodeToString(hmacSHA256(kSigning, stringToSign))

	req.Header.Set("Authorization", fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		c.cfg.AccessKeyID, scope, signedHeadersStr, sig))

	return c.http.Do(req)
}

func hmacSHA256(key []byte, data string) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(data))
	return mac.Sum(nil)
}

func canonicalQueryString(q url.Values) string {
	if len(q) == 0 {
		return ""
	}
	keys := make([]string, 0, len(q))
	for k := range q {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		vals := append([]string(nil), q[k]...)
		sort.Strings(vals)
		for _, v := range vals {
			parts = append(parts, url.QueryEscape(k)+"="+url.QueryEscape(v))
		}
	}
	return strings.Join(parts, "&")
}

// EnsureBucket verifies the configured bucket exists, creating it if missing.
func (c *S3Client) EnsureBucket(ctx context.Context) error {
	resp, err := c.doSigned(ctx, http.MethodHead, "", nil, nil, nil)
	if err != nil {
		return err
	}
	_ = resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		return nil
	}
	if resp.StatusCode != http.StatusNotFound {
		return fmt.Errorf("s3 head bucket: status %d", resp.StatusCode)
	}
	createResp, err := c.doSigned(ctx, http.MethodPut, "", nil, nil, nil)
	if err != nil {
		return err
	}
	_ = createResp.Body.Close()
	if createResp.StatusCode != http.StatusOK && createResp.StatusCode != http.StatusConflict {
		return fmt.Errorf("s3 create bucket: status %d", createResp.StatusCode)
	}
	return nil
}

// PutObject uploads a small object in one request.
func (c *S3Client) PutObject(ctx context.Context, key, contentType string, data []byte) error {
	resp, err := c.doSigned(ctx, http.MethodPut, key, nil, data, map[string]string{
		"Content-Type": contentType,
	})
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("s3 put object: status %d", resp.StatusCode)
	}
	return nil
}

// GetObject downloads an object (optionally with HTTP Range header).
func (c *S3Client) GetObject(ctx context.Context, key, rangeHeader string) (*http.Response, error) {
	headers := map[string]string{}
	if strings.TrimSpace(rangeHeader) != "" {
		headers["Range"] = rangeHeader
	}
	return c.doSigned(ctx, http.MethodGet, key, nil, nil, headers)
}

// DeleteObject removes an object from the bucket.
func (c *S3Client) DeleteObject(ctx context.Context, key string) error {
	resp, err := c.doSigned(ctx, http.MethodDelete, key, nil, nil, nil)
	if err != nil {
		return err
	}
	_ = resp.Body.Close()
	if resp.StatusCode >= 400 && resp.StatusCode != http.StatusNotFound {
		return fmt.Errorf("s3 delete object: status %d", resp.StatusCode)
	}
	return nil
}

type initiateMultipartResult struct {
	UploadID string `xml:"UploadId"`
}

// CreateMultipartUpload starts a resumable S3 multipart upload.
func (c *S3Client) CreateMultipartUpload(ctx context.Context, key, contentType string) (string, error) {
	if err := c.EnsureBucket(ctx); err != nil {
		return "", err
	}
	q := url.Values{"uploads": {""}}
	resp, err := c.doSigned(ctx, http.MethodPost, key, q, nil, map[string]string{
		"Content-Type": contentType,
	})
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("s3 create multipart: status %d", resp.StatusCode)
	}
	var out initiateMultipartResult
	if err := xml.Unmarshal(body, &out); err != nil || out.UploadID == "" {
		return "", fmt.Errorf("s3 create multipart: invalid response")
	}
	return out.UploadID, nil
}

// UploadPart uploads one chunk of a multipart upload and returns its ETag.
func (c *S3Client) UploadPart(ctx context.Context, key, uploadID string, partNumber int, data []byte) (string, error) {
	q := url.Values{
		"partNumber": {strconv.Itoa(partNumber)},
		"uploadId":   {uploadID},
	}
	resp, err := c.doSigned(ctx, http.MethodPut, key, q, data, nil)
	if err != nil {
		return "", err
	}
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("s3 upload part %d: status %d", partNumber, resp.StatusCode)
	}
	return strings.TrimSpace(resp.Header.Get("ETag")), nil
}

// S3CompletedPart identifies one uploaded part when finalizing a multipart upload.
type S3CompletedPart struct {
	PartNumber int    `json:"part_number"`
	ETag       string `json:"etag"`
	SizeBytes  int64  `json:"size_bytes"`
	SHA256     string `json:"sha256"`
}

// CompleteMultipartUpload finalizes a resumable S3 multipart upload.
func (c *S3Client) CompleteMultipartUpload(ctx context.Context, key, uploadID string, parts []S3CompletedPart) error {
	sort.Slice(parts, func(i, j int) bool { return parts[i].PartNumber < parts[j].PartNumber })
	var buf bytes.Buffer
	buf.WriteString("<CompleteMultipartUpload>")
	for _, p := range parts {
		buf.WriteString("<Part><PartNumber>")
		buf.WriteString(strconv.Itoa(p.PartNumber))
		buf.WriteString("</PartNumber><ETag>")
		buf.WriteString(p.ETag)
		buf.WriteString("</ETag></Part>")
	}
	buf.WriteString("</CompleteMultipartUpload>")

	q := url.Values{"uploadId": {uploadID}}
	resp, err := c.doSigned(ctx, http.MethodPost, key, q, buf.Bytes(), map[string]string{
		"Content-Type": "application/xml",
	})
	if err != nil {
		return err
	}
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("s3 complete multipart: status %d", resp.StatusCode)
	}
	return nil
}

// AbortMultipartUpload cancels an in-progress S3 multipart upload.
func (c *S3Client) AbortMultipartUpload(ctx context.Context, key, uploadID string) error {
	q := url.Values{"uploadId": {uploadID}}
	resp, err := c.doSigned(ctx, http.MethodDelete, key, q, nil, nil)
	if err != nil {
		return err
	}
	_ = resp.Body.Close()
	return nil
}
