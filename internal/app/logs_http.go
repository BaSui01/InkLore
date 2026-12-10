package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"runtime"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"InkLore/internal/platform/audit"
	"InkLore/internal/platform/cursor"
	platformerr "InkLore/internal/platform/errors"
	"InkLore/internal/platform/httpguard"
	"InkLore/internal/platform/idempotency"
	"InkLore/internal/platform/logger"
	"InkLore/internal/platform/metrics"
	"InkLore/internal/platform/response"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/timeutil"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const (
	unifiedLogsMaxLimit      = 100
	unifiedLogsDefaultLimit  = 20
	unifiedLogsExportMaxDays = 31
	unifiedLogsExportMaxRows = 10000
)

// PlatformLogEntry unifies tenant project telemetry logs and append-only audit facts.
type PlatformLogEntry struct {
	ID          string             `json:"id"`
	Source      string             `json:"source"`
	CreatedAt   time.Time          `json:"created_at"`
	Level       string             `json:"level"`
	RequestID   string             `json:"request_id"`
	TraceID     string             `json:"trace_id"`
	Domain      string             `json:"domain"`
	Event       string             `json:"event"`
	Operation   string             `json:"operation"`
	ErrorCode   string             `json:"error_code"`
	Status      *int               `json:"status"`
	DurationMS  *int64             `json:"duration_ms"`
	ActorID     *string            `json:"actor_id"`
	Audience    *string            `json:"audience"`
	Action      *string            `json:"action"`
	Outcome     *string            `json:"outcome"`
	ResourceID  *string            `json:"resource_id"`
	SafeChanges []audit.SafeChange `json:"safe_changes"`
}

type logPageAnchor struct {
	At     time.Time `json:"at"`
	Source string    `json:"source"`
	ID     string    `json:"id"`
}

type unifiedLogQuery struct {
	Limit     int
	Source    string // "" (all), "project", "audit"
	Level     string // DEBUG, INFO, WARN, ERROR
	Domain    string
	Operation string
	Action    string
	Outcome   string // succeeded, denied, failed
	TraceID   string
	RequestID string
	StatusMin *int
	Search    string
	From      *time.Time
	To        *time.Time
	BeforeAt  *time.Time
	BeforeSrc string
	BeforeID  string
}

type unifiedLogRow struct {
	ID          string
	Source      string
	CreatedAt   time.Time
	Level       string
	RequestID   string
	TraceID     string
	Domain      string
	Event       string
	Operation   string
	ErrorCode   string
	Status      *int
	DurationMS  *int64
	ActorID     *string
	Audience    *string
	Action      *string
	Outcome     *string
	ResourceID  *string
	SafeChanges []byte
}

