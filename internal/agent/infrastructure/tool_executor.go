package infrastructure

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"reflect"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/agent/infrastructure/mcpclient"
	"InkLore/internal/platform/httpguard"
	"InkLore/internal/platform/scope"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

const (
	webResearchToolKey        = "web_research"
	novelProjectToolKey       = "novel_project"
	novelChaptersToolKey      = "novel_chapters"
	novelChapterDeleteToolKey = "novel_chapter_delete"
	novelOutlineToolKey       = "novel_outline"
	novelWorldviewToolKey     = "novel_worldview"
	novelKnowledgeToolKey     = "novel_knowledge"
	novelGenerateImageToolKey = "novel_generate_image"

	WebResearchInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"action":{"type":"string","enum":["search","fetch"]},"query":{"type":"string","maxLength":500},"url":{"type":"string","maxLength":2048},"max_results":{"type":"integer","minimum":1,"maximum":10},"max_chars":{"type":"integer","minimum":200,"maximum":12000},"include_domains":{"type":"array","maxItems":10,"items":{"type":"string","maxLength":120}}},"required":["action"]}`
	WebResearchOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"action":{"type":"string"},"query":{"type":"string"},"provider":{"type":"string"},"results":{"type":"array","items":{"type":"object","additionalProperties":false,"properties":{"title":{"type":"string"},"snippet":{"type":"string"},"url":{"type":"string"}},"required":["title","snippet","url"]}},"url":{"type":"string"},"title":{"type":"string"},"content":{"type":"string"},"truncated":{"type":"boolean"}},"required":["action"]}`

	NovelProjectInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"action":{"type":"string","enum":["get","create","update_meta","upsert_volume"]},"title":{"type":"string","maxLength":120},"summary":{"type":"string","maxLength":2000},"synopsis":{"type":"string","maxLength":2000},"category":{"type":"string","maxLength":60},"genre":{"type":"string","maxLength":60},"target_words":{"type":"integer","minimum":0,"maximum":100000000},"target_completion_date":{"type":"string","maxLength":32,"description":"Optional YYYY-MM-DD completion date; omit when unset"},"logline":{"type":"string","maxLength":300},"tags":{"type":"array","maxItems":20,"items":{"type":"string","maxLength":40}},"tone":{"type":"string","maxLength":80},"narrative_pov":{"type":"string","maxLength":60},"target_audience":{"type":"string","maxLength":80},"cover_file_id":{"type":"string","maxLength":64},"cover_prompt":{"type":"string","maxLength":2000},"status":{"type":"string","enum":["active","archived",""]},"volume_id":{"type":"string","maxLength":64},"volume_title":{"type":"string","maxLength":160},"volume_summary":{"type":"string","maxLength":2000}},"required":["action"]}`
	NovelProjectOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"ok":{"type":"boolean"},"already_bound":{"type":"boolean"},"action":{"type":"string"},"novel_id":{"type":"string"},"bound_to_run":{"type":"boolean"},"novel":{"type":"object"},"volume":{"type":"object"},"volumes":{"type":"array"},"message":{"type":"string"}}}`

	NovelChaptersInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"action":{"type":"string","enum":["list","search","read","create","write_draft"]},"chapter_id":{"type":"string","maxLength":64},"volume_id":{"type":"string","maxLength":64},"query":{"type":"string","maxLength":200},"title":{"type":"string","maxLength":160},"content":{"type":"string","maxLength":120000},"outline_summary":{"type":"string","maxLength":2000},"chapter_summary":{"type":"string","maxLength":2000},"story_time":{"type":"string","maxLength":120},"change_summary":{"type":"string","maxLength":500},"max_chars":{"type":"integer","minimum":200,"maximum":12000},"limit":{"type":"integer","minimum":1,"maximum":100}},"required":["action"]}`
	NovelChaptersOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"ok":{"type":"boolean"},"action":{"type":"string"},"mode":{"type":"string"},"novel_id":{"type":"string"},"chapter_id":{"type":"string"},"version_id":{"type":"string"},"revision":{"type":"integer"},"chapter":{"type":"object"},"chapters":{"type":"array"},"hits":{"type":"array"},"message":{"type":"string"}}}`

	NovelChapterDeleteInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"chapter_id":{"type":"string","minLength":1,"maxLength":64},"reason":{"type":"string","minLength":1,"maxLength":500}},"required":["chapter_id","reason"]}`
	NovelChapterDeleteOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"ok":{"type":"boolean"},"novel_id":{"type":"string"},"chapter_id":{"type":"string"},"deleted":{"type":"boolean"},"message":{"type":"string"}}}`

	NovelOutlineInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"action":{"type":"string","enum":["read","upsert_node","upsert_beat","upsert_scene","upsert_clue"]},"level":{"type":"string","enum":["master","volume","chapter","scene",""]},"limit":{"type":"integer","minimum":1,"maximum":100},"node_id":{"type":"string","maxLength":64},"parent_id":{"type":"string","maxLength":64},"target_id":{"type":"string","maxLength":64},"beat_id":{"type":"string","maxLength":64},"scene_id":{"type":"string","maxLength":64},"clue_id":{"type":"string","maxLength":64},"title":{"type":"string","maxLength":160},"summary":{"type":"string","maxLength":2000},"description":{"type":"string","maxLength":4000},"status":{"type":"string","maxLength":40},"beat_type":{"type":"string","maxLength":64},"hook_type":{"type":"string","maxLength":64},"tension":{"type":"number","minimum":0,"maximum":100},"expected_words":{"type":"integer","minimum":0,"maximum":200000},"pov_entity_id":{"type":"string","maxLength":64},"location_entity_id":{"type":"string","maxLength":64},"pov_entity_name":{"type":"string","maxLength":120},"location_entity_name":{"type":"string","maxLength":120},"planned_reveal_node_id":{"type":"string","maxLength":64},"clue_status":{"type":"string","enum":["planned","planted","developing","revealed","closed","abandoned",""]},"to_status":{"type":"string","enum":["planted","developing","revealed","closed","abandoned",""]},"reason":{"type":"string","maxLength":500}},"required":["action"]}`
	NovelOutlineOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"ok":{"type":"boolean"},"action":{"type":"string"},"novel_id":{"type":"string"},"nodes":{"type":"array"},"clues":{"type":"array"},"beats":{"type":"array"},"scenes":{"type":"array"},"node":{"type":"object"},"beat":{"type":"object"},"scene":{"type":"object"},"clue":{"type":"object"},"message":{"type":"string"}}}`

	NovelWorldviewInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"action":{"type":"string","enum":["query","upsert_character","upsert_lore","upsert_relation","batch_upsert_relations","delete_relation","check_facts"]},"keyword":{"type":"string","maxLength":120},"limit":{"type":"integer","minimum":1,"maximum":100},"entity_id":{"type":"string","maxLength":64},"name":{"type":"string","maxLength":120},"title":{"type":"string","maxLength":120},"role_type":{"type":"string","maxLength":60},"category":{"type":"string","maxLength":80},"status":{"type":"string","maxLength":40},"description":{"type":"string","maxLength":4000},"aliases":{"type":"array","maxItems":20,"items":{"type":"string","maxLength":80}},"portrait_file_id":{"type":"string","maxLength":64},"profile":{"type":"object"},"relation_id":{"type":"string","maxLength":64},"subject_id":{"type":"string","maxLength":64},"subject_name":{"type":"string","maxLength":120},"object_id":{"type":"string","maxLength":64},"object_name":{"type":"string","maxLength":120},"predicate":{"type":"string","maxLength":80},"relation_type":{"type":"string","maxLength":80},"weight":{"type":"integer","minimum":0,"maximum":100},"relations":{"type":"array","maxItems":25,"items":{"type":"object","additionalProperties":false,"properties":{"relation_id":{"type":"string","maxLength":64},"subject_id":{"type":"string","maxLength":64},"subject_name":{"type":"string","maxLength":120},"object_id":{"type":"string","maxLength":64},"object_name":{"type":"string","maxLength":120},"predicate":{"type":"string","maxLength":80},"relation_type":{"type":"string","maxLength":80},"description":{"type":"string","maxLength":4000},"weight":{"type":"integer","minimum":0,"maximum":100},"status":{"type":"string","maxLength":40}}}},"expected_world_revision":{"type":"integer","minimum":0},"fact_proposals":{"type":"array","maxItems":30,"items":{"type":"object"}},"fact_statements":{"type":"array","maxItems":30,"items":{"type":"string","maxLength":500}}},"required":["action"]}`
	NovelWorldviewOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"ok":{"type":"boolean"},"action":{"type":"string"},"operation":{"type":"string"},"deleted":{"type":"boolean"},"saved_count":{"type":"integer"},"novel_id":{"type":"string"},"world_revision":{"type":"integer"},"entities":{"type":"array"},"relations":{"type":"array"},"unlinked_entities":{"type":"array"},"facts":{"type":"array"},"entity":{"type":"object"},"relation":{"type":"object"},"conflicts":{"type":"array"},"passed":{"type":"boolean"},"message":{"type":"string"}}}`

	NovelKnowledgeInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"action":{"type":"string","enum":["search","list","read","save_note"]},"scope":{"type":"string","enum":["all","novel","global"]},"doc_id":{"type":"string","maxLength":64},"query":{"type":"string","maxLength":500},"keyword":{"type":"string","maxLength":200},"category":{"type":"string","enum":["style_bible","research","world_doc","glossary","web_note"]},"title":{"type":"string","maxLength":160},"content":{"type":"string","maxLength":200000},"source_url":{"type":"string","maxLength":2048},"tags":{"type":"array","maxItems":20,"items":{"type":"string","maxLength":40}},"pinned":{"type":"boolean"},"pinned_only":{"type":"boolean"},"offset":{"type":"integer","minimum":0,"maximum":200000},"expected_revision":{"type":"integer","minimum":1},"limit":{"type":"integer","minimum":1,"maximum":100},"max_chars":{"type":"integer","minimum":200,"maximum":20000}},"required":["action"]}`
	NovelKnowledgeOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"ok":{"type":"boolean"},"action":{"type":"string"},"scope":{"type":"string"},"novel_id":{"type":"string"},"doc_id":{"type":"string"},"doc":{"type":"object"},"docs":{"type":"array"},"chunks":{"type":"array"},"hits":{"type":"array"},"message":{"type":"string"}}}`

	NovelGenerateImageInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"kind":{"type":"string","enum":["cover","illustration","character_portrait","scene_art"]},"prompt":{"type":"string","minLength":1,"maxLength":4000},"negative_prompt":{"type":"string","maxLength":2000},"aspect_ratio":{"type":"string","maxLength":20},"style":{"type":"string","maxLength":120},"entity_id":{"type":"string","maxLength":64},"entity_name":{"type":"string","maxLength":120},"chapter_id":{"type":"string","maxLength":64}},"required":["kind","prompt"]}`
	NovelGenerateImageOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"ok":{"type":"boolean"},"kind":{"type":"string"},"novel_id":{"type":"string"},"asset_id":{"type":"string"},"file_id":{"type":"string"},"url":{"type":"string"},"model_used":{"type":"string"},"prompt":{"type":"string"},"message":{"type":"string"}}}`

	// maxToolPayload bounds remote MCP results before they are wrapped.
	maxToolPayload = 32 * 1024
	// Builtin input schemas allow up to 200000 characters (UTF-8 CJK is three
	// bytes each), so argument documents need room beyond the MCP result cap.
	maxToolInputPayload = 1 << 20
	// Builtin outputs carry chapter or knowledge text up to 20000 characters;
	// the scheduler separately caps what enters the model context.
	maxToolOutputPayload = 512 * 1024
)

