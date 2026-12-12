package app

import (
	"context"
	"strconv"
	"strings"

	"InkLore/internal/platform/audit"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/logger"
	"InkLore/internal/platform/membership"

	"github.com/google/uuid"
)

func correlation(ctx context.Context) (string, string) {
	requestID, _ := ctx.Value(logger.RequestIDKey).(string)
	traceID, _ := ctx.Value(logger.TraceIDKey).(string)
	if requestID == "" {
		requestID = uuid.NewString()
	}
	if traceID == "" {
		traceID = strings.ReplaceAll(uuid.NewString(), "-", "")
	}
	return requestID, traceID
}
func identityAudit(store *audit.Store) func(context.Context, identity.Event) error {
	return func(ctx context.Context, event identity.Event) error {
		p := event.Principal
		if p.TenantID == "" || p.UserID == "" {
			return nil
		}
		requestID, traceID := correlation(ctx)
		var resourceID *string
		if event.ResourceID != "" {
			resourceID = &event.ResourceID
		} else if p.SessionID != "" {
			resourceID = &p.SessionID
		}
		var changes []audit.SafeChange
		if p.SessionID != "" {
			changes = []audit.SafeChange{{Field: "session_id", After: &p.SessionID}}
		}
		_, err := store.Append(ctx, audit.Record{
			TenantID:    p.TenantID,
			ActorID:     &p.UserID,
			Audience:    p.Audience,
			Action:      event.Action,
			Outcome:     event.Outcome,
			ResourceID:  resourceID,
			RequestID:   requestID,
			TraceID:     traceID,
			SafeChanges: changes,
		})
		return err
	}
}
func (a *App) auditMemberCommand(ctx context.Context, p identity.Principal, path, id string, value any) error {
	action := audit.ActionUpdateMember
	changes := []audit.SafeChange{}
	switch result := value.(type) {
	case membership.Member:
		if id == "" {
			action = audit.ActionCreateMember
			id = result.ID
		}
		roles, err := audit.RolesValue(result.Roles)
		if err != nil {
			return err
		}
		revision := strconv.FormatInt(result.Revision, 10)
		changes = append(changes, audit.SafeChange{Field: "roles", After: &roles}, audit.SafeChange{Field: "status", After: &result.Status}, audit.SafeChange{Field: "revision", After: &revision}, audit.SafeChange{Field: "user_id", After: &result.UserID})
	case membership.RevokeSessions:
		action = audit.ActionRevokeSessions
		if strings.HasSuffix(path, "/reset-password") {
			action = audit.ActionResetPassword
		}
		count := strconv.FormatInt(result.RevokedCount, 10)
		revision := strconv.FormatInt(result.Revision, 10)
		changes = append(changes, audit.SafeChange{Field: "revoked_count", After: &count}, audit.SafeChange{Field: "revision", After: &revision})
	}
	requestID, traceID := correlation(ctx)
	_, err := a.platform.Audit.Append(ctx, audit.Record{TenantID: p.TenantID, ActorID: &p.UserID, Audience: p.Audience, Action: action, Outcome: "succeeded", ResourceID: &id, RequestID: requestID, TraceID: traceID, SafeChanges: changes})
	return err
}