func (a *App) registerUnifiedLogRoutes(engine *gin.Engine) {
	engine.GET("/v1/platform/logs", func(c *gin.Context) {
		principal, ok := a.authenticate(c, "admin")
		if !ok {
			return
		}
		q, rawParams, err := parseUnifiedLogQuery(c, true)
		if err != nil {
			response.Fail(c, err)
			return
		}
		filters, _ := json.Marshal(rawParams)
		binding := cursor.Binding{
			TenantID:           principal.TenantID,
			ActorID:            principal.UserID,
			Audience:           principal.Audience,
			PermissionRevision: principal.MembershipRevision,
			Operation:          "platformListLogs",
			Sort:               "created_at:desc,source:desc,id:desc",
			Filters:            filters,
		}
		if token := c.Query("cursor"); token != "" {
			var anchor logPageAnchor
			if err := a.platform.Cursor.Decode(token, binding, &anchor); err != nil {
				response.Fail(c, err)
				return
			}
			if anchor.At.IsZero() || (anchor.Source != "project" && anchor.Source != "audit") || !scope.ValidID(anchor.ID) {
				response.Fail(c, platformerr.Contract(400, "platform.cursor_invalid", nil))
				return
			}
			q.BeforeAt = &anchor.At
			q.BeforeSrc = anchor.Source
			q.BeforeID = anchor.ID
		} else if _, hasCursor := c.Request.URL.Query()["cursor"]; hasCursor {
			response.Fail(c, platformerr.Contract(400, "platform.cursor_invalid", nil))
			return
		}

		readCtx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
		defer cancel()

		var (
			items   []PlatformLogEntry
			hasMore bool
		)
		err = a.platform.UoW.Within(readCtx, func(ctx context.Context) error {
			current, err := a.platform.Identity.Authorize(ctx, principal, "operator", "auditor")
			if err != nil {
				return err
			}
			if current.Audience != "admin" {
				return platformerr.Contract(403, "auth.forbidden", nil)
			}
			db, err := a.platform.UoW.Require(ctx)
			if err != nil {
				return err
			}
			items, hasMore, err = queryUnifiedLogs(db, current.TenantID, q, false)
			return err
		})
		if err != nil {
			response.Fail(c, err)
			return
		}

		out := listResult[PlatformLogEntry]{Items: items, HasMore: hasMore}
		if hasMore && len(items) > 0 {
			last := items[len(items)-1]
			next, err := a.platform.Cursor.Encode(binding, logPageAnchor{
				At:     last.CreatedAt,
				Source: last.Source,
				ID:     last.ID,
			})
			if err != nil {
				response.Fail(c, err)
				return
			}
			out.NextCursor = &next
		}
		response.OK(c, http.StatusOK, out)
	})

	engine.GET("/v1/platform/logs/export", func(c *gin.Context) {
		principal, ok := a.authenticate(c, "admin")
		if !ok {
			return
		}
		q, _, err := parseUnifiedLogQuery(c, false)
		if err != nil {
			response.Fail(c, err)
			return
		}
		readCtx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
		defer cancel()

		var items []PlatformLogEntry
		err = a.platform.UoW.Within(readCtx, func(ctx context.Context) error {
			current, err := a.platform.Identity.Authorize(ctx, principal, "operator", "auditor")
			if err != nil {
				return err
			}
			if current.Audience != "admin" {
				return platformerr.Contract(403, "auth.forbidden", nil)
			}
			db, err := a.platform.UoW.Require(ctx)
			if err != nil {
				return err
			}
			items, _, err = queryUnifiedLogs(db, current.TenantID, q, true)
			return err
		})
		if err != nil {
			response.Fail(c, err)
			return
		}

		var buf bytes.Buffer
		enc := json.NewEncoder(&buf)
		for _, item := range items {
			if err := enc.Encode(item); err != nil {
				response.Fail(c, err)
				return
			}
		}
		c.Header("Content-Disposition", `attachment; filename="platform_logs.ndjson"`)
		c.Header("Cache-Control", "no-store")
		c.Data(http.StatusOK, "application/x-ndjson", buf.Bytes())
	})

	engine.GET("/v1/platform/metrics", func(c *gin.Context) {
		principal, ok := a.authenticate(c, "admin")
		if !ok {
			return
		}
		if len(c.Request.URL.Query()) > 1 {
			response.Fail(c, platformerr.Contract(400, "platform.validation_failed", nil))
			return
		}
		format := c.Query("format")
		if format != "" && format != "json" && format != "prometheus" {
			response.Fail(c, platformerr.Contract(400, "platform.validation_failed", nil))
			return
		}
		for key, values := range c.Request.URL.Query() {
			if key != "format" || len(values) != 1 {
				response.Fail(c, platformerr.Contract(400, "platform.validation_failed", nil))
				return
			}
		}

		err := a.platform.UoW.Within(c.Request.Context(), func(ctx context.Context) error {
			current, err := a.platform.Identity.Authorize(ctx, principal, "operator", "auditor")
			if err != nil {
				return err
			}
			if current.Audience != "admin" {
				return platformerr.Contract(403, "auth.forbidden", nil)
			}
			return nil
		})
		if err != nil {
			response.Fail(c, err)
			return
		}

		var mem runtime.MemStats
		runtime.ReadMemStats(&mem)
		uptimeSec := metrics.Uptime().Seconds()
		goroutines := runtime.NumGoroutine()
		var promText string
		if a.platform.Metrics != nil {
			a.platform.Metrics.SetGauge("inklore_runtime_goroutines", nil, float64(goroutines))
			a.platform.Metrics.SetGauge("inklore_runtime_heap_alloc_bytes", nil, float64(mem.HeapAlloc))
			a.platform.Metrics.SetGauge("inklore_runtime_heap_sys_bytes", nil, float64(mem.HeapSys))
			a.platform.Metrics.SetGauge("inklore_runtime_gc_cycles", nil, float64(mem.NumGC))
			promText = string(a.platform.Metrics.Gather())
		}

		if format == "prometheus" || (format == "" && strings.Contains(c.GetHeader("Accept"), "text/plain") && !strings.Contains(c.GetHeader("Accept"), "application/json")) {
			c.Header("Cache-Control", "no-store")
			c.Data(http.StatusOK, metrics.ContentType, []byte(promText))
			return
		}

		response.OK(c, http.StatusOK, gin.H{
			"observed_at":     time.Now().UTC(),
			"uptime_seconds":  uptimeSec,
			"goroutines":      goroutines,
			"heap_alloc_mb":   float64(mem.HeapAlloc) / (1024 * 1024),
			"heap_sys_mb":     float64(mem.HeapSys) / (1024 * 1024),
			"gc_cycles":       mem.NumGC,
			"prometheus_text": promText,
		})
	})

	engine.GET("/v1/platform/logs/settings", func(c *gin.Context) {
		principal, ok := a.authenticate(c, "admin")
		if !ok {
			return
		}
		var out struct {
			LogLevel                  string     `json:"log_level"`
			RetentionDays             int        `json:"retention_days"`
			ProjectLogsEnabled        bool       `json:"project_logs_enabled"`
			Revision                  int        `json:"revision"`
			UpdatedAt                 *time.Time `json:"updated_at,omitempty"`
			RuntimeLogLevel           string     `json:"runtime_log_level"`
			RuntimeRetentionDays      int        `json:"runtime_retention_days"`
			RuntimeProjectLogsEnabled bool       `json:"runtime_project_logs_enabled"`
		}
		out.LogLevel = logger.GetLevel()
		out.RetentionDays = logger.GetRetentionDays()
		out.ProjectLogsEnabled = logger.IsProjectLogsEnabled()
		out.Revision = 1

		err := a.platform.UoW.Within(c.Request.Context(), func(ctx context.Context) error {
			current, err := a.platform.Identity.Authorize(ctx, principal, "operator", "auditor")
			if err != nil {
				return err
			}
			if current.Audience != "admin" {
				return platformerr.Contract(403, "auth.forbidden", nil)
			}
			db, err := a.platform.UoW.Require(ctx)
			if err != nil {
				return err
			}
			var row struct {
				LogLevel           string    `gorm:"column:log_level"`
				RetentionDays      int       `gorm:"column:retention_days"`
				ProjectLogsEnabled bool      `gorm:"column:project_logs_enabled"`
				Revision           int       `gorm:"column:revision"`
				UpdatedAt          time.Time `gorm:"column:updated_at"`
			}
			res := db.Raw("SELECT log_level, retention_days, project_logs_enabled, revision, updated_at FROM platform_log_settings WHERE id = 1").Scan(&row)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected > 0 {
				out.LogLevel = row.LogLevel
				out.RetentionDays = row.RetentionDays
				out.ProjectLogsEnabled = row.ProjectLogsEnabled
				out.Revision = row.Revision
				ts := row.UpdatedAt.UTC()
				out.UpdatedAt = &ts
			}
			return nil
		})
		if err != nil {
			response.Fail(c, err)
			return
		}
		out.RuntimeLogLevel = logger.GetLevel()
		out.RuntimeRetentionDays = logger.GetRetentionDays()
		out.RuntimeProjectLogsEnabled = logger.IsProjectLogsEnabled()
		response.OK(c, http.StatusOK, out)
	})

	engine.PUT("/v1/platform/logs/settings", func(c *gin.Context) {
		var wire struct {
			LogLevel           string `json:"log_level"`
			RetentionDays      int    `json:"retention_days"`
			ProjectLogsEnabled *bool  `json:"project_logs_enabled"`
			ExpectedRevision   int    `json:"expected_revision"`
		}
		if err := httpguard.DecodeJSON(c, &wire); err != nil {
			response.Fail(c, err)
			return
		}
		wire.LogLevel = strings.ToUpper(strings.TrimSpace(wire.LogLevel))
		if (wire.LogLevel != "DEBUG" && wire.LogLevel != "INFO" && wire.LogLevel != "WARN" && wire.LogLevel != "ERROR") ||
			wire.RetentionDays < 1 || wire.RetentionDays > 365 ||
			wire.ProjectLogsEnabled == nil || wire.ExpectedRevision < 1 {
			response.Fail(c, platformerr.Contract(400, "platform.validation_failed", nil))
			return
		}
		principal, ok := a.authenticate(c, "admin")
		if !ok {
			return
		}
		if !a.sessionOrigin(c, "admin", false) {
			return
		}
		if err := a.platform.Identity.ValidateCSRF(c.Request.Context(), principal, c.GetHeader("X-CSRF-Token")); err != nil {
			response.Fail(c, err)
			return
		}
		body, err := json.Marshal(wire)
		if err != nil {
			response.Fail(c, err)
			return
		}
		requestID, traceID := response.IDs(c)
		result, err := a.platform.Idempotency.Execute(
			c.Request.Context(),
			idempotency.Request{
				TenantID:  principal.TenantID,
				ActorID:   principal.UserID,
				Method:    http.MethodPut,
				Path:      "/v1/platform/logs/settings",
				Key:       c.GetHeader("Idempotency-Key"),
				Body:      body,
				RequestID: requestID,
				TraceID:   traceID,
			},
			func(ctx context.Context) error {
				current, err := a.platform.Identity.Authorize(ctx, principal, "operator")
				if err != nil {
					return err
				}
				if current.Audience != "admin" {
					return platformerr.Contract(403, "auth.forbidden", nil)
				}
				return nil
			},
			func(ctx context.Context) (idempotency.CommandOutcome, error) {
				db, err := a.platform.UoW.Require(ctx)
				if err != nil {
					return idempotency.CommandOutcome{}, err
				}
				res := db.Exec(
					`UPDATE platform_log_settings
					 SET log_level = ?, retention_days = ?, project_logs_enabled = ?, revision = revision + 1, updated_by = ?, updated_at = clock_timestamp()
					 WHERE id = 1 AND revision = ?`,
					wire.LogLevel, wire.RetentionDays, *wire.ProjectLogsEnabled, principal.UserID, wire.ExpectedRevision,
				)
				if res.Error != nil {
					return idempotency.CommandOutcome{}, res.Error
				}
				if res.RowsAffected == 0 {
					return idempotency.CommandOutcome{}, platformerr.Contract(409, "platform.version_conflict", nil)
				}
				newRev := wire.ExpectedRevision + 1
				revStr := strconv.Itoa(newRev)
				daysStr := strconv.Itoa(wire.RetentionDays)
				enabledStr := strconv.FormatBool(*wire.ProjectLogsEnabled)
				levelVal := wire.LogLevel
				if _, err := a.platform.Audit.Append(ctx, audit.Record{
					TenantID:  principal.TenantID,
					ActorID:   &principal.UserID,
					Audience:  principal.Audience,
					Action:    audit.ActionLogSettingsUpdated,
					Outcome:   "succeeded",
					RequestID: requestID,
					TraceID:   traceID,
					SafeChanges: []audit.SafeChange{
						{Field: "log_level", After: &levelVal},
						{Field: "retention_days", After: &daysStr},
						{Field: "project_logs_enabled", After: &enabledStr},
						{Field: "revision", After: &revStr},
					},
				}); err != nil {
					return idempotency.CommandOutcome{}, err
				}
				payload := gin.H{
					"log_level":                    wire.LogLevel,
					"retention_days":               wire.RetentionDays,
					"project_logs_enabled":         *wire.ProjectLogsEnabled,
					"revision":                     newRev,
					"runtime_log_level":            wire.LogLevel,
					"runtime_retention_days":       wire.RetentionDays,
					"runtime_project_logs_enabled": *wire.ProjectLogsEnabled,
				}
				raw, err := json.Marshal(payload)
				return idempotency.CommandOutcome{Commit: true, Result: idempotency.Result{Status: http.StatusOK, Body: raw}}, err
			},
		)
		if err != nil {
			response.Fail(c, err)
			return
		}
		if result.Status == http.StatusOK && !result.Replay {
			newRev := wire.ExpectedRevision + 1
			a.logSettingsMu.Lock()
			if newRev > a.logSettingsRev {
				a.logSettingsRev = newRev
				logger.ApplyRuntimeSettings(wire.LogLevel, wire.RetentionDays, *wire.ProjectLogsEnabled)
			}
			a.logSettingsMu.Unlock()
		}
		for key, value := range result.Headers() {
			c.Header(key, value)
		}
		c.Data(result.Status, "application/json; charset=utf-8", result.Body)
	})

	engine.POST("/v1/platform/logs/purge", func(c *gin.Context) {
		var wire struct {
			Mode          string  `json:"mode"`
			OlderThanDays *int    `json:"older_than_days"`
			Before        *string `json:"before"`
			Level         string  `json:"level"`
			Domain        string  `json:"domain"`
		}
		if err := httpguard.DecodeJSON(c, &wire); err != nil {
			response.Fail(c, err)
			return
		}
		wire.Mode = strings.TrimSpace(wire.Mode)
		wire.Level = strings.ToUpper(strings.TrimSpace(wire.Level))
		wire.Domain = strings.TrimSpace(wire.Domain)
		if wire.Level != "" && wire.Level != "DEBUG" && wire.Level != "INFO" && wire.Level != "WARN" && wire.Level != "ERROR" {
			response.Fail(c, platformerr.Contract(400, "platform.validation_failed", nil))
			return
		}
		if utf8.RuneCountInString(wire.Domain) > 80 {
			response.Fail(c, platformerr.Contract(400, "platform.validation_failed", nil))
			return
		}

		var beforeUTC *time.Time
		switch wire.Mode {
		case "older_than_days":
			if wire.OlderThanDays == nil || *wire.OlderThanDays < 1 || *wire.OlderThanDays > 365 {
				response.Fail(c, platformerr.Contract(400, "platform.validation_failed", nil))
				return
			}
			cutoff := timeutil.Now().UTC().AddDate(0, 0, -*wire.OlderThanDays)
			beforeUTC = &cutoff
		case "before":
			if wire.Before == nil || !strings.HasSuffix(*wire.Before, "Z") {
				response.Fail(c, platformerr.Contract(400, "platform.validation_failed", nil))
				return
			}
			ts, err := time.Parse(time.RFC3339Nano, *wire.Before)
			if err != nil {
				response.Fail(c, platformerr.Contract(400, "platform.validation_failed", nil))
				return
			}
			utc := ts.UTC()
			beforeUTC = &utc
		case "all":
		default:
			response.Fail(c, platformerr.Contract(400, "platform.validation_failed", nil))
			return
		}

		principal, ok := a.authenticate(c, "admin")
		if !ok {
			return
		}
		if !a.sessionOrigin(c, "admin", false) {
			return
		}
		if err := a.platform.Identity.ValidateCSRF(c.Request.Context(), principal, c.GetHeader("X-CSRF-Token")); err != nil {
			response.Fail(c, err)
			return
		}

		requestID, traceID := response.IDs(c)
		var deletedCount int64
		err := a.platform.UoW.Within(c.Request.Context(), func(ctx context.Context) error {
			current, err := a.platform.Identity.Authorize(ctx, principal, "operator")
			if err != nil {
				return err
			}
			if current.Audience != "admin" {
				return platformerr.Contract(403, "auth.forbidden", nil)
			}
			db, err := a.platform.UoW.Require(ctx)
			if err != nil {
				return err
			}
			query := "DELETE FROM platform_project_logs WHERE tenant_id = ?"
			args := []any{current.TenantID}
			if beforeUTC != nil {
				query += " AND created_at < ?"
				args = append(args, *beforeUTC)
			}
			if wire.Level != "" {
				query += " AND level = ?"
				args = append(args, wire.Level)
			}
			if wire.Domain != "" {
				query += " AND domain = ?"
				args = append(args, wire.Domain)
			}
			res := db.Exec(query, args...)
			if res.Error != nil {
				return res.Error
			}
			deletedCount = res.RowsAffected
			countStr := strconv.FormatInt(deletedCount, 10)
			modeVal := wire.Mode
			_, err = a.platform.Audit.Append(ctx, audit.Record{
				TenantID:  current.TenantID,
				ActorID:   &current.UserID,
				Audience:  current.Audience,
				Action:    audit.ActionProjectLogsPurged,
				Outcome:   "succeeded",
				RequestID: requestID,
				TraceID:   traceID,
				SafeChanges: []audit.SafeChange{
					{Field: "mode", After: &modeVal},
					{Field: "deleted_count", After: &countStr},
				},
			})
			return err
		})
		if err != nil {
			response.Fail(c, err)
			return
		}
		response.OK(c, http.StatusOK, gin.H{
			"deleted_count": deletedCount,
			"source":        "project",
		})
	})
}

