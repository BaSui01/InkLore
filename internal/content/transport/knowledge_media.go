package transport

import (
	a "InkLore/internal/content/application"
	d "InkLore/internal/content/domain"
	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/httpguard"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/response"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

func kmPrincipal(c *gin.Context, km *a.KnowledgeMediaService) (identity.Principal, error) {
	header := c.GetHeader("Authorization")
	if !strings.HasPrefix(header, "Bearer ") || len(strings.TrimPrefix(header, "Bearer ")) == 0 {
		return identity.Principal{}, pe.Contract(401, "auth.unauthenticated", nil)
	}
	return km.Authenticate(c.Request.Context(), strings.TrimPrefix(header, "Bearer "))
}

func kmLimitQuery(c *gin.Context, def int) (int, error) {
	raw, ok := c.GetQuery("limit")
	if !ok {
		return def, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > 100 {
		return 0, invalid()
	}
	return n, nil
}

// RegisterKnowledgeMediaRoutes registers novel media asset and knowledge base HTTP endpoints.
func RegisterKnowledgeMediaRoutes(r gin.IRoutes, km *a.KnowledgeMediaService) {
	if r == nil || km == nil {
		return
	}

	r.GET("/v1/content/novels/:novel_id/media", func(c *gin.Context) {
		p, err := kmPrincipal(c, km)
		if err != nil {
			response.Fail(c, err)
			return
		}
		if err := parameters(c, "kind", "limit"); err != nil {
			response.Fail(c, err)
			return
		}
		limit, err := kmLimitQuery(c, 50)
		if err != nil {
			response.Fail(c, err)
			return
		}
		out, err := km.ListMedia(c.Request.Context(), p, c.Param("novel_id"), c.Query("kind"), limit)
		if err != nil {
			response.Fail(c, err)
			return
		}
		response.OK(c, 200, out)
	})

	r.DELETE("/v1/content/novels/:novel_id/media/:asset_id", func(c *gin.Context) {
		p, err := kmPrincipal(c, km)
		if err != nil {
			response.Fail(c, err)
			return
		}
		if err := parameters(c); err != nil {
			response.Fail(c, err)
			return
		}
		if err := km.DeleteMedia(c.Request.Context(), p, c.Param("novel_id"), c.Param("asset_id")); err != nil {
			response.Fail(c, err)
			return
		}
		response.OK(c, 200, map[string]any{"deleted": true, "id": c.Param("asset_id")})
	})

	listKnowledge := func(novelScoped bool) gin.HandlerFunc {
		return func(c *gin.Context) {
			p, err := kmPrincipal(c, km)
			if err != nil {
				response.Fail(c, err)
				return
			}
			allowed := []string{"category", "pinned", "q", "limit", "scope"}
			if err := parameters(c, allowed...); err != nil {
				response.Fail(c, err)
				return
			}
			limit, err := kmLimitQuery(c, 50)
			if err != nil {
				response.Fail(c, err)
				return
			}
			var pinnedOnly *bool
			if raw, ok := c.GetQuery("pinned"); ok {
				if raw != "true" && raw != "false" {
					response.Fail(c, invalid())
					return
				}
				v := raw == "true"
				pinnedOnly = &v
			}
			var novelID *string
			scopeOnlyNovel := false
			if novelScoped {
				id := c.Param("novel_id")
				novelID = &id
				scopeOnlyNovel = c.Query("scope") != "all"
			}
			out, err := km.ListKnowledgeDocs(c.Request.Context(), p, novelID, scopeOnlyNovel, c.Query("category"), pinnedOnly, c.Query("q"), limit)
			if err != nil {
				response.Fail(c, err)
				return
			}
			response.OK(c, 200, out)
		}
	}

	createKnowledge := func(novelScoped bool) gin.HandlerFunc {
		return func(c *gin.Context) {
			p, err := kmPrincipal(c, km)
			if err != nil {
				response.Fail(c, err)
				return
			}
			if err := parameters(c); err != nil {
				response.Fail(c, err)
				return
			}
			var req d.CreateKnowledgeDoc
			if err := httpguard.DecodeJSON(c, &req); err != nil {
				response.Fail(c, err)
				return
			}
			if novelScoped {
				id := c.Param("novel_id")
				req.NovelID = &id
			}
			out, err := km.CreateKnowledgeDoc(c.Request.Context(), p, req)
			if err != nil {
				response.Fail(c, err)
				return
			}
			response.OK(c, 201, out)
		}
	}

	r.GET("/v1/content/novels/:novel_id/knowledge", listKnowledge(true))
	r.POST("/v1/content/novels/:novel_id/knowledge", createKnowledge(true))
	r.GET("/v1/content/knowledge", listKnowledge(false))
	r.POST("/v1/content/knowledge", createKnowledge(false))

	r.GET("/v1/content/knowledge/:doc_id", func(c *gin.Context) {
		p, err := kmPrincipal(c, km)
		if err != nil {
			response.Fail(c, err)
			return
		}
		if err := parameters(c); err != nil {
			response.Fail(c, err)
			return
		}
		out, err := km.GetKnowledgeDoc(c.Request.Context(), p, c.Param("doc_id"), nil)
		if err != nil {
			response.Fail(c, err)
			return
		}
		response.OK(c, 200, out)
	})

	r.PUT("/v1/content/knowledge/:doc_id", func(c *gin.Context) {
		p, err := kmPrincipal(c, km)
		if err != nil {
			response.Fail(c, err)
			return
		}
		if err := parameters(c); err != nil {
			response.Fail(c, err)
			return
		}
		var req d.UpdateKnowledgeDoc
		if err := httpguard.DecodeJSON(c, &req); err != nil {
			response.Fail(c, err)
			return
		}
		out, err := km.UpdateKnowledgeDoc(c.Request.Context(), p, c.Param("doc_id"), req, nil)
		if err != nil {
			response.Fail(c, err)
			return
		}
		response.OK(c, 200, out)
	})

	r.DELETE("/v1/content/knowledge/:doc_id", func(c *gin.Context) {
		p, err := kmPrincipal(c, km)
		if err != nil {
			response.Fail(c, err)
			return
		}
		if err := parameters(c, "expected_revision"); err != nil {
			response.Fail(c, err)
			return
		}
		rev, err := httpguard.QueryRevision(c)
		if err != nil {
			response.Fail(c, err)
			return
		}
		if err := km.DeleteKnowledgeDoc(c.Request.Context(), p, c.Param("doc_id"), rev); err != nil {
			response.Fail(c, err)
			return
		}
		response.OK(c, 200, map[string]any{"deleted": true, "id": c.Param("doc_id")})
	})

	r.POST("/v1/content/knowledge/search", func(c *gin.Context) {
		p, err := kmPrincipal(c, km)
		if err != nil {
			response.Fail(c, err)
			return
		}
		if err := parameters(c); err != nil {
			response.Fail(c, err)
			return
		}
		var req d.KnowledgeSearchRequest
		if err := httpguard.DecodeJSON(c, &req); err != nil {
			response.Fail(c, err)
			return
		}
		out, err := km.SearchKnowledge(c.Request.Context(), p, req)
		if err != nil {
			response.Fail(c, err)
			return
		}
		response.OK(c, 200, out)
	})
}
