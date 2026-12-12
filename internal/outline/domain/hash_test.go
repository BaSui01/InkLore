package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"testing"
)

func TestNodeHashRFC8785(t *testing.T) {
	t.Parallel()

	n := Node{
		NovelID:  "novel-1",
		ParentID: nil,
		Level:    "master",
		TargetID: "target-1",
		Title:    `主线<卷>&"转义"\节` + "\n\t\x01",
		Summary:  "中文摘要\r\b\f",
	}

	wantJSON := `{"content":"中文摘要\r\b\f","key":"target-1","level":"master","links":{"novel_id":"novel-1","parent_id":null},"title":"主线<卷>&\"转义\"\\节\n\t\u0001"}`
	sum := sha256.Sum256([]byte(wantJSON))
	wantHash := hex.EncodeToString(sum[:])

	gotHash := NodeHash(n)
	if gotHash != wantHash {
		t.Fatalf("NodeHash mismatch:\n got: %s\nwant: %s", gotHash, wantHash)
	}

	parent := "parent-1"
	nWithParent := n
	nWithParent.ParentID = &parent
	if NodeHash(nWithParent) == gotHash {
		t.Fatalf("expected ParentID change to alter NodeHash")
	}
}
