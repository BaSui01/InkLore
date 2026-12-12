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

// EncryptMCPServerSecret seals an external MCP credential with AES-256-GCM and HMAC-SHA256 fingerprint.
func EncryptMCPServerSecret(tenantID, plaintext string) (ciphertext string, fingerprint string, err error) {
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
	aad := mcpSecretAAD(tenantID)
	sealed := gcm.Seal(nonce, nonce, []byte(trimmed), aad)

	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(tenantID))
	mac.Write([]byte{0})
	mac.Write([]byte(trimmed))

	return base64.StdEncoding.EncodeToString(sealed), hex.EncodeToString(mac.Sum(nil)), nil
}

func mcpSecretAAD(tenantID string) []byte {
	trimmed := strings.TrimSpace(tenantID)
	if trimmed == "" {
		return nil
	}
	return []byte("tenant:" + trimmed)
}

// DecryptMCPServerSecret decrypts a sealed external MCP credential without tenant AAD (legacy helper).
func DecryptMCPServerSecret(ciphertext string) (string, error) {
	return DecryptMCPServerSecretForTenant("", ciphertext)
}

// DecryptMCPServerSecretForTenant decrypts a sealed external MCP credential bound to tenantID.
func DecryptMCPServerSecretForTenant(tenantID, ciphertext string) (string, error) {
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
	plain, err := gcm.Open(nil, raw[:nonceSize], raw[nonceSize:], mcpSecretAAD(tenantID))
	if err != nil || len(plain) == 0 {
		return "", errors.New("mcp secret: decryption failed")
	}
	defer clear(plain)
	return string(plain), nil
}

func resolveMCPServerAuthHeader(srv *d.MCPServer, allowlist d.MCPDeploymentAllowlistPort) (string, error) {
	if srv == nil {
		return "", errors.New("mcp server missing")
	}
	switch srv.SecretKind {
	case d.MCPSecretKindSecretStore:
		if strings.TrimSpace(srv.EncryptedSecret) == "" {
			return "", errors.New("mcp secret store credential is empty")
		}
		tok, err := DecryptMCPServerSecretForTenant(srv.TenantID, srv.EncryptedSecret)
		if err != nil {
			return "", err
		}
		return normalizeMCPAuthHeader(tok), nil
	default:
		if allowlist != nil {
			if err := allowlist.ValidateEnvRef(srv.EnvRef); err != nil {
				return "", err
			}
		}
		tok := strings.TrimSpace(os.Getenv(srv.EnvRef))
		if tok == "" {
			return "", nil
		}
		return normalizeMCPAuthHeader(tok), nil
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
