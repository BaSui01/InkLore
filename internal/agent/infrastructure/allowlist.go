package infrastructure

import (
	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/config"
	"InkLore/internal/platform/httpguard"
	"InkLore/internal/platform/scope"
	"errors"
	"net"
	"net/url"
	"regexp"
	"strings"
)

var (
	envPattern = regexp.MustCompile("^[A-Z][A-Z0-9_]{0,127}$")

	forbiddenVars = map[string]bool{
		"PATH":                      true,
		"PWD":                       true,
		"HOME":                      true,
		"SHELL":                     true,
		"USER":                      true,
		"LOGNAME":                   true,
		"DATABASE_URL":              true,
		"POSTGRES_PASSWORD":         true,
		"REDIS_URL":                 true,
		"JWT_SECRET":                true,
		"JWT_KEY":                   true,
		"JWT_SIGNING_KEY":           true,
		"CSRF_KEY":                  true,
		"LLM_SECRET_PEPPER":         true,
		"INKLORE_MCP_SECRET_PEPPER": true,
		"MCP_SECRET_PEPPER":         true,
		"SECRET_STORE_KEY":          true,
		"INKLORE_SECRET_STORE_KEY":  true,
		"INKLORE_ADMIN_TOKEN":       true,
		"INKLORE_ADMIN_COOKIE":      true,
		"OPENAI_API_KEY":            true,
		"DEEPSEEK_API_KEY":          true,
		"ANTHROPIC_API_KEY":         true,
		"GEMINI_API_KEY":            true,
		"OLLAMA_HOST":               true,
	}
)

// Only an exact deployment binding can authorize egress. Endpoint, tenant and
// credential are checked together, both at registration and at dispatch.
type mcpTargetKey struct {
	tenant, endpoint string
}

type DeploymentAllowlist struct {
	targets map[mcpTargetKey]config.MCPDeploymentTarget
}

func NewDeploymentAllowlist(cfg *config.Config) (*DeploymentAllowlist, error) {
	a := &DeploymentAllowlist{targets: make(map[mcpTargetKey]config.MCPDeploymentTarget)}
	if cfg == nil {
		return a, nil
	}
	refs := make(map[string]bool)
	for _, target := range cfg.MCPServer.AllowedTargets {
		if !scope.ValidID(target.TenantID) || !validMCPEndpoint(target.Endpoint) {
			return nil, errors.New("invalid MCP deployment tenant or HTTPS endpoint")
		}
		k := mcpTargetKey{target.TenantID, target.Endpoint}
		if _, duplicate := a.targets[k]; duplicate {
			return nil, errors.New("duplicate MCP deployment target")
		}
		if ref := target.EnvRef; ref != "" {
			if refs[ref] || !validMCPEnvRef(ref) {
				return nil, errors.New("invalid or shared MCP deployment credential reference")
			}
			refs[ref] = true
		}
		for name, limits := range target.Tools {
			if strings.TrimSpace(name) != name || name == "" || len(name) > 120 ||
				(limits.SideEffect != string(d.SideEffectReadOnly) && limits.SideEffect != string(d.SideEffectExternal)) ||
				limits.MaxConcurrent < 1 || limits.PerMinute < limits.MaxConcurrent {
				return nil, errors.New("invalid MCP tool policy: require name, read_only or external, and positive concurrency and minute limits")
			}
		}
		a.targets[k] = target
	}
	return a, nil
}

func validMCPEndpoint(endpoint string) bool {
	u, err := url.Parse(endpoint)
	if err != nil || len(endpoint) > 2048 || !strings.HasPrefix(endpoint, "https://") ||
		u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || strings.Contains(endpoint, "#") {
		return false
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if host == "localhost" || strings.HasSuffix(host, ".local") || host == "metadata.google.internal" {
		return false
	}
	ip := net.ParseIP(host)
	return ip == nil || !httpguard.IsBlockedIP(ip)
}

func validMCPEnvRef(ref string) bool {
	if !envPattern.MatchString(ref) || forbiddenVars[ref] ||
		(!strings.HasPrefix(ref, "INKLORE_MCP_") && !strings.HasPrefix(ref, "MCP_")) {
		return false
	}
	for _, marker := range []string{"PEPPER", "MASTER_KEY", "SIGNING_KEY", "SECRET_STORE", "ADMIN"} {
		if strings.Contains(ref, marker) {
			return false
		}
	}
	return true
}

func (a *DeploymentAllowlist) ValidateBinding(s *d.MCPServer) error {
	if a == nil || s == nil {
		return errors.New("MCP deployment binding required")
	}
	target, ok := a.targets[mcpTargetKey{s.TenantID, s.Endpoint}]
	if !ok {
		return errors.New("MCP target denied by deployment")
	}
	if target.EnvRef == "" {
		if s.SecretKind == d.MCPSecretKindSecretStore && s.EnvRef == "MCP_SECRET_STORE" {
			return nil
		}
	} else if s.SecretKind == d.MCPSecretKindEnvRef && s.EnvRef == target.EnvRef {
		return nil
	}
	return errors.New("MCP credential does not match deployment target")
}

func (a *DeploymentAllowlist) ToolLimits(s *d.MCPServer, name, sideEffect string) (d.MCPToolLimits, error) {
	if err := a.ValidateBinding(s); err != nil {
		return d.MCPToolLimits{}, err
	}
	p, ok := a.targets[mcpTargetKey{s.TenantID, s.Endpoint}].Tools[name]
	if !ok || p.SideEffect != sideEffect {
		return d.MCPToolLimits{}, errors.New("MCP tool or side effect denied by deployment")
	}
	return d.MCPToolLimits{MaxConcurrent: p.MaxConcurrent, PerMinute: p.PerMinute}, nil
}
