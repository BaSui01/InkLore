package infrastructure

import (
	"context"
	"encoding/json"
	"testing"

	d "InkLore/internal/agent/domain"
	"github.com/google/uuid"
)

type stubToolExecRepo struct {
	d.GovernanceRepository
}

func TestBuiltinNovelToolSchemasMatchExecutor(t *testing.T) {
	exec := NewToolExecutor(&stubToolExecRepo{})
	tenantID := uuid.NewString()
	ctx := context.Background()

	cases := []struct {
		key        string
		sideEffect string
		approval   bool
		inSchema   string
		outSchema  string
	}{
		{novelProjectToolKey, string(d.SideEffectTransactional), false, NovelProjectInputSchema, NovelProjectOutputSchema},
		{novelChaptersToolKey, string(d.SideEffectTransactional), false, NovelChaptersInputSchema, NovelChaptersOutputSchema},
		{novelChapterDeleteToolKey, string(d.SideEffectTransactional), true, NovelChapterDeleteInputSchema, NovelChapterDeleteOutputSchema},
		{novelOutlineToolKey, string(d.SideEffectTransactional), false, NovelOutlineInputSchema, NovelOutlineOutputSchema},
		{novelWorldviewToolKey, string(d.SideEffectTransactional), false, NovelWorldviewInputSchema, NovelWorldviewOutputSchema},
		{novelKnowledgeToolKey, string(d.SideEffectTransactional), false, NovelKnowledgeInputSchema, NovelKnowledgeOutputSchema},
		{novelGenerateImageToolKey, string(d.SideEffectTransactional), false, NovelGenerateImageInputSchema, NovelGenerateImageOutputSchema},
	}

	for _, tc := range cases {
		view := d.ToolView{
			ID:               uuid.NewString(),
			ToolKey:          tc.key,
			Title:            tc.key,
			Enabled:          true,
			CurrentVersionID: uuid.NewString(),
			InputSchema:      json.RawMessage(tc.inSchema),
			OutputSchema:     json.RawMessage(tc.outSchema),
			SideEffect:       tc.sideEffect,
			ApprovalRequired: tc.approval,
			TimeoutSeconds:   30,
		}
		if got := exec.ToolExecutionStatus(ctx, tenantID, view); got != d.ToolExecutionAvailable {
			t.Fatalf("tool %s expected %q, got %q", tc.key, d.ToolExecutionAvailable, got)
		}
	}
}
