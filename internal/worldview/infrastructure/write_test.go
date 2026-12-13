package infrastructure

import "testing"

func TestMarshalEntityAliasesNormalizesNil(t *testing.T) {
	aliases, err := marshalEntityAliases(nil)
	if err != nil {
		t.Fatalf("marshalEntityAliases(nil) failed: %v", err)
	}
	if aliases != "[]" {
		t.Fatalf("expected empty JSON array for nil entity aliases, got %q", aliases)
	}

	populated, err := marshalEntityAliases([]string{"XiaoYan"})
	if err != nil {
		t.Fatalf("marshalEntityAliases populated failed: %v", err)
	}
	if populated != `["XiaoYan"]` {
		t.Fatalf("expected [\"XiaoYan\"], got %q", populated)
	}
}
