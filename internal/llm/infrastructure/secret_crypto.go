package infrastructure

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"io"
	"os"
	"regexp"
	"strings"

	d "InkLore/internal/llm/domain"
)

var envNameRegex = regexp.MustCompile(`^[A-Z_][A-Z0-9_]*$`)

// MaskSecret redacts secret locators/values before returning metadata or logs.
func MaskSecret(value string) string {
	if strings.TrimSpace(value) == "" {
		return "****"
	}
	return "****"
}

func deriveLLMSecretKey() []byte {
	if pepper := os.Getenv("LLM_SECRET_PEPPER"); len(pepper) >= 32 {
		sum := sha256.Sum256([]byte("inklore_llm_aes_key:" + pepper))
		return sum[:]
	}
	if encKey := os.Getenv("ENCRYPTION_KEY"); len(encKey) >= 32 {
		sum := sha256.Sum256([]byte("inklore_llm_secret_pepper:" + encKey))
		return sum[:]
	}
	return nil
}

// EncryptKeySecret encrypts an upstream API key using AES-256-GCM and computes
// its HMAC-SHA256 fingerprint so plaintext never enters the database.
func EncryptKeySecret(providerID, plaintext string) (ciphertext string, fingerprint string, err error) {
	trimmed := strings.TrimSpace(plaintext)
	if trimmed == "" {
		return "", "", d.ErrSecret
	}
	key := deriveLLMSecretKey()
	if len(key) < 32 {
		return "", "", d.ErrSecret
	}
	defer clear(key)

	block, err := aes.NewCipher(key)
	if err != nil {
		return "", "", d.ErrSecret
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", "", d.ErrSecret
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", "", d.ErrSecret
	}
	sealed := gcm.Seal(nonce, nonce, []byte(trimmed), nil)

	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(providerID))
	mac.Write([]byte{0})
	mac.Write([]byte(trimmed))

	return base64.StdEncoding.EncodeToString(sealed), hex.EncodeToString(mac.Sum(nil)), nil
}

// DecryptKeySecret decrypts an AES-256-GCM encrypted upstream API key in memory.
func DecryptKeySecret(ciphertext string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(ciphertext))
	if err != nil || len(raw) == 0 {
		return nil, d.ErrSecret
	}
	key := deriveLLMSecretKey()
	if len(key) < 32 {
		return nil, d.ErrSecret
	}
	defer clear(key)

	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, d.ErrSecret
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, d.ErrSecret
	}
	nonceSize := gcm.NonceSize()
	if len(raw) <= nonceSize {
		return nil, d.ErrSecret
	}
	nonce, payload := raw[:nonceSize], raw[nonceSize:]
	plain, err := gcm.Open(nil, nonce, payload, nil)
	if err != nil || len(plain) == 0 {
		return nil, d.ErrSecret
	}
	return plain, nil
}

// EncryptSecret encrypts a credential string using AES-256-GCM.
func EncryptSecret(plaintext string) (string, error) {
	ciphertext, _, err := EncryptKeySecret("", plaintext)
	return ciphertext, err
}

// DecryptSecret decrypts an AES-256-GCM ciphertext into a credential string.
func DecryptSecret(ciphertext string) (string, error) {
	plain, err := DecryptKeySecret(ciphertext)
	if err != nil {
		return "", err
	}
	defer clear(plain)
	return string(plain), nil
}
