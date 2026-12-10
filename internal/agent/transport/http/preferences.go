package http

import (
	"context"
	"strings"
	"unicode/utf8"

	d "InkLore/internal/agent/domain"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/response"
	"github.com/gin-gonic/gin"
)

type savePreferencesInput struct {
	NovelID   string                         `json:"novel_id,omitempty"`
	Items     []d.CreatorAgentPreference     `json:"items"`
	Workspace *d.CreatorWorkspacePreferences `json:"workspace,omitempty"`
}

func (h *Handler) listCreatorPreferences(c *gin.Context) {
	p, ok := h.authenticate(c, "creator", false)
	if !ok {
		return
	}
	if h.Runs == nil {
		response.Fail(c, bad())
		return
	}
	novelID := strings.TrimSpace(c.Query("novel_id"))
	bundle, err := h.Runs.GetCreatorPreferencesBundle(c.Request.Context(), p, novelID)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, 200, bundle)
}

func (h *Handler) saveCreatorPreferences(c *gin.Context) {
	p, ok := h.authenticate(c, "creator", true)
	if !ok {
		return
	}
	if h.Runs == nil {
		response.Fail(c, bad())
		return
	}
	input, raw, err := readStrictJSON[savePreferencesInput](c)
	if err != nil {
		response.Fail(c, err)
		return
	}
	h.command(c, p, raw, 200, func(ctx context.Context, current identity.Principal) error {
		return h.Runs.AuthorizeCreator(current)
	}, func(ctx context.Context) (any, error) {
		saved, saveErr := h.Runs.SaveCreatorPreferencesBundle(ctx, p, input.NovelID, input.Items, input.Workspace)
		if saveErr != nil {
			return nil, saveErr
		}
		return saved, nil
	})
}

type learnPreferencesInput struct {
	NovelID         string `json:"novel_id,omitempty"`
	ChapterID       string `json:"chapter_id,omitempty"`
	OriginalText    string `json:"original_text"`
	EditedText      string `json:"edited_text"`
	RejectionReason string `json:"rejection_reason,omitempty"`
}

type learnedPreferenceProposal struct {
	Title     string   `json:"title"`
	Category  string   `json:"category"`
	Content   string   `json:"content"`
	Rationale string   `json:"rationale"`
	Tags      []string `json:"tags"`
}

func (h *Handler) learnCreatorPreferences(c *gin.Context) {
	p, ok := h.authenticate(c, "creator", false)
	if !ok {
		return
	}
	if h.Runs == nil {
		response.Fail(c, bad())
		return
	}
	if err := h.Runs.AuthorizeCreator(p); err != nil {
		response.Fail(c, err)
		return
	}
	input, _, err := readStrictJSON[learnPreferencesInput](c)
	if err != nil {
		response.Fail(c, err)
		return
	}
	proposals := buildPreferenceProposals(input)
	response.OK(c, 200, gin.H{
		"novel_id":   strings.TrimSpace(input.NovelID),
		"chapter_id": strings.TrimSpace(input.ChapterID),
		"proposals":  proposals,
	})
}

func buildPreferenceProposals(in learnPreferencesInput) []learnedPreferenceProposal {
	orig := strings.TrimSpace(in.OriginalText)
	edited := strings.TrimSpace(in.EditedText)
	reason := strings.TrimSpace(in.RejectionReason)

	proposals := make([]learnedPreferenceProposal, 0, 3)
	if reason != "" {
		proposals = append(proposals, learnedPreferenceProposal{
			Title:     "创作避忌与审美修正规则",
			Category:  "style_bible",
			Content:   "作者明确指出需要避免或调整的写法：" + reason,
			Rationale: "提炼自作者拒稿或修订批注，经确认后注入创作上下文。",
			Tags:      []string{"rsi-l2", "author-feedback"},
		})
	}

	origLen := utf8.RuneCountInString(orig)
	editLen := utf8.RuneCountInString(edited)
	if origLen > 0 && editLen > 0 {
		switch {
		case float64(editLen) < float64(origLen)*0.75:
			proposals = append(proposals, learnedPreferenceProposal{
				Title:     "精炼叙事节奏偏好",
				Category:  "style_bible",
				Content:   "删减冗余环境描写与解释性旁白，优先使用简洁短句推进动作与冲突。",
				Rationale: "作者手改大幅压缩了原生成稿字数（压缩率超过 25%）。",
				Tags:      []string{"rsi-l2", "concise-pacing"},
			})
		case float64(editLen) > float64(origLen)*1.30:
			proposals = append(proposals, learnedPreferenceProposal{
				Title:     "细节铺陈与氛围深化偏好",
				Category:  "style_bible",
				Content:   "需要增加五感细节、心理活动与场景过渡，避免情节跳步过快。",
				Rationale: "作者手改对原生成稿进行了显著扩写（增幅超过 30%）。",
				Tags:      []string{"rsi-l2", "rich-detail"},
			})
		}

		origQuotes := strings.Count(orig, "“") + strings.Count(orig, "\"")
		editQuotes := strings.Count(edited, "“") + strings.Count(edited, "\"")
		if editQuotes > origQuotes+2 {
			proposals = append(proposals, learnedPreferenceProposal{
				Title:     "高对白驱动偏好",
				Category:  "style_bible",
				Content:   "提高人物对话占比，通过台词交锋而非旁白总结揭示角色意图。",
				Rationale: "作者改写版明显增加了人物对话轮次。",
				Tags:      []string{"rsi-l2", "dialogue-driven"},
			})
		}
	}

	if len(proposals) == 0 {
		proposals = append(proposals, learnedPreferenceProposal{
			Title:     "当前段落文风基准沉淀",
			Category:  "style_bible",
			Content:   "延续当前章节定稿版的句式节奏、人物称谓与情绪克制尺度。",
			Rationale: "基于当前文本对照提炼的可复用文风约束。",
			Tags:      []string{"rsi-l2", "style-baseline"},
		})
	}
	return proposals
}
