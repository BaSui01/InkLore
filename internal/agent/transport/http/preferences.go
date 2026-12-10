package http

import (
	"context"
	"strings"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/response"
	"github.com/gin-gonic/gin"
)

type savePreferencesInput struct {
	NovelID   string                         `json:"novel_id,omitempty"`
	Items     []d.CreatorAgentPreference     `json:"items"`
	Workspace *d.CreatorWorkspacePreferences `json:"workspace,omitempty"`
}

func (h *Handler) listCreatorPreferences(c *gin.Context) {
	p, ok := h.authenticate(c, "creator", false)
	if !ok {
		return
	}
	if h.Runs == nil {
		response.Fail(c, bad())
		return
	}
	novelID := strings.TrimSpace(c.Query("novel_id"))
	bundle, err := h.Runs.GetCreatorPreferencesBundle(c.Request.Context(), p, novelID)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, 200, bundle)
}

func (h *Handler) saveCreatorPreferences(c *gin.Context) {
	p, ok := h.authenticate(c, "creator", true)
	if !ok {
		return
	}
	if h.Runs == nil {
		response.Fail(c, bad())
		return
	}
	input, raw, err := readStrictJSON[savePreferencesInput](c)
	if err != nil {
		response.Fail(c, err)
		return
	}
	h.command(c, p, raw, 200, func(ctx context.Context, current identity.Principal) error {
		return h.Runs.AuthorizeCreator(current)
	}, func(ctx context.Context) (any, error) {
		saved, saveErr := h.Runs.SaveCreatorPreferencesBundle(ctx, p, input.NovelID, input.Items, input.Workspace)
		if saveErr != nil {
			return nil, saveErr
		}
		return saved, nil
	})
}
