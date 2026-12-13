package application

import (
	"encoding/json"
	"fmt"
	"io"
	"sort"
	"strings"

	d "InkLore/internal/agent/domain"
)

const maxRecentBatchSignatures = 6

type toolLoopState struct {
	ConsecutiveToolStreaks map[string]int
	RecentBatchSignatures  []string
}

type toolLoopEval struct {
	Tripped       bool
	TrippedTool   string
	TrippedCount  int
	WarningNotice string
}

func canonicalizeToolArguments(raw json.RawMessage) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return "{}"
	}
	dec := json.NewDecoder(strings.NewReader(trimmed))
	dec.UseNumber()
	var val any
	if err := dec.Decode(&val); err == nil {
		if dec.Decode(new(any)) == io.EOF {
			if canonical, mErr := json.Marshal(val); mErr == nil {
				return string(canonical)
			}
		}
	}
	return trimmed
}

func canonicalToolCallKey(toolKey string, rawArgs json.RawMessage) string {
	return strings.TrimSpace(toolKey) + ":" + HashString(canonicalizeToolArguments(rawArgs))
}

func evaluateToolLoopBatch(state *toolLoopState, calls []d.ToolCall, maxConsecutive int) toolLoopEval {
	if len(calls) == 0 || maxConsecutive <= 0 {
		return toolLoopEval{}
	}
	if state == nil {
		state = &toolLoopState{}
	}

	batchKeys := make([]string, len(calls))
	batchCounts := make(map[string]int, len(calls))
	nextStreaks := make(map[string]int, len(calls))
	warnSet := make(map[string]struct{})
	warnTools := make([]string, 0, len(calls))

	var trippedTool string
	trippedCount := 0

	for i, tc := range calls {
		key := canonicalToolCallKey(tc.ToolKey, tc.Arguments)
		batchKeys[i] = key
		prev := state.ConsecutiveToolStreaks[key]
		batchCounts[key]++
		streak := prev + batchCounts[key]
		nextStreaks[key] = streak
		if streak > maxConsecutive {
			trippedTool = tc.ToolKey
			trippedCount = streak
			break
		}
		if streak >= 2 {
			if _, exists := warnSet[tc.ToolKey]; !exists {
				warnSet[tc.ToolKey] = struct{}{}
				warnTools = append(warnTools, tc.ToolKey)
			}
		}
	}

	if trippedTool != "" {
		return toolLoopEval{
			Tripped:      true,
			TrippedTool:  trippedTool,
			TrippedCount: trippedCount,
		}
	}

	sortedKeys := append([]string(nil), batchKeys...)
	sort.Strings(sortedKeys)
	batchSig := strings.Join(sortedKeys, "|")

	nextSigs := make([]string, 0, len(state.RecentBatchSignatures)+1)
	nextSigs = append(nextSigs, state.RecentBatchSignatures...)
	nextSigs = append(nextSigs, batchSig)
	if len(nextSigs) > maxRecentBatchSignatures {
		nextSigs = nextSigs[len(nextSigs)-maxRecentBatchSignatures:]
	}

	oscillatingTripped := false
	oscillatingWarn := false
	n := len(nextSigs)
	if n >= 6 &&
		nextSigs[n-1] == nextSigs[n-3] &&
		nextSigs[n-3] == nextSigs[n-5] &&
		nextSigs[n-2] == nextSigs[n-4] &&
		nextSigs[n-4] == nextSigs[n-6] &&
		nextSigs[n-1] != nextSigs[n-2] {
		oscillatingTripped = true
	} else if n >= 4 &&
		nextSigs[n-1] == nextSigs[n-3] &&
		nextSigs[n-2] == nextSigs[n-4] &&
		nextSigs[n-1] != nextSigs[n-2] {
		oscillatingWarn = true
	}

	state.ConsecutiveToolStreaks = nextStreaks
	state.RecentBatchSignatures = nextSigs

	if oscillatingTripped {
		return toolLoopEval{
			Tripped:      true,
			TrippedTool:  calls[0].ToolKey,
			TrippedCount: 3,
		}
	}

	var notice string
	if len(warnTools) > 0 {
		notice = fmt.Sprintf(
			"<system_notice type=\"loop_warning\">\n[System loop warning] Identical tool call(s) (%s) repeated consecutively. Do NOT repeat identical arguments again; use prior results or advance to the next distinct action.\n</system_notice>",
			strings.Join(warnTools, ", "),
		)
	} else if oscillatingWarn {
		notice = "<system_notice type=\"loop_warning\">\n[System loop warning] Tool calls are alternating in a repeating cycle across consecutive turns. Break the cycle by synthesizing existing observations or changing your action.\n</system_notice>"
	}

	return toolLoopEval{
		WarningNotice: notice,
	}
}

func defaultAgentFailureMessage(code string) string {
	switch strings.TrimSpace(code) {
	case "agent.execution_outcome_unknown":
		return "服务热重载或执行节点中断，为避免重复副作用已安全终止本次运行"
	case "agent.loop_detected":
		return "智能体连续重复调用了相同的工具参数，已触发防循环保护中止，请补充更明确的指示后重试。"
	case "agent.max_iterations_exceeded":
		return "本轮检索与执行步骤已达单次轮次上限且未能收束输出，建议缩小单次任务范围或分阶段执行后重试。"
	default:
		return ""
	}
}

// buildUnknownToolFeedback tells the model which requested tools do not exist
// in its frozen executable set and lists the tools it may actually call.
func buildUnknownToolFeedback(unknown []string, available []d.ToolView) string {
	names := make([]string, 0, len(available))
	for _, tool := range available {
		names = append(names, tool.ToolKey)
	}
	sort.Strings(names)
	listed := "none"
	if len(names) > 0 {
		listed = strings.Join(names, ", ")
	}
	return fmt.Sprintf(
		"<system_notice type=\"unknown_tool\">\n[System tool correction] The tool(s) %s are not available in this run and were NOT executed. Only call tools from this exact list: %s. If none fits, continue with the available tools or reply to the author directly.\n</system_notice>",
		strings.Join(unknown, ", "), listed,
	)
}
