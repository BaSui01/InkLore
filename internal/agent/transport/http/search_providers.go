package http

import (
	"context"

	a "InkLore/internal/agent/application"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/response"

	"github.com/gin-gonic/gin"
)

func (h *Handler) listSearchProviders(c *gin.Context) {
	p, ok := h.authenticate(c, "admin", false)
	if !ok {
		return
	}
	page, err := h.Service.ListSearchProviders(c.Request.Context(), p)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, 200, page)
}

func (h *Handler) createSearchProvider(c *gin.Context) {
	p, ok := h.authenticate(c, "admin", true)
	if !ok {
		return
	}
	input, raw, err := readStrictJSON[a.SearchProviderInput](c)
	if err != nil {
		response.Fail(c, err)
		return
	}
	h.command(c, p, raw, 201, func(ctx context.Context, current identity.Principal) error {
		return h.Service.AuthorizeAdmin(current, true)
	}, func(ctx context.Context) (any, error) {
		return h.Service.CreateSearchProvider(ctx, p, input)
	})
}

func (h *Handler) updateSearchProvider(c *gin.Context) {
	p, ok := h.authenticate(c, "admin", true)
	if !ok {
		return
	}
	id := c.Param("provider_id")
	input, raw, err := readStrictJSON[a.SearchProviderUpdate](c)
	if err != nil {
		response.Fail(c, err)
		return
	}
	h.command(c, p, raw, 200, func(ctx context.Context, current identity.Principal) error {
		return h.Service.AuthorizeAdmin(current, true)
	}, func(ctx context.Context) (any, error) {
		return h.Service.UpdateSearchProvider(ctx, p, id, input)
	})
}

func (h *Handler) deleteSearchProvider(c *gin.Context) {
	p, ok := h.authenticate(c, "admin", true)
	if !ok {
		return
	}
	id := c.Param("provider_id")
	rev, err := parseQueryRevision(c)
	if err != nil {
		response.Fail(c, err)
		return
	}
	h.command(c, p, []byte("{}"), 200, func(ctx context.Context, current identity.Principal) error {
		return h.Service.AuthorizeAdmin(current, true)
	}, func(ctx context.Context) (any, error) {
		return h.Service.DeleteSearchProvider(ctx, p, id, rev)
	})
}

func (h *Handler) testSearchProvider(c *gin.Context) {
	p, ok := h.authenticate(c, "admin", true)
	if !ok {
		return
	}
	input, _, err := readStrictJSON[a.SearchProviderTestInput](c)
	if err != nil {
		response.Fail(c, err)
		return
	}
	res, err := h.Service.TestWebSearch(c.Request.Context(), p, input)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, 200, res)
}