func parseUnifiedLogQuery(c *gin.Context, allowPagination bool) (unifiedLogQuery, map[string]string, error) {
	params := c.Request.URL.Query()
	allowed := map[string]bool{
		"source":     true,
		"level":      true,
		"domain":     true,
		"operation":  true,
		"action":     true,
		"outcome":    true,
		"trace_id":   true,
		"request_id": true,
		"status_min": true,
		"search":     true,
		"from":       true,
		"to":         true,
	}
	if allowPagination {
		allowed["limit"] = true
		allowed["cursor"] = true
	}
	for key, values := range params {
		if !allowed[key] || len(values) != 1 {
			return unifiedLogQuery{}, nil, platformerr.Contract(400, "platform.validation_failed", nil)
		}
	}

	q := unifiedLogQuery{
		Limit:     unifiedLogsDefaultLimit,
		Source:    strings.TrimSpace(params.Get("source")),
		Level:     strings.TrimSpace(params.Get("level")),
		Domain:    strings.TrimSpace(params.Get("domain")),
		Operation: strings.TrimSpace(params.Get("operation")),
		Action:    strings.TrimSpace(params.Get("action")),
		Outcome:   strings.TrimSpace(params.Get("outcome")),
		TraceID:   strings.ToLower(strings.TrimSpace(params.Get("trace_id"))),
		RequestID: strings.TrimSpace(params.Get("request_id")),
		Search:    strings.TrimSpace(params.Get("search")),
	}
	if q.Source == "all" {
		q.Source = ""
	}
	if q.Source != "" && q.Source != "project" && q.Source != "audit" {
		return unifiedLogQuery{}, nil, platformerr.Contract(400, "platform.validation_failed", nil)
	}
	if q.Level != "" && q.Level != "DEBUG" && q.Level != "INFO" && q.Level != "WARN" && q.Level != "ERROR" {
		return unifiedLogQuery{}, nil, platformerr.Contract(400, "platform.validation_failed", nil)
	}
	if q.Outcome != "" && q.Outcome != "succeeded" && q.Outcome != "denied" && q.Outcome != "failed" {
		return unifiedLogQuery{}, nil, platformerr.Contract(400, "platform.validation_failed", nil)
	}
	if utf8.RuneCountInString(q.Domain) > 80 || utf8.RuneCountInString(q.Operation) > 160 ||
		utf8.RuneCountInString(q.Action) > 100 || utf8.RuneCountInString(q.Search) > 200 ||
		len(q.Search) > 800 || strings.ContainsAny(q.Search, "\x00\r\n") {
		return unifiedLogQuery{}, nil, platformerr.Contract(400, "platform.validation_failed", nil)
	}
	if q.TraceID != "" {
		if len(q.TraceID) != 32 {
			return unifiedLogQuery{}, nil, platformerr.Contract(400, "platform.validation_failed", nil)
		}
		for _, ch := range q.TraceID {
			if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f')) {
				return unifiedLogQuery{}, nil, platformerr.Contract(400, "platform.validation_failed", nil)
			}
		}
	}
	if q.RequestID != "" && !scope.ValidID(q.RequestID) {
		return unifiedLogQuery{}, nil, platformerr.Contract(400, "platform.validation_failed", nil)
	}
	if rawStatus := strings.TrimSpace(params.Get("status_min")); rawStatus != "" {
		n, err := strconv.Atoi(rawStatus)
		if err != nil || n < 100 || n > 599 {
			return unifiedLogQuery{}, nil, platformerr.Contract(400, "platform.validation_failed", nil)
		}
		q.StatusMin = &n
	}
	if allowPagination {
		if rawLimit := strings.TrimSpace(params.Get("limit")); rawLimit != "" {
			n, err := strconv.Atoi(rawLimit)
			if err != nil || n < 1 || n > unifiedLogsMaxLimit {
				return unifiedLogQuery{}, nil, platformerr.Contract(400, "platform.validation_failed", nil)
			}
			q.Limit = n
		}
	}

	for _, pair := range []struct {
		raw string
		dst **time.Time
	}{
		{params.Get("from"), &q.From},
		{params.Get("to"), &q.To},
	} {
		if pair.raw == "" {
			continue
		}
		ts, err := time.Parse(time.RFC3339Nano, pair.raw)
		if err != nil || !strings.HasSuffix(pair.raw, "Z") {
			return unifiedLogQuery{}, nil, platformerr.Contract(400, "platform.validation_failed", nil)
		}
		utc := ts.UTC()
		*pair.dst = &utc
	}
	if q.From != nil && q.To != nil && q.From.After(*q.To) {
		return unifiedLogQuery{}, nil, platformerr.Contract(400, "platform.validation_failed", nil)
	}

	rawFilterMap := map[string]string{
		"source":     q.Source,
		"level":      q.Level,
		"domain":     q.Domain,
		"operation":  q.Operation,
		"action":     q.Action,
		"outcome":    q.Outcome,
		"trace_id":   q.TraceID,
		"request_id": q.RequestID,
		"status_min": params.Get("status_min"),
		"search":     q.Search,
		"from":       params.Get("from"),
		"to":         params.Get("to"),
	}
	return q, rawFilterMap, nil
}

