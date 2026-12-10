package captcha

import (
	"context"
	"crypto/rand"
	"fmt"
	"math/big"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

const maxCaptchaItems = 4096

type CaptchaItem struct {
	Code      string
	ExpiresAt time.Time
}

type Service struct {
	mu        sync.RWMutex
	items     map[string]CaptchaItem
	ttl       time.Duration
	lastSweep time.Time
	redis     redis.UniversalClient
}

func NewService() *Service {
	return &Service{
		items: make(map[string]CaptchaItem),
		ttl:   3 * time.Minute,
	}
}

// NewServiceWithRedis constructs a captcha service backed by Redis (falling back to bounded memory if client is nil).
func NewServiceWithRedis(client redis.UniversalClient) *Service {
	s := NewService()
	s.redis = client
	return s
}

const (
	captchaUpper    = "ABCDEFGHJKLMNPQRSTUVWXYZ"
	captchaLower    = "abcdefghjkmnpqrstuvwxyz"
	captchaDigits   = "23456789"
	captchaAlphabet = captchaUpper + captchaLower + captchaDigits
)

func randomCharFrom(charset string) (byte, error) {
	idx, err := rand.Int(rand.Reader, big.NewInt(int64(len(charset))))
	if err != nil {
		return 0, err
	}
	return charset[idx.Int64()], nil
}

func (s *Service) Generate() (string, string, error) {
	// Ensure every 4-char challenge contains at least one uppercase and one lowercase letter.
	code := make([]byte, 4)
	var err error
	if code[0], err = randomCharFrom(captchaUpper); err != nil {
		return "", "", fmt.Errorf("generate captcha uppercase char: %w", err)
	}
	if code[1], err = randomCharFrom(captchaLower); err != nil {
		return "", "", fmt.Errorf("generate captcha lowercase char: %w", err)
	}
	for i := 2; i < 4; i++ {
		if code[i], err = randomCharFrom(captchaAlphabet); err != nil {
			return "", "", fmt.Errorf("generate captcha random char: %w", err)
		}
	}
	// Fisher-Yates shuffle using crypto/rand
	for i := len(code) - 1; i > 0; i-- {
		j := randInt(i + 1)
		code[i], code[j] = code[j], code[i]
	}
	captchaCode := string(code)

	svg, err := renderSVG(captchaCode)
	if err != nil {
		return "", "", fmt.Errorf("render captcha svg: %w", err)
	}

	id := uuid.NewString()
	if s.redis != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		defer cancel()
		if err := s.redis.Set(ctx, "inklore:r1:captcha:"+id, captchaCode, s.ttl).Err(); err != nil {
			return "", "", fmt.Errorf("store captcha challenge: %w", err)
		}
		return id, svg, nil
	}

	now := time.Now()
	s.mu.Lock()
	if now.Sub(s.lastSweep) >= 10*time.Second || len(s.items) >= maxCaptchaItems {
		for k, item := range s.items {
			if now.After(item.ExpiresAt) {
				delete(s.items, k)
			}
		}
		s.lastSweep = now
	}
	for len(s.items) >= maxCaptchaItems {
		var oldestID string
		var oldestExp time.Time
		for k, item := range s.items {
			if oldestID == "" || item.ExpiresAt.Before(oldestExp) {
				oldestID = k
				oldestExp = item.ExpiresAt
			}
		}
		if oldestID == "" {
			break
		}
		delete(s.items, oldestID)
	}
	s.items[id] = CaptchaItem{
		Code:      captchaCode,
		ExpiresAt: now.Add(s.ttl),
	}
	s.mu.Unlock()

	return id, svg, nil
}

func (s *Service) Verify(id string, code string) bool {
	if id == "" || strings.TrimSpace(code) == "" {
		return false
	}
	if s.redis != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		defer cancel()
		stored, err := s.redis.GetDel(ctx, "inklore:r1:captcha:"+id).Result()
		if err != nil {
			return false
		}
		return strings.EqualFold(strings.TrimSpace(stored), strings.TrimSpace(code))
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	item, exists := s.items[id]
	if !exists {
		return false
	}

	delete(s.items, id)

	if time.Now().After(item.ExpiresAt) {
		return false
	}

	return strings.EqualFold(strings.TrimSpace(item.Code), strings.TrimSpace(code))
}

