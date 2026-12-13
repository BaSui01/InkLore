package identity

import (
	"context"
	"net/url"
	"strings"
	"unicode/utf8"

	apperrors "InkLore/internal/platform/errors"
	"InkLore/internal/platform/scope"
)

// UserProfile represents editable user profile fields stored in platform_users.
type UserProfile struct {
	UserID      string `json:"user_id"`
	Email       string `json:"email"`
	DisplayName string `json:"display_name"`
	AvatarURL   string `json:"avatar_url"`
	Revision    int64  `json:"revision"`
}

// UpdateProfileInput updates display_name and avatar_url with optimistic CAS.
type UpdateProfileInput struct {
	DisplayName      string `json:"display_name"`
	AvatarURL        string `json:"avatar_url"`
	ExpectedRevision int64  `json:"expected_revision"`
}

type profileRow struct {
	ID          string
	Email       string
	DisplayName string
	AvatarURL   string
	Revision    int64
}

func validateAvatarURL(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", true
	}
	if utf8.RuneCountInString(trimmed) > 500 {
		return "", false
	}
	if strings.HasPrefix(trimmed, "/") && !strings.HasPrefix(trimmed, "//") {
		return trimmed, true
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" {
		return "", false
	}
	scheme := strings.ToLower(parsed.Scheme)
	return trimmed, scheme == "https" || scheme == "http"
}

// GetProfile returns the authenticated user's current profile from platform_users.
func (s *Service) GetProfile(ctx context.Context, p Principal) (UserProfile, error) {
	var out UserProfile
	err := s.manager.Within(ctx, func(txctx context.Context) error {
		current, err := s.Authorize(txctx, p)
		if err != nil {
			return err
		}
		db, err := s.manager.Require(txctx)
		if err != nil {
			return err
		}
		var row profileRow
		q := db.Raw("SELECT id, email, display_name, avatar_url, revision FROM platform_users WHERE id=?", current.UserID).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return unauthenticated()
		}
		out = UserProfile{
			UserID:      row.ID,
			Email:       row.Email,
			DisplayName: row.DisplayName,
			AvatarURL:   row.AvatarURL,
			Revision:    row.Revision,
		}
		return nil
	})
	return out, err
}

// UpdateProfile updates display_name and avatar_url in platform_users with CAS revision check.
func (s *Service) UpdateProfile(ctx context.Context, p Principal, input UpdateProfileInput) (UserProfile, error) {
	displayName := strings.TrimSpace(input.DisplayName)
	if nameLen := utf8.RuneCountInString(displayName); nameLen < 1 || nameLen > 60 {
		return UserProfile{}, invalid()
	}
	avatarURL, ok := validateAvatarURL(input.AvatarURL)
	if !ok {
		return UserProfile{}, invalid()
	}
	if input.ExpectedRevision < 1 || input.ExpectedRevision > scope.MaxRevision {
		return UserProfile{}, invalid()
	}

	var out UserProfile
	err := s.manager.Within(ctx, func(txctx context.Context) error {
		current, err := s.Authorize(txctx, p)
		if err != nil {
			return err
		}
		db, err := s.manager.Require(txctx)
		if err != nil {
			return err
		}
		var row profileRow
		q := db.Raw("SELECT id, email, display_name, avatar_url, revision FROM platform_users WHERE id=? FOR UPDATE", current.UserID).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return unauthenticated()
		}
		if row.Revision != input.ExpectedRevision || row.Revision >= scope.MaxRevision {
			return apperrors.Contract(409, "platform.version_conflict", map[string]any{"current_revision": row.Revision})
		}
		upd := db.Exec(
			"UPDATE platform_users SET display_name=?, avatar_url=?, revision=revision+1, updated_at=clock_timestamp() WHERE id=? AND revision=?",
			displayName, avatarURL, current.UserID, input.ExpectedRevision,
		)
		if upd.Error != nil {
			return upd.Error
		}
		if upd.RowsAffected != 1 {
			return apperrors.Contract(409, "platform.version_conflict", map[string]any{"current_revision": row.Revision})
		}
		out = UserProfile{
			UserID:      row.ID,
			Email:       row.Email,
			DisplayName: displayName,
			AvatarURL:   avatarURL,
			Revision:    row.Revision + 1,
		}
		if s.onEvent != nil {
			current.UserRevision = out.Revision
			if err := s.onEvent(txctx, Event{
				Principal:  current,
				ActorID:    current.UserID,
				TenantID:   current.TenantID,
				Audience:   current.Audience,
				ResourceID: current.UserID,
				Action:     "auth.profile_updated",
				Outcome:    "succeeded",
			}); err != nil {
				return err
			}
		}
		return nil
	})
	return out, err
}
