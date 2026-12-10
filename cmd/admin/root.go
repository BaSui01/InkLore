package main

import (
	"context"
	"encoding/json"
	"flag"
	"os"
	"time"

	"InkLore/internal/app"
	"InkLore/internal/platform/config"
	"InkLore/internal/platform/database"
	"InkLore/internal/platform/uow"
	"InkLore/migrations"
)

func runSetRoot() {
	flags := flag.NewFlagSet("set-root", flag.ExitOnError)
	email := flags.String("email", "", "existing operator email to bind as root")
	configPath := flags.String("config", config.DefaultPath, "mounted configuration path")
	_ = flags.Parse(os.Args[2:])
	password := os.Getenv("INKLORE_ROOT_PASSWORD")
	_ = os.Unsetenv("INKLORE_ROOT_PASSWORD")
	if password == "" {
		fail("INKLORE_ROOT_PASSWORD is required")
	}
	cfg, err := config.Bootstrap(*configPath)
	if err != nil {
		fail("invalid configuration")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	db, err := database.Open(ctx, database.OptionsFromConfig(cfg))
	if err != nil {
		fail("PostgreSQL unavailable")
	}
	defer func() { _ = database.Close(db) }()
	if database.Verify(ctx, db, migrations.FS(), migrations.Dir) != nil {
		fail("apply and verify migrations before setting root credentials")
	}
	manager, err := uow.New(db)
	if err != nil {
		fail("cannot initialize transaction manager")
	}
	err = app.SetRootCredentials(ctx, manager, *email, password)
	password = ""
	if err != nil {
		fail("root credentials were not updated; verify the operator email, password and migration state")
	}
	_ = json.NewEncoder(os.Stdout).Encode(struct {
		Username string `json:"username"`
	}{Username: "root"})
}

func runCreateMCPKey() {
	flags := flag.NewFlagSet("create-mcp-key", flag.ExitOnError)
	email := flags.String("email", "", "operator email (defaults to active root/super_admin)")
	username := flags.String("username", "", "operator username (optional)")
	tenantID := flags.String("tenant-id", "", "target tenant UUID (optional)")
	name := flags.String("name", "Antigravity 本地运维", "MCP API key display name")
	readOnly := flags.Bool("read-only", false, "create read-only auditor MCP key")
	expiresDays := flags.Int("expires-days", 0, "optional expiration days (0 = never expires)")
	configPath := flags.String("config", config.DefaultPath, "mounted configuration path")
	_ = flags.Parse(os.Args[2:])

	cfg, err := config.Bootstrap(*configPath)
	if err != nil {
		fail("invalid configuration")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	db, err := database.Open(ctx, database.OptionsFromConfig(cfg))
	if err != nil {
		fail("PostgreSQL unavailable")
	}
	defer func() { _ = database.Close(db) }()
	if database.Verify(ctx, db, migrations.FS(), migrations.Dir) != nil {
		fail("apply and verify migrations before creating MCP API key")
	}
	manager, err := uow.New(db)
	if err != nil {
		fail("cannot initialize transaction manager")
	}
	created, err := app.CreateOperatorMCPKey(ctx, manager, *email, *username, *tenantID, *name, *readOnly, *expiresDays)
	if err != nil {
		fail("failed to create MCP API key: " + err.Error())
	}
	_ = json.NewEncoder(os.Stdout).Encode(created)
}
