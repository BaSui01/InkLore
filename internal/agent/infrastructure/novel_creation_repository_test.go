package infrastructure

import (
	"testing"

	d "InkLore/internal/agent/domain"
)

func TestMarshalGuideJSONTypedNilReturnsSQLNil(t *testing.T) {
	var qNil *d.NovelGuideQuestion
	gotQ, err := marshalGuideJSON(qNil)
	if err != nil || gotQ != nil {
		t.Fatalf("nil question = (%v, %v), want (nil, nil)", gotQ, err)
	}

	var pNil *d.NovelGuideProposal
	gotP, err := marshalGuideJSON(pNil)
	if err != nil || gotP != nil {
		t.Fatalf("nil proposal = (%v, %v), want (nil, nil)", gotP, err)
	}

	q := &d.NovelGuideQuestion{Text: "选择视角？", Suggestions: []string{"第一人称", "第三人称"}}
	gotVal, err := marshalGuideJSON(q)
	if err != nil {
		t.Fatalf("non-nil question: %v", err)
	}
	s, ok := gotVal.(string)
	if !ok || s == "null" || s == "" {
		t.Fatalf("unexpected encoded question: %#v", gotVal)
	}
}
