package audit

import "testing"

func TestValidActionCoversCoreAndDomainActions(t *testing.T) {
	allowed := []string{
		ActionLogin,
		ActionRegister,
		ActionProfileUpdated,
		"platform.file_uploaded",
		"platform.file_deleted",
		"content.novel.created",
		"content.chapter.save",
		"content.chapter.rollback",
		"outline.clue_transitioned",
		"outline.novel_purged",
		"worldview.novel_purged",
		"worldview.relation_created",
		"worldview.fact_corrected",
		"agent.mcp_server_created",
		"llm.catalog_mutation",
		"llm.budget_configured",
		"inspiration.asset_created",
		"inspiration.asset_updated",
		"inspiration.asset_deleted",
		"inspiration.asset_restored",
		"inspiration.analysis_created",
		"inspiration.analysis_succeeded",
		"inspiration.style_created",
		"inspiration.style_updated",
		"inspiration.style_deleted",
		"inspiration.style_restored",
		"inspiration.card_created",
		"inspiration.card_updated",
		"inspiration.card_state_updated",
		"inspiration.card_deleted",
		"inspiration.card_restored",
		"inspiration.adoption_recorded",
		"inspiration.adoption_revoked",
	}
	for _, action := range allowed {
		if !validAction(action) {
			t.Fatalf("expected validAction(%q) = true, got false", action)
		}
	}

	rejected := []string{
		"",
		"auth.arbitrary_user_input",
		"inspiration.unknown_action",
		"DROP TABLE platform_audit_logs",
	}
	for _, action := range rejected {
		if validAction(action) {
			t.Fatalf("expected validAction(%q) = false, got true", action)
		}
	}
}
