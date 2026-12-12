package domain

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestQuestionSchemaAndAnswerBoundary(t *testing.T) {
	valid := `{"title_key":"agent.clarify.title","help_key":"agent.clarify.help","context_summary":"作者选择视角","response_schema":{"type":"array","uniqueItems":true,"items":{"type":"string","enum":["first","third"]},"maxItems":2},"options":[{"value":"first","label_key":"agent.first"},{"value":"third","label_key":"agent.third"}]}`
	input, err := DecodeQuestion([]byte(valid))
	if err != nil {
		t.Fatal(err)
	}
	q := Question{AskQuestionInput: input}
	canonical, err := q.ValidateAnswer(json.RawMessage(`["third","first"]`))
	if err != nil || string(canonical) != `["first","third"]` {
		t.Fatalf("selection normalization: %s %v", canonical, err)
	}
	for _, invalid := range []string{`null`, `"first"`, `["first","first"]`, `["unknown"]`, `{"tool_scope":"external"}`, `["first","\u0000"]`} {
		if _, err := q.ValidateAnswer(json.RawMessage(invalid)); err == nil {
			t.Errorf("accepted invalid answer %s", invalid)
		}
	}
	for _, invalid := range []string{
		strings.Replace(valid, `"response_schema":{`, `"response_schema":{"$ref":"https://attacker.invalid/schema",`, 1),
		strings.Replace(valid, `"context_summary":`, `"tenant_id":"forged","context_summary":`, 1),
		strings.Replace(valid, `"maxItems":2`, `"maxItems":21`, 1),
		strings.Replace(valid, `"maxItems":2`, `"minItems":3,"maxItems":3`, 1),
		strings.Replace(valid, `"maxItems":2`, `"maxItems":2,"items":{"type":"object"}`, 1),
	} {
		if _, err := DecodeQuestion([]byte(invalid)); err == nil {
			t.Error("accepted unsafe schema")
		}
	}
	text, err := DecodeQuestion([]byte(`{"title_key":"agent.clarify.title","help_key":"agent.clarify.help","context_summary":"说明","response_schema":{"type":"string","minLength":1,"maxLength":4000},"options":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := (Question{AskQuestionInput: text}).ValidateAnswer(json.RawMessage(`"\u0000"`)); err == nil {
		t.Fatal("PostgreSQL cannot store NUL answer")
	}
	raw3000, _ := json.Marshal(strings.Repeat("汉", 3000))
	if _, err := (Question{AskQuestionInput: text}).ValidateAnswer(raw3000); err != nil {
		t.Fatalf("expected 3000 CJK runes (~9000 bytes) accepted, got: %v", err)
	}
	rawTooLong, _ := json.Marshal(strings.Repeat("汉", MaxQuestionTextAnswerRunes+1))
	if _, err := (Question{AskQuestionInput: text}).ValidateAnswer(rawTooLong); err == nil {
		t.Fatal("answer exceeded max text answer runes")
	}

	// AllowCustom on single choice and multi choice
	singleCustomRaw := `{"title_key":"agentQuestion.title","help_key":"agentQuestion.help","context_summary":"选身份","response_schema":{"type":"string","enum":["质检员","物理老师"],"allow_custom":true},"options":[{"value":"质检员","label_key":"o1"},{"value":"物理老师","label_key":"o2"}]}`
	singleCustomIn, err := DecodeQuestion([]byte(singleCustomRaw))
	if err != nil {
		t.Fatalf("DecodeQuestion single allow_custom: %v", err)
	}
	if got, err := (Question{AskQuestionInput: singleCustomIn}).ValidateAnswer(json.RawMessage(`"煤矿电工"`)); err != nil || string(got) != `"煤矿电工"` {
		t.Fatalf("expected custom single answer accepted, got %s %v", got, err)
	}
	if _, err := (Question{AskQuestionInput: singleCustomIn}).ValidateAnswer(json.RawMessage(`"   "`)); err == nil {
		t.Fatal("expected blank custom single answer rejected")
	}

	multiCustomRaw := `{"title_key":"agentQuestion.title","help_key":"agentQuestion.help","context_summary":"选侧重","response_schema":{"type":"array","uniqueItems":true,"items":{"type":"string","enum":["日常","实验"]},"minItems":1,"maxItems":3,"allow_custom":true},"options":[{"value":"日常","label_key":"o1"},{"value":"实验","label_key":"o2"}]}`
	multiCustomIn, err := DecodeQuestion([]byte(multiCustomRaw))
	if err != nil {
		t.Fatalf("DecodeQuestion multi allow_custom: %v", err)
	}
	if got, err := (Question{AskQuestionInput: multiCustomIn}).ValidateAnswer(json.RawMessage(`["自制电焊","实验"]`)); err != nil || string(got) != `["实验","自制电焊"]` {
		t.Fatalf("expected custom multi answer normalized, got %s %v", got, err)
	}

	// Multi-question batch object schema
	batchRaw := `{
		"title_key":"agentQuestion.title",
		"help_key":"agentQuestion.help",
		"context_summary":"一次性确认两项设定",
		"options":[],
		"response_schema":{
			"type":"object",
			"questions":[
				{"id":"q1","tab_label":"金手指尺度","prompt":"金手指强度选哪档？","response_schema":{"type":"string","enum":["硬核低魔","可控外挂"],"allow_custom":true},"options":[{"value":"硬核低魔","label_key":"o1"},{"value":"可控外挂","label_key":"o2"}]},
				{"id":"q2","tab_label":"日常占比","prompt":"大竹峰日常希望占多少？","response_schema":{"type":"array","uniqueItems":true,"items":{"type":"string","enum":["种田","炼器"]},"minItems":1,"maxItems":2,"allow_custom":true},"options":[{"value":"种田","label_key":"o1"},{"value":"炼器","label_key":"o2"}]},
				{"id":"q3","tab_label":"避雷清单","prompt":"有哪些需要避雷的内容？","response_schema":{"type":"string","minLength":1,"maxLength":2000},"options":[]}
			]
		}
	}`
	batchIn, err := DecodeQuestion([]byte(batchRaw))
	if err != nil {
		t.Fatalf("DecodeQuestion batch: %v", err)
	}
	batchPayload, _ := json.Marshal(map[string]any{
		"q1": "自带游标卡尺手感",
		"q2": []string{"炼器", "师兄互动"},
		"q3": strings.Repeat("汉", 3000),
	})
	batchAns, err := (Question{AskQuestionInput: batchIn}).ValidateAnswer(batchPayload)
	if err != nil {
		t.Fatalf("ValidateAnswer batch failed: %v", err)
	}
	var decodedAns map[string]any
	if json.Unmarshal(batchAns, &decodedAns) != nil || decodedAns["q1"] != "自带游标卡尺手感" {
		t.Fatalf("unexpected batch answer: %s", batchAns)
	}
	if _, err := (Question{AskQuestionInput: batchIn}).ValidateAnswer(json.RawMessage(`{"q1":"硬核低魔"}`)); err == nil {
		t.Fatal("expected incomplete batch answer rejected")
	}
}