// ToolExecutor dispatches explicitly registered builtin capabilities and
// allowlist-verified tenant MCP server tools.
type ToolExecutor struct {
	repo           d.GovernanceRepository
	allowlist      d.MCPDeploymentAllowlistPort
	mcpPolicy      *httpguard.Policy
	mcpTransport   http.RoundTripper
	searchRunner   *webSearchRunner
	fetchRunner    *webFetchRunner
	novelWorkspace d.NovelWorkspacePort
	handlers       map[string]builtinHandler
}

type builtinHandler struct {
	tool d.BuiltinTool
	run  func(context.Context, d.ToolCallInput) (map[string]any, error)
}

func NewToolExecutor(repo d.GovernanceRepository) *ToolExecutor {
	return NewToolExecutorWithWebSearch(repo, WebSearchConfig{})
}

func NewToolExecutorWithWebSearch(repo d.GovernanceRepository, searchCfg WebSearchConfig) *ToolExecutor {
	searchRunner := newWebSearchRunner(searchCfg)
	fetchRunner := newWebFetchRunner(nil)
	ex := &ToolExecutor{
		repo:         repo,
		searchRunner: searchRunner,
		fetchRunner:  fetchRunner,
	}
	ex.handlers = map[string]builtinHandler{
		webResearchToolKey: {
			tool: d.BuiltinTool{
				ToolKey: webResearchToolKey, Title: "全网考据与抓取", Description: "合并多引擎检索与网页正文抽取（带 SSRF 防护），用于查询外部事实与精读考据资料。",
				ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectReadOnly),
				InputSchema: json.RawMessage(WebResearchInputSchema), OutputSchema: json.RawMessage(WebResearchOutputSchema),
			},
			run: ex.runWebResearch,
		},
		novelProjectToolKey: {
			tool: d.BuiltinTool{
				ToolKey: novelProjectToolKey, Title: "小说与分卷管理", Description: "读取或创建小说项目并绑定当前运行，更新书名/卖点/简介/标签/视角/基调，或创建/更新分卷。",
				ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectTransactional),
				InputSchema: json.RawMessage(NovelProjectInputSchema), OutputSchema: json.RawMessage(NovelProjectOutputSchema),
			},
			run: func(ctx context.Context, input d.ToolCallInput) (map[string]any, error) {
				return ex.invokeNovelTool(ctx, novelProjectToolKey, input, ex.novelWorkspace.NovelProject)
			},
		},
		novelChaptersToolKey: {
			tool: d.BuiltinTool{
				ToolKey: novelChaptersToolKey, Title: "章节读写与草稿", Description: "列出章节目录、搜索前文、读取章节正文、新建章节或写入新的 Agent 草稿版本。",
				ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectTransactional),
				InputSchema: json.RawMessage(NovelChaptersInputSchema), OutputSchema: json.RawMessage(NovelChaptersOutputSchema),
			},
			run: func(ctx context.Context, input d.ToolCallInput) (map[string]any, error) {
				return ex.invokeNovelTool(ctx, novelChaptersToolKey, input, ex.novelWorkspace.NovelChapters)
			},
		},
		novelChapterDeleteToolKey: {
			tool: d.BuiltinTool{
				ToolKey: novelChapterDeleteToolKey, Title: "删除章节", Description: "软删除指定章节（高危操作，默认需人工审批确认，支持恢复）。",
				ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectTransactional),
				InputSchema: json.RawMessage(NovelChapterDeleteInputSchema), OutputSchema: json.RawMessage(NovelChapterDeleteOutputSchema),
			},
			run: ex.runNovelChapterDelete,
		},
		novelOutlineToolKey: {
			tool: d.BuiltinTool{
				ToolKey: novelOutlineToolKey, Title: "大纲与伏笔管理", Description: "读取或写入大纲节点、叙事节拍、场景分镜与伏笔线索。",
				ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectTransactional),
				InputSchema: json.RawMessage(NovelOutlineInputSchema), OutputSchema: json.RawMessage(NovelOutlineOutputSchema),
			},
			run: func(ctx context.Context, input d.ToolCallInput) (map[string]any, error) {
				return ex.invokeNovelTool(ctx, novelOutlineToolKey, input, ex.novelWorkspace.NovelOutline)
			},
		},
		novelWorldviewToolKey: {
			tool: d.BuiltinTool{
				ToolKey: novelWorldviewToolKey, Title: "角色卡、设定与关系图", Description: "检索角色/世界观设定/未连线孤立实体，写入角色卡与词条，单条或批量创建/更新/删除实体关系图谱并检测事实冲突。",
				ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectTransactional),
				InputSchema: json.RawMessage(NovelWorldviewInputSchema), OutputSchema: json.RawMessage(NovelWorldviewOutputSchema),
			},
			run: func(ctx context.Context, input d.ToolCallInput) (map[string]any, error) {
				return ex.invokeNovelTool(ctx, novelWorldviewToolKey, input, ex.novelWorkspace.NovelWorldview)
			},
		},
		novelKnowledgeToolKey: {
			tool: d.BuiltinTool{
				ToolKey: novelKnowledgeToolKey, Title: "小说知识库与资料", Description: "混合检索本书专属与作者全局知识库、阅读文档全文或沉淀考据笔记。",
				ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectTransactional),
				InputSchema: json.RawMessage(NovelKnowledgeInputSchema), OutputSchema: json.RawMessage(NovelKnowledgeOutputSchema),
			},
			run: func(ctx context.Context, input d.ToolCallInput) (map[string]any, error) {
				return ex.invokeNovelTool(ctx, novelKnowledgeToolKey, input, ex.novelWorkspace.NovelKnowledge)
			},
		},
		novelGenerateImageToolKey: {
			tool: d.BuiltinTool{
				ToolKey: novelGenerateImageToolKey, Title: "AI 封面与插画", Description: "调用管理端配置的生图模型生成小说封面、角色立绘、场景或章节插画并绑定资产。",
				ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectTransactional),
				InputSchema: json.RawMessage(NovelGenerateImageInputSchema), OutputSchema: json.RawMessage(NovelGenerateImageOutputSchema),
			},
			run: func(ctx context.Context, input d.ToolCallInput) (map[string]any, error) {
				return ex.invokeNovelTool(ctx, novelGenerateImageToolKey, input, ex.novelWorkspace.NovelGenerateImage)
			},
		},
	}
	return ex
}

