// Package api embeds authoritative OpenAPI JSON schema fragments for offline input validation.
package api

import _ "embed"

//go:embed common.json
var CommonJSON []byte

//go:embed llm-schemas.json
var LLMSchemasJSON []byte
