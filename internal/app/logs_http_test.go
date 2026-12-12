package app

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestParseUnifiedLogQueryValidation(t *testing.T) {
	gin.SetMode(gin.TestMode)

	validReq := httptest.NewRequest(http.MethodGet, "/v1/platform/logs?source=audit&level=WARN&domain=platform&outcome=denied&trace_id=0123456789abcdef0123456789abcdef&limit=25&from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z", nil)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = validReq
	q, _, err := parseUnifiedLogQuery(c, true)
	if err != nil {
		t.Fatalf("expected valid query to pass, got %v", err)
	}
	if q.Source != "audit" || q.Level != "WARN" || q.Outcome != "denied" || q.Limit != 25 {
		t.Fatalf("unexpected parsed query: %+v", q)
	}

	invalidCases := []string{
		"/v1/platform/logs?unknown_param=1",
		"/v1/platform/logs?source=invalid",
		"/v1/platform/logs?trace_id=nothex",
		"/v1/platform/logs?status_min=99",
		"/v1/platform/logs?from=2026-12-03T00:00:00Z&to=2026-12-01T00:00:00Z",
	}
	for _, raw := range invalidCases {
		rw := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(rw)
		ctx.Request = httptest.NewRequest(http.MethodGet, raw, nil)
		if _, _, err := parseUnifiedLogQuery(ctx, true); err == nil {
			t.Fatalf("expected validation error for %q", raw)
		}
	}
}