func (e *ToolExecutor) SetSearchProviderRepo(repo d.SearchProviderRepository) {
	if e != nil && e.searchRunner != nil {
		e.searchRunner.SetProviderRepo(repo)
	}
}

func (e *ToolExecutor) SetNovelWorkspace(ws d.NovelWorkspacePort) {
	if e != nil {
		e.novelWorkspace = ws
	}
}

func (e *ToolExecutor) WebSearchTester() d.WebSearchTesterPort {
	if e == nil {
		return nil
	}
	return e.searchRunner
}

func novelScopeFromInput(input d.ToolCallInput) d.NovelToolScope {
	return d.NovelToolScope{
		TenantID:       input.TenantID,
		OwnerUserID:    input.OwnerUserID,
		OwnerSessionID: input.OwnerSessionID,
		NovelID:        input.NovelID,
		RunID:          input.RunID,
		NodeID:         input.NodeID,
		ExecutionKey:   input.ExecutionKey,
		SourceBindings: input.SourceBindings,
	}
}

func (e *ToolExecutor) invokeNovelTool(
	ctx context.Context,
	toolKey string,
	input d.ToolCallInput,
	fn func(context.Context, d.NovelToolScope, json.RawMessage) (map[string]any, error),
) (map[string]any, error) {
	if e.novelWorkspace == nil {
		return nil, errors.New(toolKey + ": novel workspace port is not configured")
	}
	return fn(ctx, novelScopeFromInput(input), input.Arguments)
}

