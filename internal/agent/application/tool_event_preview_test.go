package application

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestBuildToolArgsPreview(t *testing.T) {
	t.Run("generates chinese summaries and redacts secrets", func(t *testing.T) {
		summary, preview := buildToolArgsPreview("novel_project", json.RawMessage(`{
			"action": "create",
			"title": "青云格物录",
			"api_key": "sk-secret-value",
			"authorization": "Bearer abc"
		}`))
		if summary != "创建作品《青云格物录》" {
			t.Fatalf("unexpected summary: %q", summary)
		}
		if preview["api_key"] != "[REDACTED]" || preview["authorization"] != "[REDACTED]" {
			t.Fatalf("expected secret keys redacted, got: %#v", preview)
		}
	})

	t.Run("truncates long chapter content and enforces byte budget", func(t *testing.T) {
		longContent := strings.Repeat("云海翻涌青光破晓", 200)
		raw, err := json.Marshal(map[string]any{
			"action":  "write_draft",
			"title":   "第一章 初入山门",
			"content": longContent,
		})
		if err != nil {
			t.Fatal(err)
		}
		summary, preview := buildToolArgsPreview("novel_chapters", raw)
		if summary != "写入草稿《第一章 初入山门》" {
			t.Fatalf("unexpected summary: %q", summary)
		}
		contentStr, _ := preview["content"].(string)
		if !strings.Contains(contentStr, "共 ") || len([]rune(contentStr)) > 140 {
			t.Fatalf("expected truncated content preview, got len=%d str=%q", len([]rune(contentStr)), contentStr)
		}
		b, _ := json.Marshal(preview)
		if len(b) > maxArgsPreviewBytes {
			t.Fatalf("expected preview bytes <= %d, got %d", maxArgsPreviewBytes, len(b))
		}
	})

	t.Run("summarizes delegation and empty-arg tools", func(t *testing.T) {
		subSum, _ := buildToolArgsPreview("list_subagents", json.RawMessage(`{}`))
		if subSum != "查询可用专职子智能体" {
			t.Fatalf("unexpected list_subagents summary: %q", subSum)
		}
		delSum, _ := buildToolArgsPreview("delegate_subagent", json.RawMessage(`{"agent_key":"world_builder","task_prompt":"设计宗门体系"}`))
		if delSum != "委派「world_builder」：设计宗门体系" {
			t.Fatalf("unexpected delegate_subagent summary: %q", delSum)
		}
	})
}

func TestBuildToolResultPreview(t *testing.T) {
	t.Run("parses unbound novel and list_subagents and error recovery", func(t *testing.T) {
		sumUnbound, _ := buildToolResultPreview("novel_project", `{"ok":false,"novel_id":"","message":"当前运行尚未绑定小说项目"}`, true, "", "")
		if sumUnbound != "当前会话尚未绑定作品" {
			t.Fatalf("unexpected unbound summary: %q", sumUnbound)
		}

		sumCreated, _ := buildToolResultPreview("novel_project", `{"ok":true,"action":"create","novel_id":"n1","novel":{"title":"青云格物录"}}`, true, "", "")
		if sumCreated != "已创建并绑定《青云格物录》" {
			t.Fatalf("unexpected created summary: %q", sumCreated)
		}

		sumAgents, prevAgents := buildToolResultPreview("list_subagents", `{"ok":true,"count":2,"subagents":[{"agent_key":"world_builder","title":"世界观档案员"},{"agent_key":"outline_architect","title":"大纲架构师"}]}`, true, "", "")
		if sumAgents != "找到 2 个可用子智能体" {
			t.Fatalf("unexpected subagent summary: %q", sumAgents)
		}
		if _, ok := prevAgents["subagents"]; !ok {
			t.Fatalf("expected subagents list in preview: %#v", prevAgents)
		}

		sumErr, prevErr := buildToolResultPreview("novel_chapters", "", false, "agent.tool_arguments_invalid", "action is required")
		if sumErr != "参数校验未通过，等待模型修正重试" {
			t.Fatalf("unexpected arg invalid summary: %q", sumErr)
		}
		if prevErr["error_code"] != "agent.tool_arguments_invalid" {
			t.Fatalf("expected error_code in preview: %#v", prevErr)
		}
	})

	t.Run("bounds large result payload size", func(t *testing.T) {
		huge, _ := json.Marshal(map[string]any{
			"ok":      true,
			"action":  "read",
			"content": strings.Repeat("长篇正文片段", 300),
			"hits":    []string{"a", "b", "c", "d", "e", "f", "g", "h"},
		})
		_, prev := buildToolResultPreview("novel_knowledge", string(huge), true, "", "")
		b, _ := json.Marshal(prev)
		if len(b) > maxResultPreviewBytes {
			t.Fatalf("expected result preview <= %d bytes, got %d", maxResultPreviewBytes, len(b))
		}
	})
}
