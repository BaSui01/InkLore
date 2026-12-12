package main

import (
	"os"
	"path/filepath"
	"testing"
)

func writeFixtureFile(t *testing.T, root, rel, content string) {
	t.Helper()
	abs := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", abs, err)
	}
	if err := os.WriteFile(abs, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", abs, err)
	}
}

func countRuleViolations(vs []violation, rule string) int {
	n := 0
	for _, v := range vs {
		if v.Rule == rule {
			n++
		}
	}
	return n
}

func TestArchguardRulesG1ToG8(t *testing.T) {
	t.Parallel()

	t.Run("G1 and G2 import boundaries", func(t *testing.T) {
		t.Parallel()
		root := t.TempDir()
		writeFixtureFile(t, root, "internal/content/application/svc.go", `package application
import _ "InkLore/internal/worldview/infrastructure"
`)
		writeFixtureFile(t, root, "internal/platform/uow/bad.go", `package uow
import _ "InkLore/internal/agent/domain"
`)
		writeFixtureFile(t, root, "internal/app/adapters/ok.go", `package adapters
import _ "InkLore/internal/worldview/infrastructure"
`)
		files, err := collectFiles(root)
		if err != nil {
			t.Fatalf("collectFiles: %v", err)
		}
		vs := runAllChecks(root, files)
		if got := countRuleViolations(vs, "G1"); got != 1 {
			t.Fatalf("expected 1 G1 violation, got %d (%#v)", got, vs)
		}
		if got := countRuleViolations(vs, "G2"); got != 1 {
			t.Fatalf("expected 1 G2 violation, got %d (%#v)", got, vs)
		}
	})

	t.Run("G6 catches forbidden LLM env vars and allows secret bindings", func(t *testing.T) {
		t.Parallel()
		root := t.TempDir()
		writeFixtureFile(t, root, ".env.example", `APP_ENV=development
LLM_SECRET_PEPPER=
LLM_SECRET_BINDINGS=[]
LLM_MODEL=gpt-4
OPENAI_API_KEY=secret
`)
		writeFixtureFile(t, root, "internal/llm/infrastructure/bad.go", `package infrastructure
import "os"
func read() string {
	_ = os.Getenv("LLM_SECRET_BINDINGS")
	_ = os.Getenv("LLM_SECRET_PEPPER")
	_, _ = os.LookupEnv("GEMINI_API_KEY")
	return os.Getenv("OPENAI_API_KEY")
}
`)
		files, err := collectFiles(root)
		if err != nil {
			t.Fatalf("collectFiles: %v", err)
		}
		vs := runAllChecks(root, files)
		// 2 in .env.example (LLM_MODEL, OPENAI_API_KEY) + 2 in bad.go (GEMINI_API_KEY, OPENAI_API_KEY)
		if got := countRuleViolations(vs, "G6"); got != 4 {
			t.Fatalf("expected 4 G6 violations, got %d (%#v)", got, vs)
		}
	})

	t.Run("G7 blocks forbidden legacy protocol strings while allowing upstream vendor classifier", func(t *testing.T) {
		t.Parallel()
		root := t.TempDir()
		writeFixtureFile(t, root, "internal/llm/infrastructure/proto.go", `package infrastructure
func badProtos() []string {
	return []string{"ollama", "openai_responses", "gemini_interactions", "deepseek", "openai_images"}
}
`)
		writeFixtureFile(t, root, "internal/llm/infrastructure/upstream_models.go", `package infrastructure
func vendor() string { return "deepseek" }
`)
		files, err := collectFiles(root)
		if err != nil {
			t.Fatalf("collectFiles: %v", err)
		}
		vs := runAllChecks(root, files)
		// ollama, openai_responses, gemini_interactions, deepseek in proto.go; openai_images & upstream_models.go allowed
		if got := countRuleViolations(vs, "G7"); got != 4 {
			t.Fatalf("expected 4 G7 violations, got %d (%#v)", got, vs)
		}
	})

	t.Run("G8 blocks errors.Is with function call target and allows sentinel errors", func(t *testing.T) {
		t.Parallel()
		root := t.TempDir()
		writeFixtureFile(t, root, "internal/agent/application/check.go", `package application
import (
	"database/sql"
	"errors"
)
func errFn() error { return nil }
func check(err error) bool {
	if errors.Is(err, sql.ErrNoRows) {
		return true
	}
	return errors.Is(err, errFn())
}
`)
		files, err := collectFiles(root)
		if err != nil {
			t.Fatalf("collectFiles: %v", err)
		}
		vs := runAllChecks(root, files)
		if got := countRuleViolations(vs, "G8"); got != 1 {
			t.Fatalf("expected 1 G8 violation, got %d (%#v)", got, vs)
		}
	})
}