func (e *ToolExecutor) runNovelChapterDelete(ctx context.Context, input d.ToolCallInput) (map[string]any, error) {
	if e.novelWorkspace == nil {
		return nil, errors.New("novel_chapter_delete: novel workspace port is not configured")
	}
	var args struct {
		ChapterID string `json:"chapter_id"`
		Reason    string `json:"reason"`
	}
	if len(input.Arguments) > 0 {
		if err := json.Unmarshal(input.Arguments, &args); err != nil {
			return nil, fmt.Errorf("%w: %v", d.ErrToolArgumentsInvalid, err)
		}
	}
	return e.novelWorkspace.NovelChapterDelete(ctx, novelScopeFromInput(input), args.ChapterID, args.Reason)
}

func (e *ToolExecutor) runWebResearch(ctx context.Context, input d.ToolCallInput) (map[string]any, error) {
	var args struct {
		Action         string   `json:"action"`
		Query          string   `json:"query"`
		URL            string   `json:"url"`
		MaxResults     int      `json:"max_results"`
		MaxChars       int      `json:"max_chars"`
		IncludeDomains []string `json:"include_domains"`
	}
	if err := json.Unmarshal(input.Arguments, &args); err != nil {
		return nil, fmt.Errorf("%w: web_research: invalid arguments: %v", d.ErrToolArgumentsInvalid, err)
	}
	switch args.Action {
	case "search":
		q := strings.TrimSpace(args.Query)
		if q == "" {
			return nil, fmt.Errorf("%w: web_research: query is required for action=search", d.ErrToolArgumentsInvalid)
		}
		if len(args.IncludeDomains) > 0 && !strings.Contains(q, "site:") {
			sites := make([]string, 0, len(args.IncludeDomains))
			for _, dom := range args.IncludeDomains {
				dom = strings.TrimSpace(dom)
				if dom != "" {
					sites = append(sites, "site:"+dom)
				}
			}
			if len(sites) > 0 {
				q = q + " (" + strings.Join(sites, " OR ") + ")"
			}
		}
		subArgs, err := json.Marshal(struct {
			Query      string `json:"query"`
			MaxResults int    `json:"max_results,omitempty"`
		}{
			Query:      q,
			MaxResults: args.MaxResults,
		})
		if err != nil {
			return nil, err
		}
		res, err := e.searchRunner.ExecuteWithTenant(ctx, input.TenantID, subArgs)
		if err != nil {
			return nil, err
		}
		res["action"] = "search"
		return res, nil
	case "fetch":
		if strings.TrimSpace(args.URL) == "" {
			return nil, fmt.Errorf("%w: web_research: url is required for action=fetch", d.ErrToolArgumentsInvalid)
		}
		subArgs, err := json.Marshal(struct {
			URL      string `json:"url"`
			MaxChars int    `json:"max_chars,omitempty"`
		}{
			URL:      args.URL,
			MaxChars: args.MaxChars,
		})
		if err != nil {
			return nil, err
		}
		res, err := e.fetchRunner.Execute(ctx, subArgs)
		if err != nil {
			return nil, err
		}
		res["action"] = "fetch"
		return res, nil
	default:
		return nil, fmt.Errorf("%w: web_research: unsupported action %q", d.ErrToolArgumentsInvalid, args.Action)
	}
}

