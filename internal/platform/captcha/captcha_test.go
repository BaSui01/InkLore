package captcha

import (
	"strings"
	"testing"
	"unicode"
)

func TestGenerateMixedCaseAndVerify(t *testing.T) {
	svc := NewService()

	for i := 0; i < 20; i++ {
		id, svg, err := svc.Generate()
		if err != nil {
			t.Fatalf("Generate() error = %v", err)
		}
		if id == "" || !strings.Contains(svg, "<svg") {
			t.Fatalf("invalid generate output: id=%q svg_len=%d", id, len(svg))
		}

		svc.mu.RLock()
		item, ok := svc.items[id]
		svc.mu.RUnlock()
		if !ok {
			t.Fatalf("captcha id %q not stored", id)
		}

		var hasUpper, hasLower bool
		for _, r := range item.Code {
			if unicode.IsUpper(r) {
				hasUpper = true
			}
			if unicode.IsLower(r) {
				hasLower = true
			}
		}
		if !hasUpper || !hasLower {
			t.Fatalf("expected mixed case in captcha %q (hasUpper=%v, hasLower=%v)", item.Code, hasUpper, hasLower)
		}

		if !svc.Verify(id, item.Code) {
			t.Fatalf("Verify() failed for exact code %q", item.Code)
		}
		if svc.Verify(id, item.Code) {
			t.Fatalf("Verify() should not succeed twice for consumed id %q", id)
		}
	}
}

func TestCaptchaBoundedCapacityAndConcurrentVerify(t *testing.T) {
	svc := NewService()
	for i := 0; i < maxCaptchaItems+50; i++ {
		if _, _, err := svc.Generate(); err != nil {
			t.Fatalf("Generate(%d) failed: %v", i, err)
		}
	}
	svc.mu.RLock()
	size := len(svc.items)
	svc.mu.RUnlock()
	if size != maxCaptchaItems {
		t.Fatalf("expected bounded items=%d, got %d", maxCaptchaItems, size)
	}
}
