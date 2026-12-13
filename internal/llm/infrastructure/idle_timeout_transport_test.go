package infrastructure

import (
	"errors"
	"io"
	"testing"
	"time"
)

// blockingBody never yields data; Read unblocks only when the body is closed.
type blockingBody struct{ closed chan struct{} }

func (b *blockingBody) Read([]byte) (int, error) {
	<-b.closed
	return 0, errors.New("use of closed network connection")
}

func (b *blockingBody) Close() error {
	select {
	case <-b.closed:
	default:
		close(b.closed)
	}
	return nil
}

func TestIdleTimeoutBodyCutsStalledStream(t *testing.T) {
	body := newIdleTimeoutBody(&blockingBody{closed: make(chan struct{})}, 20*time.Millisecond)
	defer body.Close()

	done := make(chan error, 1)
	go func() {
		_, err := body.Read(make([]byte, 8))
		done <- err
	}()
	select {
	case err := <-done:
		if !errors.Is(err, errUpstreamBodyIdle) {
			t.Fatalf("expected idle timeout error, got %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("stalled body was not cut by the idle watchdog")
	}
}

type chunkBody struct{ chunks []string }

func (c *chunkBody) Read(p []byte) (int, error) {
	if len(c.chunks) == 0 {
		return 0, io.EOF
	}
	time.Sleep(10 * time.Millisecond)
	n := copy(p, c.chunks[0])
	c.chunks = c.chunks[1:]
	return n, nil
}

func (c *chunkBody) Close() error { return nil }

func TestIdleTimeoutBodyKeepsActiveStream(t *testing.T) {
	body := newIdleTimeoutBody(&chunkBody{chunks: []string{"a", "b", "c", "d", "e"}}, 30*time.Millisecond)
	defer body.Close()
	data, err := io.ReadAll(body)
	if err != nil || string(data) != "abcde" {
		t.Fatalf("active stream must not be cut, got %q err=%v", data, err)
	}
}
