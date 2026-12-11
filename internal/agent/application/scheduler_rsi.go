package application

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	d "InkLore/internal/agent/domain"
	pe "InkLore/internal/platform/errors"
)

const (
	maxCreativeRSIRounds     = 2
	maxRecoverableToolRetry  = 4
	creativeRSIPassThreshold = 80
)

type rsiCritiqueJSON struct {
	Score      int      `json:"score"`
	Passed     bool     `json:"passed"`
	Issues     []string `json:"issues"`
	Suggestion string   `json:"suggestion"`
}

func isCreativeProseTask(taskKind string) bool {
	switch strings.TrimSpace(taskKind) {
	case "chapter_draft", "chapter_rewrite", "chapter_polish", "creative_assist":
		return true
	default:
		return false
	}
}

func isRecoverableToolError(errCode string, msg string) bool {
	c := strings.ToLower(strings.TrimSpace(errCode))
	m := strings.ToLower(strings.TrimSpace(msg))
	for _, pat := range []string{
		"version_conflict",
		"fact_conflict",
		"409",
		"validation_failed",
		"invalid_state",
		"not_found",
		"400",
		"tool_arguments_invalid",
		"expected_revision",
	} {
		if strings.Contains(c, pat) || strings.Contains(m, pat) {
			return true
		}
	}
	return false
}

func extractToolErrorDetails(err error, fallbackCode string) (string, string) {
	if err == nil {
		return fallbackCode, ""
	}
	if errors.Is(err, d.ErrToolArgumentsInvalid) {
		return "agent.tool_arguments_invalid", err.Error()
	}
	var appErr *pe.AppError
	if errors.As(err, &appErr) && appErr != nil {
		code := strings.TrimSpace(appErr.Code)
		if code == "" {
			code = fallbackCode
		}
		detail := err.Error()
		if len(appErr.Details) > 0 {
			if raw, mErr := json.Marshal(appErr.Details); mErr == nil {
				detail += " details=" + string(raw)
			}
		}
		return code, detail
	}
	return fallbackCode, err.Error()
}

var (
	reSyntheticStepLine = regexp.MustCompile(`(?i)^\[Step\s+\d+\]\s*(?:Invoking tools|Tool decision)\s*:.*$`)
	reToolTurnXMLLine   = regexp.MustCompile(`(?i)^<tool_turn\b[^>]*/>$`)
)

func isSyntheticToolStepEcho(text string) bool {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	if len(lines) == 0 {
		return false
	}
	hasLine := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		hasLine = true
		if !reSyntheticStepLine.MatchString(trimmed) && !reToolTurnXMLLine.MatchString(trimmed) {
			return false
		}
	}
	return hasLine
}

func stripSyntheticToolStepLines(text string) string {
	lines := strings.Split(text, "\n")
	kept := make([]string, 0, len(lines))
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed != "" && (reSyntheticStepLine.MatchString(trimmed) || reToolTurnXMLLine.MatchString(trimmed)) {
			continue
		}
		kept = append(kept, line)
	}
	return strings.TrimSpace(strings.Join(kept, "\n"))
}

