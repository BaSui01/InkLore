package app

import (
	"net/http"
	"strings"

	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/httpguard"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/response"

	"github.com/gin-gonic/gin"
)

func (a *App) registerProfileRoutes(engine *gin.Engine) {
	engine.GET("/v1/auth/profile", a.getProfile)
	engine.PUT("/v1/auth/profile", a.updateProfile)
}

func (a *App) authenticateAnyAudience(c *gin.Context) (identity.Principal, bool) {
	header := c.GetHeader("Authorization")
	if !strings.HasPrefix(header, "Bearer ") || strings.Count(header, " ") != 1 {
		response.Fail(c, pe.Contract(401, "auth.unauthenticated", nil))
		return identity.Principal{}, false
	}
	token := strings.TrimPrefix(header, "Bearer ")
	p, err := a.platform.Identity.Authenticate(c.Request.Context(), token, "either")
	if err != nil {
		response.Fail(c, err)
		return identity.Principal{}, false
	}
	return p, true
}

func (a *App) getProfile(c *gin.Context) {
	p, ok := a.authenticateAnyAudience(c)
	if !ok {
		return
	}
	if len(c.Request.URL.Query()) != 0 {
		response.Fail(c, pe.Contract(400, "platform.validation_failed", nil))
		return
	}
	profile, err := a.platform.Identity.GetProfile(c.Request.Context(), p)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, http.StatusOK, profile)
}

func (a *App) updateProfile(c *gin.Context) {
	p, ok := a.authenticateAnyAudience(c)
	if !ok {
		return
	}
	if len(c.Request.URL.Query()) != 0 {
		response.Fail(c, pe.Contract(400, "platform.validation_failed", nil))
		return
	}
	var input identity.UpdateProfileInput
	if err := httpguard.DecodeJSON(c, &input); err != nil {
		response.Fail(c, err)
		return
	}
	profile, err := a.platform.Identity.UpdateProfile(c.Request.Context(), p, input)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, http.StatusOK, profile)
}