func renderSVG(code string) (string, error) {
	const width = 128
	const height = 42

	var b strings.Builder
	b.WriteString(fmt.Sprintf(`<svg width="100%%" height="100%%" viewBox="0 0 %d %d" xmlns="http://www.w3.org/2000/svg" style="background:transparent;border-radius:10px;user-select:none;display:block;">`, width, height))
	b.WriteString(`<defs>`)
	b.WriteString(`<linearGradient id="c-grad" x1="0%" y1="0%" x2="100%" y2="100%">`)
	b.WriteString(`<stop offset="0%" stop-color="currentColor" stop-opacity="0.06"/>`)
	b.WriteString(`<stop offset="100%" stop-color="currentColor" stop-opacity="0.02"/>`)
	b.WriteString(`</linearGradient>`)
	b.WriteString(`<style>`)
	b.WriteString(`.c-bg{fill:url(#c-grad);}`)
	b.WriteString(`.c-line{stroke:var(--border-control,#6b7280);opacity:0.28;stroke-linecap:round;}`)
	b.WriteString(`:root.dark .c-line{stroke:var(--border-control,#94a3b8);opacity:0.32;}`)
	b.WriteString(`.c-dot{fill:var(--text-muted,#526071);opacity:0.22;}`)
	b.WriteString(`:root.dark .c-dot{fill:var(--text-muted,#b5c0d0);opacity:0.26;}`)
	b.WriteString(`.c-txt-0{fill:#1d4ed8;}:root.dark .c-txt-0{fill:#93c5fd;}`)
	b.WriteString(`.c-txt-1{fill:#0f766e;}:root.dark .c-txt-1{fill:#5eead4;}`)
	b.WriteString(`.c-txt-2{fill:#4338ca;}:root.dark .c-txt-2{fill:#a5b4fc;}`)
	b.WriteString(`.c-txt-3{fill:#b45309;}:root.dark .c-txt-3{fill:#fcd34d;}`)
	b.WriteString(`.c-txt-4{fill:#be123c;}:root.dark .c-txt-4{fill:#fda4af;}`)
	b.WriteString(`.c-txt-5{fill:#6d28d9;}:root.dark .c-txt-5{fill:#c4b5fd;}`)
	b.WriteString(`</style>`)
	b.WriteString(`</defs>`)
	b.WriteString(fmt.Sprintf(`<rect width="%d" height="%d" rx="10" class="c-bg"/>`, width, height))

	for i := 0; i < 3; i++ {
		x1, y1 := randInt(width/4), 6+randInt(height-12)
		cx1, cy1 := randInt(width), randInt(height)
		cx2, cy2 := randInt(width), randInt(height)
		x2, y2 := width-randInt(width/4), 6+randInt(height-12)
		b.WriteString(fmt.Sprintf(`<path d="M%d,%d C%d,%d %d,%d %d,%d" stroke-width="1.25" fill="none" class="c-line"/>`, x1, y1, cx1, cy1, cx2, cy2, x2, y2))
	}

	for i := 0; i < 18; i++ {
		cx := 6 + randInt(width-12)
		cy := 5 + randInt(height-10)
		r := 1 + randInt(2)
		b.WriteString(fmt.Sprintf(`<circle cx="%d" cy="%d" r="%d" class="c-dot"/>`, cx, cy, r))
	}

	xStep := (width - 28) / len(code)
	glyphNodes := make([]string, 0, len(code))
	for i, ch := range code {
		x := 18 + i*xStep + randInt(5) - 2
		y := 28 + randInt(6) - 3
		rotate := randInt(33) - 16
		clsIdx := (i + randInt(6)) % 6
		fontSize := 21 + randInt(4)
		glyphNodes = append(glyphNodes, fmt.Sprintf(`<text x="%d" y="%d" font-family="'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace" font-size="%d" font-weight="700" class="c-txt-%d" transform="rotate(%d %d %d)" text-anchor="middle">%c</text>`, x, y, fontSize, clsIdx, rotate, x, y, ch))
	}
	for i := len(glyphNodes) - 1; i > 0; i-- {
		j := randInt(i + 1)
		glyphNodes[i], glyphNodes[j] = glyphNodes[j], glyphNodes[i]
	}
	for _, node := range glyphNodes {
		b.WriteString(node)
	}

	b.WriteString("</svg>")
	return b.String(), nil
}

func randInt(max int) int {
	if max <= 0 {
		return 0
	}
	n, err := rand.Int(rand.Reader, big.NewInt(int64(max)))
	if err != nil {
		return 0
	}
	return int(n.Int64())
}
