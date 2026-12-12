package http

import (
	"context"
	"encoding/json"
	"errors"

	d "InkLore/internal/agent/domain"
	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/idempotency"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/response"

	"github.com/gin-gonic/gin"
)

func (h *Handler) listApprovals(c *gin.Context) {
	p, ok := h.authenticate(c, "creator", false)
	if !ok {
		return
	}
	if h.Approvals == nil {
		response.Fail(c, bad())
		return
	}

	q, binding, err := h.runPageQuery(c, p, "agent_list_approvals", "pending")
	if err != nil {
		response.Fail(c, err)
		return
	}

	items, nextCursor, hasMore, err := h.Approvals.ListApprovals(c.Request.Context(), p, q)
	if err != nil {
		response.Fail(c, err)
		return
	}
	nextCursor, err = h.encodeRunPagePosition(binding, nextCursor)
	if err != nil {
		response.Fail(c, err)
		return
	}

	response.OK(c, 200, d.ApprovalPage{
		Items:      items,
		NextCursor: nextCursor,
		HasMore:    hasMore,
	})
}

func (h *Handler) getApproval(c *gin.Context) {
	p, ok := h.authenticate(c, "creator", false)
	if !ok {
		return
	}
	if h.Approvals == nil {
		response.Fail(c, bad())
		return
	}

	id := c.Param("approval_id")
	view, err := h.Approvals.GetApproval(c.Request.Context(), p, id)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, 200, view)
}

func (h *Handler) approveApproval(c *gin.Context) {
	p, ok := h.authenticate(c, "creator", true)
	if !ok {
		return
	}
	if h.Approvals == nil {
		response.Fail(c, bad())
		return
	}

	id := c.Param("approval_id")
	input, raw, err := readStrictJSON[d.ApprovalDecisionInput](c)
	if err != nil {
		response.Fail(c, err)
		return
	}

	h.commandOutcome(c, p, raw, func(ctx context.Context, current identity.Principal) error {
		approval, err := h.Approvals.GetApproval(ctx, current, id)
		if err != nil {
			return err
		}
		_, err = h.Runs.GetRun(ctx, current, approval.RunID)
		return err
	}, func(ctx context.Context) (idempotency.CommandOutcome, error) {
		return approvalCommandOutcome(h.Approvals.Approve(ctx, p, id, input, c.GetHeader("Idempotency-Key")))
	})
}

func (h *Handler) rejectApproval(c *gin.Context) {
	p, ok := h.authenticate(c, "creator", true)
	if !ok {
		return
	}
	if h.Approvals == nil {
		response.Fail(c, bad())
		return
	}

	id := c.Param("approval_id")
	input, raw, err := readStrictJSON[d.ApprovalDecisionInput](c)
	if err != nil {
		response.Fail(c, err)
		return
	}

	h.commandOutcome(c, p, raw, func(ctx context.Context, current identity.Principal) error {
		approval, err := h.Approvals.GetApproval(ctx, current, id)
		if err != nil {
			return err
		}
		_, err = h.Runs.GetRun(ctx, current, approval.RunID)
		return err
	}, func(ctx context.Context) (idempotency.CommandOutcome, error) {
		return approvalCommandOutcome(h.Approvals.Reject(ctx, p, id, input, c.GetHeader("Idempotency-Key")))
	})
}

func approvalCommandOutcome(view *d.ApprovalView, err error) (idempotency.CommandOutcome, error) {
	if err != nil {
		var appErr *pe.AppError
		if errors.As(err, &appErr) && (appErr.Code == "agent.approval_source_changed" || appErr.Code == "agent.approval_expired") {
			return idempotency.CommandOutcome{Commit: true, PublicError: appErr}, nil
		}
		return idempotency.CommandOutcome{}, err
	}
	data, err := json.Marshal(view)
	return idempotency.CommandOutcome{Commit: true, Result: idempotency.Result{Status: 200, Body: data}}, err
}