// BuiltinTools projects installed handlers and scheduler control capabilities, never tenant
// tool heads. Entries default to not_bound until the application verifies the
// requesting tenant's current frozen version with ToolExecutionStatus.
func (e *ToolExecutor) BuiltinTools() []d.BuiltinTool {
	tools := make([]d.BuiltinTool, 0)
	if e == nil || e.repo == nil {
		return tools
	}
	for _, handler := range e.handlers {
		if handler.run != nil {
			tool := handler.tool
			tool.InputSchema = append(json.RawMessage(nil), tool.InputSchema...)
			tool.OutputSchema = append(json.RawMessage(nil), tool.OutputSchema...)
			tools = append(tools, tool)
		}
	}
	tools = append(tools, d.BuiltinTool{ToolKey: d.ClarificationToolKey, Title: "向作者澄清", Description: "持久化澄清问题并等待本人回答；回答后恢复同一次运行。", ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectReadOnly), InputSchema: json.RawMessage(d.ClarificationInputSchema), OutputSchema: json.RawMessage(d.ClarificationOutputSchema)})
	tools = append(tools, d.BuiltinTool{ToolKey: d.SubagentDelegationToolKey, Title: "委派子智能体", Description: "主控模型按职责将子任务委派给指定子智能体及其默认/专属模型执行并汇总结果。", ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectReadOnly), InputSchema: json.RawMessage(d.SubagentDelegationInputSchema), OutputSchema: json.RawMessage(d.SubagentDelegationOutputSchema)})
	tools = append(tools, d.BuiltinTool{ToolKey: d.SubagentListToolKey, Title: "查询可用子智能体", Description: "查询当前工作区可委派的专职子智能体目录（agent_key、职责角色与任务能力），供总控编排官决策委派目标。", ExecutionStatus: d.ToolExecutionNotBound, SideEffect: string(d.SideEffectReadOnly), InputSchema: json.RawMessage(d.SubagentListInputSchema), OutputSchema: json.RawMessage(d.SubagentListOutputSchema)})
	sort.Slice(tools, func(i, j int) bool { return tools[i].ToolKey < tools[j].ToolKey })
	return tools
}