// runCreativeQualityRSI executes bounded L1 Generate -> Critique -> Canon-Verify -> Refine
// loops strictly within run budget and deadline constraints.
func (s *Scheduler) runCreativeQualityRSI(
	ctx context.Context,
	lease *d.RunJobLease,
	run *d.AgentRun,
	node d.AgentRunNode,
	cp *nodeCheckpoint,
	defVer *d.DefinitionVersion,
	draftText string,
	compiledContext string,
) string {
	if s == nil || s.gateway == nil || run == nil || cp == nil {
		return draftText
	}
	if !isCreativeProseTask(run.TaskKind) || utf8.RuneCountInString(strings.TrimSpace(draftText)) < 400 {
		return draftText
	}

	budgetRemaining := func() bool {
		if ctx.Err() != nil {
			return false
		}
		if !run.DeadlineAt.IsZero() && !time.Now().UTC().Before(run.DeadlineAt) {
			return false
		}
		if run.MaxBudgetMicros != nil && *run.MaxBudgetMicros > 0 && cp.SpentCostMicros >= *run.MaxBudgetMicros {
			return false
		}
		return true
	}

	criticModel := cp.UserModel
	if run.DecisionModelID != nil && strings.TrimSpace(*run.DecisionModelID) != "" {
		criticModel = strings.TrimSpace(*run.DecisionModelID)
	}

	current := draftText
	scores := make([]d.RSIScoreEntry, 0, maxCreativeRSIRounds)

	for round := 1; round <= maxCreativeRSIRounds; round++ {
		if !budgetRemaining() {
			break
		}
		critiquePrompt := fmt.Sprintf(
			"Review the generated Chinese novel draft below for canon consistency, OOC risk, pacing tension, and prose craft.\nReturn ONLY valid JSON: {\"score\":0-100,\"passed\":true/false,\"issues\":[\"...\"],\"suggestion\":\"...\"}.\n\n[Draft]\n%s",
			current,
		)
		critiqueCtx, cancelCritique := context.WithDeadline(ctx, run.DeadlineAt)
		critOut, cErr := s.gateway.Generate(critiqueCtx, d.ModelGenerateInput{
			ExecutionKey:      fmt.Sprintf("%s/rsi_c_%d_%d", node.ID, node.Iteration, round),
			TenantID:          lease.TenantID,
			OwnerUserID:       run.OwnerUserID,
			RunID:             run.ID,
			NodeKey:           node.NodeKey,
			TaskKey:           run.TaskKey,
			PolicyVersionID:   run.PolicyVersionID,
			Model:             criticModel,
			SystemInstruction: "You are a strict novel quality and canon auditor. Output JSON only.",
			UserInstruction:   critiquePrompt,
			ContextText:       compiledContext,
		})
		cancelCritique()
		if critOut != nil {
			if uErr := s.recordModelUsage(ctx, lease.TenantID, run.ID, node.ID, node.NodeKey, critOut); uErr != nil {
				slog.ErrorContext(ctx, "rsi critique usage recording failed", "run_id", run.ID, "node_id", node.ID, "round", round, "error", uErr)
			}
			if critOut.CostMicros > 0 {
				cp.SpentCostMicros += critOut.CostMicros
			}
		}
		if cErr != nil || critOut == nil || critOut.FinalText == nil {
			slog.WarnContext(ctx, "rsi critique model call did not produce output", "run_id", run.ID, "node_id", node.ID, "round", round, "error", cErr)
			break
		}

		parsed, ok := parseRSICritiqueJSON(*critOut.FinalText)
		if !ok {
			slog.WarnContext(ctx, "rsi critique response was not valid json", "run_id", run.ID, "node_id", node.ID, "round", round)
			break
		}
		passed := parsed.Passed || parsed.Score >= creativeRSIPassThreshold
		entry := d.RSIScoreEntry{
			Round:   round,
			Score:   parsed.Score,
			Passed:  passed,
			Issues:  parsed.Issues,
			Refined: false,
		}

		if passed || !budgetRemaining() {
			scores = append(scores, entry)
			s.emitRSIEvaluated(ctx, lease.TenantID, run.ID, node.ID, entry)
			break
		}

		refinePrompt := fmt.Sprintf(
			"Refine the draft to resolve these editorial critique issues cleanly while preserving continuity and author intent:\nIssues: %s\nGuidance: %s\n\n[Original Draft]\n%s\n\nOutput only the improved prose.",
			strings.Join(parsed.Issues, "; "),
			parsed.Suggestion,
			current,
		)
		sysPrompt := ""
		if defVer != nil {
			sysPrompt = defVer.SystemInstruction
		}
		refineCtx, cancelRefine := context.WithDeadline(ctx, run.DeadlineAt)
		refOut, rErr := s.gateway.Generate(refineCtx, d.ModelGenerateInput{
			ExecutionKey:        fmt.Sprintf("%s/rsi_r_%d_%d", node.ID, node.Iteration, round),
			TenantID:            lease.TenantID,
			OwnerUserID:         run.OwnerUserID,
			RunID:               run.ID,
			NodeKey:             node.NodeKey,
			TaskKey:             run.TaskKey,
			PolicyVersionID:     run.PolicyVersionID,
			Model:               cp.UserModel,
			ThinkingEnabled:     cp.ThinkingEnabled,
			ReasoningEffort:     cp.ReasoningEffort,
			ServiceTier:         cp.ServiceTier,
			FastMode:            cp.FastMode,
			ExplicitTemperature: cp.Temperature,
			SystemInstruction:   sysPrompt,
			UserInstruction:     refinePrompt,
			ContextText:         compiledContext,
		})
		cancelRefine()
		if refOut != nil {
			if uErr := s.recordModelUsage(ctx, lease.TenantID, run.ID, node.ID, node.NodeKey, refOut); uErr != nil {
				slog.ErrorContext(ctx, "rsi refine usage recording failed", "run_id", run.ID, "node_id", node.ID, "round", round, "error", uErr)
			}
			if refOut.CostMicros > 0 {
				cp.SpentCostMicros += refOut.CostMicros
			}
		}
		if rErr != nil {
			slog.WarnContext(ctx, "rsi refine model call failed", "run_id", run.ID, "node_id", node.ID, "round", round, "error", rErr)
		} else if refOut != nil && refOut.FinalText != nil && strings.TrimSpace(*refOut.FinalText) != "" {
			current = *refOut.FinalText
			entry.Refined = true
		}
		scores = append(scores, entry)
		s.emitRSIEvaluated(ctx, lease.TenantID, run.ID, node.ID, entry)
		if !entry.Refined {
			break
		}
	}

	if len(scores) > 0 {
		raw, mErr := json.Marshal(scores)
		if mErr != nil {
			slog.ErrorContext(ctx, "rsi scores marshal failed", "run_id", run.ID, "node_id", node.ID, "error", mErr)
		} else if tel, ok := s.repo.(d.RunTelemetryRepository); ok {
			if uErr := tel.UpdateNodeRSI(ctx, lease.TenantID, node.ID, len(scores), raw); uErr != nil {
				slog.ErrorContext(ctx, "rsi node telemetry update failed", "run_id", run.ID, "node_id", node.ID, "error", uErr)
			}
		}
	}
	return current
}

