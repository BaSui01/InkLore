package http

import (
	"context"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/response"
	"github.com/gin-gonic/gin"
)

type savePreferencesInput struct {
	Items []d.CreatorAgentPreference `json:"items"`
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
	items, err := h.Runs.ListCreatorAgentPreferences(c.Request.Context(), p)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, 200, map[string]any{"items": items})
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
		saved, saveErr := h.Runs.SaveCreatorAgentPreferences(ctx, p, input.Items)
		if saveErr != nil {
			return nil, saveErr
		}
		return map[string]any{"items": saved}, nil
	})
}