// SetMCPAllowlist enables controlled external MCP tool dispatch through the deployment allowlist.
func (e *ToolExecutor) SetMCPAllowlist(allowlist d.MCPDeploymentAllowlistPort) {
	if e != nil {
		e.allowlist = allowlist
	}
}

// SetMCPHTTPPolicy overrides the HTTP guard policy for remote MCP execution (useful in tests).
func (e *ToolExecutor) SetMCPHTTPPolicy(policy httpguard.Policy) {
	if e != nil {
		p := policy
		e.mcpPolicy = &p
	}
}

// SetMCPTransport injects an optional HTTP RoundTripper for remote MCP execution tests.
func (e *ToolExecutor) SetMCPTransport(rt http.RoundTripper) {
	if e != nil {
		e.mcpTransport = rt
	}
}

// ToolExecutionStatus reflects an actual handler or enabled remote MCP server binding,
// an enabled tenant-scoped registration and the version's exact supported contract.
func (e *ToolExecutor) ToolExecutionStatus(ctx context.Context, tenantID string, view d.ToolView) string {
	if e == nil || e.repo == nil || ctx.Err() != nil || !scope.ValidID(tenantID) ||
		!scope.ValidID(view.CurrentVersionID) || !view.Enabled ||
		view.TimeoutSeconds < 1 || view.TimeoutSeconds > 120 {
		return d.ToolExecutionNotBound
	}
	if view.MCPServerID != nil {
		_, version, err := e.repo.GetToolVersion(ctx, tenantID, view.CurrentVersionID)
		if err != nil || version == nil || version.ID != view.CurrentVersionID ||
			version.MCPServerID == nil || *view.MCPServerID != *version.MCPServerID ||
			view.RemoteToolName == nil || version.RemoteToolName == nil || *view.RemoteToolName != *version.RemoteToolName ||
			version.SideEffect != view.SideEffect || version.ApprovalRequired != view.ApprovalRequired {
			return d.ToolExecutionNotBound
		}
		if _, _, err := e.resolveMCPTool(ctx, tenantID, version); err != nil {
			return d.ToolExecutionNotBound
		}
		return d.ToolExecutionAvailable
	}
	if view.RemoteToolName != nil {
		return d.ToolExecutionNotBound
	}
	if view.ToolKey == d.ClarificationToolKey {
		if view.SideEffect == string(d.SideEffectReadOnly) && !view.ApprovalRequired &&
			(sameSchema(view.InputSchema, d.ClarificationInputSchema) || sameSchema(view.InputSchema, d.ClarificationLegacyInputSchema)) &&
			sameSchema(view.OutputSchema, d.ClarificationOutputSchema) {
			return d.ToolExecutionAvailable
		}
		return d.ToolExecutionNotBound
	}
	if view.ToolKey == d.SubagentDelegationToolKey {
		if view.SideEffect == string(d.SideEffectReadOnly) && !view.ApprovalRequired &&
			sameSchema(view.InputSchema, d.SubagentDelegationInputSchema) && sameSchema(view.OutputSchema, d.SubagentDelegationOutputSchema) {
			return d.ToolExecutionAvailable
		}
		return d.ToolExecutionNotBound
	}
	if view.ToolKey == d.SubagentListToolKey {
		if view.SideEffect == string(d.SideEffectReadOnly) && !view.ApprovalRequired &&
			sameSchema(view.InputSchema, d.SubagentListInputSchema) && sameSchema(view.OutputSchema, d.SubagentListOutputSchema) {
			return d.ToolExecutionAvailable
		}
		return d.ToolExecutionNotBound
	}
	handler, registered := e.handlers[view.ToolKey]
	if !registered || handler.run == nil {
		return d.ToolExecutionNotBound
	}
	if view.SideEffect != handler.tool.SideEffect ||
		(view.SideEffect != string(d.SideEffectReadOnly) && view.SideEffect != string(d.SideEffectTransactional)) {
		return d.ToolExecutionNotBound
	}
	if view.SideEffect == string(d.SideEffectReadOnly) && view.ApprovalRequired {
		return d.ToolExecutionNotBound
	}
	if !sameSchema(view.InputSchema, string(handler.tool.InputSchema)) ||
		!sameSchema(view.OutputSchema, string(handler.tool.OutputSchema)) {
		return d.ToolExecutionNotBound
	}
	return d.ToolExecutionAvailable
}

func sameSchema(raw json.RawMessage, expected string) bool {
	if len(raw) == 0 || len(raw) > d.MaxSchemaBytes {
		return false
	}
	var got, want any
	return json.Unmarshal(raw, &got) == nil && json.Unmarshal([]byte(expected), &want) == nil && reflect.DeepEqual(got, want)
}

