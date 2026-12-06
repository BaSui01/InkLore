package enginetooling

import (
	"fmt"
	"sort"
	"strings"
	"sync"

	agentdomain "InkLore/internal/agent/domain"
	ai "InkLore/internal/llm/domain"
)

// UnifiedToolRegistry 统一工具注册与调度中心
type UnifiedToolRegistry struct {
	mu           sync.RWMutex
	tools        map[string]agentdomain.Tool
	capabilities *ToolCapabilityRegistry
}

// NewUnifiedToolRegistry 创建统一工具注册表
func NewUnifiedToolRegistry(caps *ToolCapabilityRegistry) *UnifiedToolRegistry {
	if caps == nil {
		caps = DefaultToolCapabilities()
	}
	return &UnifiedToolRegistry{
		tools:        make(map[string]agentdomain.Tool),
		capabilities: caps,
	}
}

// Register 注册领域 Tool
func (r *UnifiedToolRegistry) Register(tool agentdomain.Tool) {
	if tool == nil || tool.Name() == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.tools[tool.Name()] = tool
	// 同步到能力注册表
	capability := tool.Capability()
	if capability.Name == "" {
		capability.Name = tool.Name()
	}
	r.capabilities.Register(ToolCapability{
		Name:                capability.Name,
		Type:                capability.Type,
		RiskLevel:           capability.RiskLevel,
		ApprovalPolicy:      capability.ApprovalPolicy,
		AuditLevel:          capability.AuditLevel,
		SideEffectLevel:     capability.SideEffectLevel,
		RequiredPermissions: capability.RequiredPermissions,
		RequiredActions:     capability.RequiredActions,
		Timeout:             capability.Timeout,
		Parallelizable:      capability.Parallelizable,
		SuspendsRun:         capability.SuspendsRun,
		ExemptFromApproval:  capability.ExemptFromApproval,
	})
}

// Get 获取工具
func (r *UnifiedToolRegistry) Get(name string) (agentdomain.Tool, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	t, ok := r.tools[name]
	return t, ok
}

// ListNames 获取所有已注册工具名称
func (r *UnifiedToolRegistry) ListNames() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	names := make([]string, 0, len(r.tools))
	for name := range r.tools {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// FilterAllowedTools 根据 Allowed 列表和过滤条件获取可用工具
func (r *UnifiedToolRegistry) FilterAllowedTools(allowed []string) []agentdomain.Tool {
	r.mu.RLock()
	defer r.mu.RUnlock()

	hasFilter := len(allowed) > 0
	allowMap := make(map[string]struct{}, len(allowed))
	for _, a := range allowed {
		if strings.TrimSpace(a) != "" {
			allowMap[strings.TrimSpace(a)] = struct{}{}
		}
	}

	res := make([]agentdomain.Tool, 0, len(r.tools))
	for name, tool := range r.tools {
		if hasFilter {
			if _, ok := allowMap[name]; !ok {
				continue
			}
		}
		res = append(res, tool)
	}

	sort.Slice(res, func(i, j int) bool {
		return res[i].Name() < res[j].Name()
	})
	return res
}

// BuildToolDefinitions 构建传递给模型的 Tool JSON Schema 列表
func (r *UnifiedToolRegistry) BuildToolDefinitions(allowed []string) []ai.Tool {
	tools := r.FilterAllowedTools(allowed)
	out := make([]ai.Tool, 0, len(tools))
	for _, t := range tools {
		out = append(out, ai.Tool{
			Type: "function",
			Function: ai.ToolFunction{
				Name:        t.Name(),
				Description: t.Description(),
				Parameters:  t.Parameters(),
			},
		})
	}
	return out
}

// CollectToolGuidelines 自动汇总所有可用工具的 Prompt 行为指引
func (r *UnifiedToolRegistry) CollectToolGuidelines(allowed []string) []string {
	tools := r.FilterAllowedTools(allowed)
	guidelines := make([]string, 0, len(tools))
	for _, t := range tools {
		g := strings.TrimSpace(t.PromptGuidelines())
		if g != "" {
			guidelines = append(guidelines, fmt.Sprintf("### 工具 [%s] 指引:\n%s", t.Name(), g))
		}
	}
	return guidelines
}
