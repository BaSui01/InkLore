-- Extension migration: add avatar_url to platform_users for creator/admin profile settings.
ALTER TABLE platform_users
  ADD COLUMN IF NOT EXISTS avatar_url text NOT NULL DEFAULT ''
  CONSTRAINT platform_users_avatar_url_len CHECK (char_length(avatar_url) <= 500);

-- +migrate Down
ALTER TABLE platform_users
  DROP CONSTRAINT IF EXISTS platform_users_avatar_url_len,
  DROP COLUMN IF EXISTS avatar_url;