func (s *Scheduler) emitRSIEvaluated(ctx context.Context, tenantID, runID, nodeID string, entry d.RSIScoreEntry) {
	payload, err := json.Marshal(d.RSIEvaluatedPayload{
		NodeID:  nodeID,
		Round:   entry.Round,
		Score:   entry.Score,
		Passed:  entry.Passed,
		Issues:  entry.Issues,
		Refined: entry.Refined,
	})
	if err != nil {
		return
	}
	_ = s.appendWorkerEvent(ctx, tenantID, runID, "rsi.evaluated", payload)
}

func parseRSICritiqueJSON(raw string) (rsiCritiqueJSON, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return rsiCritiqueJSON{}, false
	}
	if idx := strings.Index(trimmed, "{"); idx >= 0 {
		if end := strings.LastIndex(trimmed, "}"); end > idx {
			trimmed = trimmed[idx : end+1]
		}
	}
	var parsed rsiCritiqueJSON
	if err := json.Unmarshal([]byte(trimmed), &parsed); err != nil {
		return rsiCritiqueJSON{}, false
	}
	if parsed.Score < 0 {
		parsed.Score = 0
	} else if parsed.Score > 100 {
		parsed.Score = 100
	}
	if len(parsed.Issues) > 8 {
		parsed.Issues = parsed.Issues[:8]
	}
	_ = strconv.Itoa(parsed.Score)
	return parsed, true
}