// compiledToolSchemas caches compiled JSON Schemas by their exact source text;
// frozen tool versions reuse the same documents on every call.
var compiledToolSchemas sync.Map

func compileToolSchema(schema json.RawMessage) (*jsonschema.Schema, error) {
	key := string(schema)
	if cached, ok := compiledToolSchemas.Load(key); ok {
		return cached.(*jsonschema.Schema), nil
	}
	compiler := jsonschema.NewCompiler()
	compiler.DefaultDraft(jsonschema.Draft2020)
	compiler.AssertFormat()
	var definition any
	if err := json.Unmarshal(schema, &definition); err != nil {
		return nil, err
	}
	const uri = "https://schemas.inklore.invalid/agent-execution.json"
	if err := compiler.AddResource(uri, definition); err != nil {
		return nil, err
	}
	compiled, err := compiler.Compile(uri)
	if err != nil {
		return nil, err
	}
	compiledToolSchemas.Store(key, compiled)
	return compiled, nil
}

func validateToolDocument(schema json.RawMessage, payload []byte) error {
	return validateToolDocumentWithin(schema, payload, maxToolInputPayload)
}

func validateToolDocumentWithin(schema json.RawMessage, payload []byte, maxPayload int) error {
	if len(schema) == 0 || len(schema) > d.MaxSchemaBytes || len(payload) == 0 || len(payload) > maxPayload {
		return errors.New("tool schema or payload size invalid")
	}
	compiled, err := compileToolSchema(schema)
	if err != nil {
		return err
	}
	decoder := json.NewDecoder(strings.NewReader(string(payload)))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return err
	}
	if decoder.Decode(new(any)) != io.EOF {
		return errors.New("tool payload contains trailing JSON")
	}
	return compiled.Validate(value)
}

// ExecuteTool resolves the exact frozen version, validates arguments and result,
// then executes the registered read-only handler under the version timeout.
func (e *ToolExecutor) ValidateArguments(schema, arguments json.RawMessage) error {
	if err := validateToolDocumentWithin(schema, arguments, maxToolInputPayload); err != nil {
		return d.ErrToolArgumentsInvalid
	}
	return nil
}

func (e *ToolExecutor) ExecuteTool(ctx context.Context, input d.ToolCallInput) (*d.ToolCallOutput, error) {
	if e == nil || e.repo == nil || !scope.ValidID(input.TenantID) ||
		!scope.ValidID(input.ToolVersionID) || !scope.ValidID(input.RunID) ||
		!scope.ValidID(input.NodeID) || !scope.ValidID(input.ExecutionKey) {
		return nil, errors.New("agent tool executor: invalid identity or frozen version")
	}
	tool, version, err := e.repo.GetToolVersion(ctx, input.TenantID, input.ToolVersionID)
	if err != nil {
		return nil, err
	}
	if tool == nil || version == nil || tool.TenantID != input.TenantID || version.TenantID != input.TenantID ||
		version.ID != input.ToolVersionID || version.ToolID != tool.ID || tool.ToolKey != input.ToolKey ||
		!tool.Enabled || version.TimeoutSeconds < 1 || version.TimeoutSeconds > 120 || tool.DeletedAt != nil || (input.SideEffect != "" && input.SideEffect != version.SideEffect) {
		return nil, errors.New("agent tool executor: tenant, key or version mismatch")
	}
	view := d.ToolView{ToolKey: tool.ToolKey, Enabled: tool.Enabled, CurrentVersionID: version.ID,
		InputSchema: version.InputSchema, OutputSchema: version.OutputSchema, SideEffect: version.SideEffect,
		TimeoutSeconds: version.TimeoutSeconds, ApprovalRequired: version.ApprovalRequired,
		MCPServerID: version.MCPServerID, RemoteToolName: version.RemoteToolName}
	if version.MCPServerID == nil && e.ToolExecutionStatus(ctx, input.TenantID, view) != d.ToolExecutionAvailable {
		return nil, errors.New("agent tool executor: no compatible registered handler")
	}
	if err := validateToolDocumentWithin(version.InputSchema, input.Arguments, maxToolInputPayload); err != nil {
		return nil, fmt.Errorf("%w: %v", d.ErrToolArgumentsInvalid, err)
	}
	if input.ToolKey == d.ClarificationToolKey {
		return nil, errors.New("clarification must be persisted by the run scheduler")
	}
	limited, cancel := context.WithTimeout(ctx, time.Duration(version.TimeoutSeconds)*time.Second)
	defer cancel()

	var encoded []byte
	if version.MCPServerID != nil {
		encoded, err = e.executeRemoteMCPTool(limited, input.TenantID, version, input.Arguments)
		if err != nil {
			return nil, err
		}
	} else {
		handler := e.handlers[input.ToolKey].run
		result, err := handler(limited, input)
		if err != nil {
			return nil, err
		}
		if err := limited.Err(); err != nil {
			return nil, err
		}
		encoded, err = json.Marshal(result)
		if err != nil {
			return nil, err
		}
	}
	if err := validateToolDocumentWithin(version.OutputSchema, encoded, maxToolOutputPayload); err != nil {
		return nil, errors.New("agent tool executor: handler output violates frozen schema")
	}
	digest := sha256.Sum256(encoded)
	return &d.ToolCallOutput{Success: true, ResultText: string(encoded), ResultHash: hex.EncodeToString(digest[:])}, nil
}