func queryUnifiedLogs(db *gorm.DB, tenantID string, q unifiedLogQuery, exportMode bool) ([]PlatformLogEntry, bool, error) {
	now := timeutil.Now()
	retentionDays := logger.GetRetentionDays()
	retainedFrom := timeutil.InBeijing(now).AddDate(0, 0, -retentionDays).UTC()
	retainedTo := now.UTC()

	var from, to time.Time
	if exportMode {
		to = retainedTo
		if q.To != nil {
			to = q.To.UTC()
		}
		from = timeutil.InBeijing(to).AddDate(0, 0, -unifiedLogsExportMaxDays).UTC()
		if q.From != nil {
			from = q.From.UTC()
		}
		if from.After(to) {
			return nil, false, platformerr.Contract(400, "platform.validation_failed", nil)
		}
		if from.Before(timeutil.InBeijing(to).AddDate(0, 0, -unifiedLogsExportMaxDays).UTC()) {
			return nil, false, platformerr.Contract(422, "platform.audit_export_limit_exceeded", nil)
		}
		if from.Before(retainedFrom) {
			from = retainedFrom
		}
		if to.After(retainedTo) {
			to = retainedTo
		}
	} else {
		from = retainedFrom
		if q.From != nil && q.From.After(from) {
			from = q.From.UTC()
		}
		to = retainedTo
		if q.To != nil && q.To.Before(to) {
			to = q.To.UTC()
		}
	}
	if from.After(to) {
		return []PlatformLogEntry{}, false, nil
	}

	includeProject := q.Source == "" || q.Source == "project"
	includeAudit := q.Source == "" || q.Source == "audit"
	// Narrow sources immediately when caller requests source-exclusive filters.
	if q.Action != "" || q.Outcome != "" {
		includeProject = false
	}
	if q.Operation != "" || q.StatusMin != nil {
		includeAudit = false
	}
	if !includeProject && !includeAudit {
		return []PlatformLogEntry{}, false, nil
	}

	var parts []string
	var args []any

	if includeProject {
		parts = append(parts, `SELECT
			id::text AS id,
			'project'::text AS source,
			created_at,
			level::text AS level,
			COALESCE(request_id::text, '') AS request_id,
			COALESCE(trace_id, '') AS trace_id,
			domain::text AS domain,
			event::text AS event,
			operation::text AS operation,
			error_code::text AS error_code,
			status::integer AS status,
			duration_ms::bigint AS duration_ms,
			NULL::text AS actor_id,
			NULL::text AS audience,
			NULL::text AS action,
			NULL::text AS outcome,
			NULL::text AS resource_id,
			'[]'::jsonb AS safe_changes
		FROM platform_project_logs
		WHERE tenant_id = ? AND created_at >= ? AND created_at <= ?`)
		args = append(args, tenantID, from, to)
	}
	if includeAudit {
		parts = append(parts, `SELECT
			id::text AS id,
			'audit'::text AS source,
			created_at,
			CASE outcome WHEN 'failed' THEN 'ERROR' WHEN 'denied' THEN 'WARN' ELSE 'INFO' END AS level,
			request_id::text AS request_id,
			trace_id::text AS trace_id,
			split_part(action, '.', 1)::text AS domain,
			action::text AS event,
			''::text AS operation,
			''::text AS error_code,
			NULL::integer AS status,
			NULL::bigint AS duration_ms,
			actor_id::text AS actor_id,
			audience::text AS audience,
			action::text AS action,
			outcome::text AS outcome,
			resource_id::text AS resource_id,
			safe_changes
		FROM platform_audit_events
		WHERE tenant_id = ? AND created_at >= ? AND created_at <= ?`)
		args = append(args, tenantID, from, to)
	}

	sqlQuery := "SELECT id, source, created_at, level, request_id, trace_id, domain, event, operation, error_code, status, duration_ms, actor_id, audience, action, outcome, resource_id, safe_changes FROM (" + strings.Join(parts, " UNION ALL ") + ") unified WHERE 1=1"
	if q.Level != "" {
		sqlQuery += " AND level = ?"
		args = append(args, q.Level)
	}
	if q.Domain != "" {
		sqlQuery += " AND domain = ?"
		args = append(args, q.Domain)
	}
	if q.Operation != "" {
		sqlQuery += " AND operation = ?"
		args = append(args, q.Operation)
	}
	if q.Action != "" {
		sqlQuery += " AND action = ?"
		args = append(args, q.Action)
	}
	if q.Outcome != "" {
		sqlQuery += " AND outcome = ?"
		args = append(args, q.Outcome)
	}
	if q.TraceID != "" {
		sqlQuery += " AND trace_id = ?"
		args = append(args, q.TraceID)
	}
	if q.RequestID != "" {
		sqlQuery += " AND request_id = ?"
		args = append(args, q.RequestID)
	}
	if q.StatusMin != nil {
		sqlQuery += " AND status >= ?"
		args = append(args, *q.StatusMin)
	}
	if q.Search != "" {
		sqlQuery += ` AND (
			strpos(lower(event), lower(?)) > 0 OR
			strpos(lower(operation), lower(?)) > 0 OR
			strpos(lower(error_code), lower(?)) > 0 OR
			strpos(lower(domain), lower(?)) > 0 OR
			strpos(lower(COALESCE(action, '')), lower(?)) > 0 OR
			strpos(lower(COALESCE(outcome, '')), lower(?)) > 0 OR
			strpos(lower(request_id), lower(?)) > 0 OR
			strpos(lower(trace_id), lower(?)) > 0
		)`
		for i := 0; i < 8; i++ {
			args = append(args, q.Search)
		}
	}
	if q.BeforeAt != nil {
		sqlQuery += " AND (created_at, source, id::uuid) < (?, ?, ?::uuid)"
		args = append(args, q.BeforeAt.UTC(), q.BeforeSrc, q.BeforeID)
	}

	limit := q.Limit
	if exportMode {
		limit = unifiedLogsExportMaxRows
	}
	sqlQuery += " ORDER BY created_at DESC, source DESC, id DESC LIMIT ?"
	args = append(args, limit+1)

	var rows []unifiedLogRow
	if err := db.Raw(sqlQuery, args...).Scan(&rows).Error; err != nil {
		return nil, false, err
	}
	if exportMode && len(rows) > unifiedLogsExportMaxRows {
		return nil, false, platformerr.Contract(422, "platform.audit_export_limit_exceeded", nil)
	}

	hasMore := !exportMode && len(rows) > limit
	if hasMore {
		rows = rows[:limit]
	}

	items := make([]PlatformLogEntry, 0, len(rows))
	for _, row := range rows {
		changes := []audit.SafeChange{}
		if len(row.SafeChanges) > 0 && row.SafeChanges[0] == '[' {
			var parsed []audit.SafeChange
			if json.Unmarshal(row.SafeChanges, &parsed) == nil && parsed != nil {
				changes = parsed
			}
		}
		items = append(items, PlatformLogEntry{
			ID:          row.ID,
			Source:      row.Source,
			CreatedAt:   row.CreatedAt.UTC(),
			Level:       row.Level,
			RequestID:   row.RequestID,
			TraceID:     row.TraceID,
			Domain:      row.Domain,
			Event:       row.Event,
			Operation:   row.Operation,
			ErrorCode:   row.ErrorCode,
			Status:      row.Status,
			DurationMS:  row.DurationMS,
			ActorID:     row.ActorID,
			Audience:    row.Audience,
			Action:      row.Action,
			Outcome:     row.Outcome,
			ResourceID:  row.ResourceID,
			SafeChanges: changes,
		})
	}
	return items, hasMore, nil
}
