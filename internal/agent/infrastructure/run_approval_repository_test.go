package infrastructure

import (
	"sync"
	"testing"

	"gorm.io/gorm/schema"
)

func TestApprovalJoinedRowSchemaMapping(t *testing.T) {
	parsed, err := schema.Parse(&approvalJoinedRow{}, &sync.Map{}, schema.NamingStrategy{})
	if err != nil {
		t.Fatalf("schema.Parse failed: %v", err)
	}

	requiredColumns := []string{
		"id",
		"tenant_id",
		"created_at",
		"updated_at",
		"revision",
		"owner_user_id",
		"run_id",
		"node_id",
		"execution_id",
		"tool_version_id",
		"tool_key",
		"tool_title",
		"side_effect",
		"arguments_hash",
		"source_revision",
		"status",
		"expires_at",
		"decided_at",
		"decision_reason",
		"frozen_arguments",
	}

	for _, col := range requiredColumns {
		if _, ok := parsed.FieldsByDBName[col]; !ok {
			t.Fatalf("expected column %q in parsed schema fields, got %v", col, parsed.DBNames)
		}
	}
}
