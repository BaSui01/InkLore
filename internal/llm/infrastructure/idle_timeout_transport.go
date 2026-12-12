package infrastructure

import (
	"errors"
	"io"
	"net/http"
	"sync"
	"time"
)

// upstreamBodyIdleTimeout bounds how long an upstream response body may go
// without delivering a single byte. Healthy streams (including reasoning
// models, which emit thinking deltas or keep-alive pings) stay far below it;
// a stalled connection is cut instead of holding a worker until the Run
// deadline. It applies only after response headers arrive, so slow
// non-streaming requests such as image generation are unaffected.
const upstreamBodyIdleTimeout = 5 * time.Minute

var errUpstreamBodyIdle = errors.New("llm upstream response stalled: no data received within idle timeout")

// idleTimeoutTransport wraps response bodies with an idle-read watchdog.
type idleTimeoutTransport struct {
	base    http.RoundTripper
	timeout time.Duration
}

func (t idleTimeoutTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	base := t.base
	if base == nil {
		base = http.DefaultTransport
	}
	resp, err := base.RoundTrip(req)
	if err != nil || resp == nil || resp.Body == nil || t.timeout <= 0 {
		return resp, err
	}
	resp.Body = newIdleTimeoutBody(resp.Body, t.timeout)
	return resp, nil
}

type idleTimeoutBody struct {
	body    io.ReadCloser
	timeout time.Duration
	timer   *time.Timer
	mu      sync.Mutex
	stalled bool
}

func newIdleTimeoutBody(body io.ReadCloser, timeout time.Duration) *idleTimeoutBody {
	b := &idleTimeoutBody{body: body, timeout: timeout}
	b.timer = time.AfterFunc(timeout, func() {
		b.mu.Lock()
		b.stalled = true
		b.mu.Unlock()
		_ = body.Close()
	})
	return b
}

func (b *idleTimeoutBody) Read(p []byte) (int, error) {
	n, err := b.body.Read(p)
	if n > 0 {
		b.timer.Reset(b.timeout)
	}
	if err != nil && !errors.Is(err, io.EOF) {
		b.mu.Lock()
		stalled := b.stalled
		b.mu.Unlock()
		if stalled {
			return n, errUpstreamBodyIdle
		}
	}
	return n, err
}

func (b *idleTimeoutBody) Close() error {
	b.timer.Stop()
	return b.body.Close()
}