func (e *ToolExecutor) resolveMCPTool(ctx context.Context, tenantID string, version *d.ToolVersion) (*d.MCPServer, d.MCPToolLimits, error) {
	if e.allowlist == nil || version.MCPServerID == nil || !scope.ValidID(*version.MCPServerID) ||
		version.RemoteToolName == nil || version.TenantID != tenantID || version.MCPServerRevision < 1 ||
		(version.SideEffect == string(d.SideEffectExternal) && !version.ApprovalRequired) {
		return nil, d.MCPToolLimits{}, errors.New("missing MCP deployment binding")
	}
	srv, err := e.repo.GetMCPServer(ctx, tenantID, *version.MCPServerID)
	if err != nil || srv == nil || srv.ID != *version.MCPServerID || srv.DeletedAt != nil || !srv.Enabled || !srv.CredentialBound ||
		srv.TenantID != tenantID || srv.Revision != version.MCPServerRevision || !slices.Contains(srv.AllowedMethods, "tools/call") {
		return nil, d.MCPToolLimits{}, errors.New("MCP server version disabled, unbound or changed")
	}
	limits, err := e.allowlist.ToolLimits(srv, *version.RemoteToolName, version.SideEffect)
	if err != nil {
		return nil, d.MCPToolLimits{}, err
	}
	return srv, limits, nil
}

func (e *ToolExecutor) executeRemoteMCPTool(ctx context.Context, tenantID string, version *d.ToolVersion, rawArgs json.RawMessage) ([]byte, error) {
	srv, limits, err := e.resolveMCPTool(ctx, tenantID, version)
	if err != nil {
		return nil, err
	}
	authHeader, err := resolveMCPServerAuthHeader(srv, e.allowlist)
	if err != nil {
		return nil, err
	}

	var argsMap map[string]any
	if len(rawArgs) > 0 {
		if err := json.Unmarshal(rawArgs, &argsMap); err != nil {
			return nil, err
		}
	}
	if argsMap == nil {
		argsMap = map[string]any{}
	}

	policy := httpguard.Policy{
		Timeout:      time.Duration(version.TimeoutSeconds) * time.Second,
		DisableProxy: true,
		RequireHTTPS: true,
	}
	if e.mcpPolicy != nil {
		policy = *e.mcpPolicy
		if policy.Timeout <= 0 || policy.Timeout > time.Duration(version.TimeoutSeconds)*time.Second {
			policy.Timeout = time.Duration(version.TimeoutSeconds) * time.Second
		}
	}
	leaseID, err := e.repo.AcquireMCPTool(ctx, srv, *version.RemoteToolName, version.TimeoutSeconds, limits)
	if err != nil {
		return nil, err
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		defer cancel()
		if err := e.repo.ReleaseMCPTool(cleanup, tenantID, leaseID); err != nil {
			// The hold expires independently. Never replay a completed external call.
			slog.WarnContext(cleanup, "MCP quota release failed", "server_id", srv.ID, "tool_version_id", version.ID)
		}
	}()
	client := mcpclient.NewStreamableHTTPClientWithPolicy(srv.Endpoint, authHeader, policy)
	if e.mcpTransport != nil {
		client.SetTransport(e.mcpTransport)
	}
	res, err := client.CallTool(ctx, *version.RemoteToolName, argsMap)
	if err != nil {
		return nil, errors.New("MCP tool dispatch failed")
	}
	return normalizeRemoteToolOutput(res, version.OutputSchema)
}

func normalizeRemoteToolOutput(res any, outputSchema json.RawMessage) ([]byte, error) {
	var encoded []byte
	switch v := res.(type) {
	case nil:
		encoded = []byte(`{}`)
	case map[string]any:
		encoded, _ = json.Marshal(v)
	default:
		encoded, _ = json.Marshal(map[string]any{"result": v})
	}
	if len(encoded) > maxToolPayload {
		// Context-saving truncation wrapper when remote MCP output exceeds 32KiB limit.
		previewLen := maxToolPayload - 256
		if previewLen < 512 {
			previewLen = 512
		}
		preview := string(encoded)
		if len(preview) > previewLen {
			preview = preview[:previewLen]
		}
		encoded, _ = json.Marshal(map[string]any{
			"truncated":      true,
			"original_bytes": len(encoded),
			"preview":        preview,
		})
	}
	_ = outputSchema
	return encoded, nil
}
