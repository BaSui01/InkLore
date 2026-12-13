package adapters_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	agentdomain "InkLore/internal/agent/domain"
	"InkLore/internal/app/adapters"
	contentapp "InkLore/internal/content/application"
	contentdomain "InkLore/internal/content/domain"
)

type compilerStubRepo struct {
	contentapp.Repository
	novel contentdomain.Novel
	body  contentdomain.ChapterRecord
	org   contentdomain.Organization
}

func (r compilerStubRepo) Novel(context.Context, contentapp.Owner, string, bool) (contentdomain.Novel, error) {
	return r.novel, nil
}
func (r compilerStubRepo) Chapter(context.Context, contentapp.Owner, string, bool) (contentdomain.ChapterRecord, error) {
	return r.body, nil
}
func (r compilerStubRepo) Organization(context.Context, contentapp.Owner) (contentdomain.Organization, error) {
	return r.org, nil
}

func TestContextCompilerAssemblesBudgetedLayers(t *testing.T) {
	tenantID := "11111111-1111-4111-8111-111111111111"
	userID := "22222222-2222-4222-8222-222222222222"
	novelID := "33333333-3333-4333-8333-333333333333"
	chapterID := "44444444-4444-4444-8444-444444444444"
	prevChapterID := "55555555-5555-4555-8555-555555555555"

	svc, err := contentapp.New(contentapp.Options{
		Repo: compilerStubRepo{
			novel: contentdomain.Novel{
				ID:             novelID,
				TenantID:       tenantID,
				OwnerID:        userID,
				Revision:       4,
				Title:          "星穹孤灯",
				Category:       "科幻悬疑",
				Status:         "active",
				Logline:        "一盏熄灭千年的观测灯塔再次亮起",
				Tone:           "冷峻悬疑",
				NarrativePOV:   "第三人称有限视角",
				TargetAudience: "硬核科幻悬疑读者",
				Tags:           []string{"太空歌剧", "悬疑"},
			},
			body: contentdomain.ChapterRecord{
				Chapter: contentdomain.Chapter{
					ID:       chapterID,
					Revision: 3, ContentHash: strings.Repeat("a", 64),
					NovelID:   novelID,
					Title:     "第二章 潮汐回响",
					Status:    "draft",
					WordCount: 120,
				},
				Body: "观测站外风雪骤起，林默握紧手中的旧铜匙。",
			},
			org: contentdomain.Organization{
				Chapters: []contentdomain.Chapter{
					{ID: prevChapterID, Revision: 1, Title: "第一章 寒潮", Status: "confirmed", WordCount: 2400, ChapterSummary: "林默抵达北境观测站。"},
					{ID: chapterID, Title: "第二章 潮汐回响", Status: "draft", WordCount: 120},
				},
			},
		},
		UOW:         boundNovelUOW{},
		Scope:       boundNovelScope{novelID: novelID},
		Identity:    boundNovelIdentity{},
		Idempotency: boundNovelIdemp{},
		Cursor:      boundNovelCursor{},
		Events:      boundNovelEvents{},
		World:       boundNovelWorld{},
	})
	if err != nil {
		t.Fatalf("contentapp.New: %v", err)
	}

	compiler := adapters.NewAgentContextCompiler(svc, nil, nil, nil, nil)
	res, err := compiler.CompileRunContext(context.Background(), agentdomain.ContextCompileInput{
		TenantID:       tenantID,
		OwnerUserID:    userID,
		RunID:          "66666666-6666-4666-8666-666666666666",
		NovelID:        novelID,
		ChapterID:      chapterID,
		SourceRevision: 3, SourceHash: strings.Repeat("a", 64),
		Selection: &agentdomain.Selection{StartOffset: 7, EndOffset: 17, SourceHash: strings.Repeat("a", 64)},
		MaxChars:  4000,
	})
	if err != nil {
		t.Fatalf("CompileRunContext: %v", err)
	}
	if !strings.Contains(res.ContextText, "星穹孤灯") || !strings.Contains(res.ContextText, "第二章 潮汐回响") || !strings.Contains(res.ContextText, "第一章 寒潮") {
		t.Fatalf("expected novel, current chapter, and recent chapter layers, got: %s", res.ContextText)
	}
	for _, needle := range []string{"冷峻悬疑", "第三人称有限视角", "硬核科幻悬疑读者", "太空歌剧"} {
		if !strings.Contains(res.ContextText, needle) {
			t.Fatalf("expected <novel_meta> to inject %q by default, got: %s", needle, res.ContextText)
		}
	}
	var assembly map[string]any
	if err := json.Unmarshal(res.Assembly, &assembly); err != nil {
		t.Fatalf("unmarshal assembly: %v", err)
	}
	layers, ok := assembly["layers"].([]any)
	if !ok || len(layers) < 3 {
		t.Fatalf("expected at least 3 layers in assembly metadata, got %+v", assembly)
	}
}
