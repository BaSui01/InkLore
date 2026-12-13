package infrastructure

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"strings"

	d "InkLore/internal/agent/domain"
)

func deriveMCPSecretKey() []byte {
	for _, envName := range []string{"INKLORE_MCP_SECRET_PEPPER", "LLM_SECRET_PEPPER", "ENCRYPTION_KEY"} {
		if v := strings.TrimSpace(os.Getenv(envName)); len(v) >= 32 {
			sum := sha256.Sum256([]byte("inklore_agent_mcp_secret:" + v))
			return sum[:]
		}
	}
	return nil
}

// sealAgentSecret encrypts secrets with distinct additional data for each use with AES-256-GCM and HMAC-SHA256 fingerprint.
func sealAgentSecret(aad []byte, plaintext string) (ciphertext string, fingerprint string, err error) {
	trimmed := strings.TrimSpace(plaintext)
	if trimmed == "" {
		return "", "", errors.New("mcp secret: empty credential")
	}
	key := deriveMCPSecretKey()
	if len(key) < 32 {
		return "", "", errors.New("mcp secret: secret pepper/encryption key not configured")
	}
	defer clear(key)

	block, err := aes.NewCipher(key)
	if err != nil {
		return "", "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", "", err
	}
	sealed := gcm.Seal(nonce, nonce, []byte(trimmed), aad)

	mac := hmac.New(sha256.New, key)
	mac.Write(aad)
	mac.Write([]byte{0})
	mac.Write([]byte(trimmed))

	return base64.StdEncoding.EncodeToString(sealed), hex.EncodeToString(mac.Sum(nil)), nil
}

func mcpSecretAAD(tenantID, serverID, endpoint string) []byte {
	return []byte("mcp\x00" + tenantID + "\x00" + serverID + "\x00" + endpoint)
}

func openAgentSecret(aad []byte, ciphertext string) (string, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(ciphertext))
	if err != nil || len(raw) == 0 {
		return "", errors.New("mcp secret: invalid ciphertext")
	}
	key := deriveMCPSecretKey()
	if len(key) < 32 {
		return "", errors.New("mcp secret: secret pepper/encryption key not configured")
	}
	defer clear(key)

	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonceSize := gcm.NonceSize()
	if len(raw) <= nonceSize {
		return "", errors.New("mcp secret: malformed ciphertext")
	}
	plain, err := gcm.Open(nil, raw[:nonceSize], raw[nonceSize:], aad)
	if err != nil || len(plain) == 0 {
		return "", errors.New("mcp secret: decryption failed")
	}
	defer clear(plain)
	return string(plain), nil
}

func resolveMCPServerAuthHeader(srv *d.MCPServer, allowlist d.MCPDeploymentAllowlistPort) (string, error) {
	if srv == nil || !srv.CredentialBound || !srv.Enabled || srv.DeletedAt != nil || allowlist == nil {
		return "", errors.New("MCP server requires an active credential binding")
	}
	if err := allowlist.ValidateBinding(srv); err != nil {
		return "", err
	}
	switch srv.SecretKind {
	case d.MCPSecretKindSecretStore:
		if strings.TrimSpace(srv.EncryptedSecret) == "" {
			return "", errors.New("mcp secret store credential is empty")
		}
		tok, err := openAgentSecret(mcpSecretAAD(srv.TenantID, srv.ID, srv.Endpoint), srv.EncryptedSecret)
		if err != nil {
			return "", err
		}
		return normalizeMCPAuthHeader(tok), nil
	case d.MCPSecretKindEnvRef:
		tok := strings.TrimSpace(os.Getenv(srv.EnvRef))
		if tok == "" {
			return "", errors.New("MCP deployment credential unavailable")
		}
		return normalizeMCPAuthHeader(tok), nil
	default:
		return "", errors.New("invalid MCP credential kind")
	}
}

func normalizeMCPAuthHeader(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if strings.Contains(trimmed, " ") {
		return trimmed
	}
	return "Bearer " + trimmed
}
