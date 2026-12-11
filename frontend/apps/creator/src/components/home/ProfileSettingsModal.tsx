import { useEffect, useRef, useState } from "react";
import { ChevronRight, Languages, Moon, SlidersHorizontal, Sun, Upload, User } from "lucide-react";
import { Button, Input, Modal, useTheme, useToast } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { safeErrorText } from "@inklore/transport";
import { useCreatorSession } from "../../context/CreatorSessionContext";
import { HomeNotice } from "./HomeNotice";

export interface ProfileSettingsModalProps {
  open: boolean;
  onClose: () => void;
  onOpenAgentSettings?: () => void;
}

export function ProfileSettingsModal({ open, onClose, onOpenAgentSettings }: ProfileSettingsModalProps) {
  const { t, locale, setLocale } = useI18n();
  const { mode, setMode } = useTheme();
  const toast = useToast();
  const { principal, profile, refreshProfile, updateProfile } = useCreatorSession();

  const [displayName, setDisplayName] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [avatarBroken, setAvatarBroken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setAvatarBroken(false);
    setDisplayName(profile?.display_name ?? principal?.display_name ?? "");
    setAvatarUrl(profile?.avatar_url ?? principal?.avatar_url ?? "");
    if (!profile) {
      void refreshProfile()
        .then((loaded) => {
          if (!loaded) return;
          setDisplayName(loaded.display_name);
          setAvatarUrl(loaded.avatar_url);
        })
        .catch(() => {
          // Non-fatal: fallback to principal metadata already in memory
        });
    }
  }, [open, profile, principal, refreshProfile]);

  const initialChar = Array.from(displayName.trim() || principal?.display_name || t("home.author"))[0] || "A";

  const isDirty =
    displayName.trim() !== (profile?.display_name ?? principal?.display_name ?? "").trim() ||
    avatarUrl.trim() !== (profile?.avatar_url ?? principal?.avatar_url ?? "").trim();

  const handleAvatarFile = async (file: File) => {
    if (!file) return;
    setUploading(true);
    setUploadPct(0);
    setError(null);
    const chunkSize = 1024 * 1024; // 1 MiB chunks
    const sessionKey = `inklore.avatar.upload.${file.name}.${file.size}.${file.lastModified}`;
    const jsonFetch = async <T,>(url: string, init?: RequestInit): Promise<T> => {
      const res = await fetch(url, {
        credentials: "include",
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...(init?.headers ?? {}),
        },
      });
      const payload = (await res.json().catch(() => null)) as { data?: T; error?: { message?: string } } | null;
      if (!res.ok || !payload?.data) {
        throw new Error(payload?.error?.message || `HTTP ${res.status}`);
      }
      return payload.data;
    };
    try {
      let uploadId = "";
      let uploadedParts = new Set<number>();
      try {
        const cached = sessionStorage.getItem(sessionKey);
        if (cached) {
          const existing = await jsonFetch<{ upload_id: string; status: string; parts: Array<{ part_number: number }> }>(
            `/v1/platform/files/uploads/${encodeURIComponent(cached)}`
          );
          if (existing.status === "uploading") {
            uploadId = existing.upload_id;
            uploadedParts = new Set(existing.parts.map((p: { part_number: number }) => p.part_number));
          }
        }
      } catch {
        // Start a fresh upload session if resume lookup fails
      }

      if (!uploadId) {
        const init = await jsonFetch<{ upload_id: string }>("/v1/platform/files/uploads", {
          method: "POST",
          body: JSON.stringify({
            filename: file.name,
            media_type: file.type || "image/png",
            purpose: "avatar",
            total_bytes: file.size,
            chunk_size: chunkSize,
          }),
        });
        uploadId = init.upload_id;
        try {
          sessionStorage.setItem(sessionKey, uploadId);
        } catch {
          // Ignore storage errors
        }
      }

      const totalParts = Math.max(1, Math.ceil(file.size / chunkSize));
      for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
        if (!uploadedParts.has(partNumber)) {
          const start = (partNumber - 1) * chunkSize;
          const end = Math.min(file.size, start + chunkSize);
          const slice = file.slice(start, end);
          const res = await fetch(`/v1/platform/files/uploads/${encodeURIComponent(uploadId)}/parts/${partNumber}`, {
            method: "PUT",
            credentials: "include",
            body: slice,
          });
          if (!res.ok) {
            throw new Error(`Upload part ${partNumber} failed (${res.status})`);
          }
        }
        setUploadPct(Math.round((partNumber / totalParts) * 100));
      }

      const completed = await jsonFetch<{ id: string }>(
        `/v1/platform/files/uploads/${encodeURIComponent(uploadId)}/complete`,
        { method: "POST", body: "{}" }
      );
      try {
        sessionStorage.removeItem(sessionKey);
      } catch {
        // Ignore storage errors
      }
      setAvatarUrl(`/v1/platform/files/${completed.id}/download`);
      setAvatarBroken(false);
      toast.success(t("home.profile.avatarUploadDone"));
    } catch (cause) {
      setError(cause);
      toast.error(safeErrorText(cause, t));
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const trimmedName = displayName.trim();
    const trimmedAvatar = avatarUrl.trim();
    const nameCount = [...trimmedName].length;
    const validAvatar =
      !trimmedAvatar ||
      (trimmedAvatar.startsWith("/") && !trimmedAvatar.startsWith("//")) ||
      /^https?:\/\/\S+$/i.test(trimmedAvatar);

    if (nameCount < 1 || nameCount > 60 || [...trimmedAvatar].length > 500 || !validAvatar) {
      setError(new Error(t("home.profile.validation")));
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const expectedRevision = profile?.revision ?? principal?.user_revision ?? 1;
      await updateProfile({
        display_name: trimmedName,
        avatar_url: trimmedAvatar,
        expected_revision: expectedRevision,
      });
      toast.success(t("home.profile.saved"));
      onClose();
    } catch (cause) {
      setError(cause);
      toast.error(safeErrorText(cause, t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!saving) onClose();
      }}
      dirty={isDirty}
      maxWidth="md"
      title={
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--border-decorative)] bg-[var(--bg-subtle)] text-sm font-semibold text-[var(--action-primary)]">
            {avatarUrl.trim() && !avatarBroken ? (
              <img
                src={avatarUrl.trim()}
                alt={displayName || t("home.author")}
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover"
                onError={() => setAvatarBroken(true)}
              />
            ) : (
              initialChar
            )}
          </span>
          <div className="min-w-0">
            <h2 className="inklore-brand-serif text-base font-semibold text-[var(--text-primary)]">
              {t("home.profile.settings")}
            </h2>
            <p className="mt-0.5 text-[11.5px] font-normal text-[var(--text-muted)]">
              {t("home.profile.subtitle")}
            </p>
          </div>
        </div>
      }
      footer={({ requestClose }) => (
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--text-muted)]">
            {!isDirty && !saving ? t("home.profile.noChanges") : ""}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={requestClose} disabled={saving}>
              {t("home.cancel")}
            </Button>
            <Button
              type="submit"
              form="creator-profile-form"
              variant="primary"
              loading={saving}
              disabled={!isDirty || uploading}
            >
              {t("home.profile.save")}
            </Button>
          </div>
        </div>
      )}
    >
      <form id="creator-profile-form" onSubmit={handleSubmit} className="space-y-4">
        {error != null && <HomeNotice error={error} />}

        <div className="flex items-center gap-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-subtle)] text-base font-bold text-[var(--action-primary)]">
            {avatarUrl.trim() && !avatarBroken ? (
              <img
                src={avatarUrl.trim()}
                alt={displayName || t("home.author")}
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover"
                onError={() => setAvatarBroken(true)}
              />
            ) : (
              initialChar
            )}
          </span>
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving || uploading}
                onClick={() => fileInputRef.current?.click()}
                icon={<Upload size={14} aria-hidden="true" />}
              >
                {uploading ? `${uploadPct}%` : t("home.profile.avatarUpload")}
              </Button>
              {avatarUrl.trim() ? (
                <button
                  type="button"
                  disabled={saving || uploading}
                  className="rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                  onClick={() => {
                    setAvatarUrl("");
                    setAvatarBroken(false);
                  }}
                >
                  {t("home.profile.avatarClear")}
                </button>
              ) : null}
            </div>
            {uploading ? (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                <div
                  className="h-full rounded-full bg-[var(--action-primary)] transition-[width] duration-150"
                  style={{ width: `${uploadPct}%` }}
                />
              </div>
            ) : (
              <p className="truncate text-[11px] text-[var(--text-muted)]">
                {t("home.profile.avatarPlaceholder")}
              </p>
            )}
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={(e) => {
              const picked = e.target.files?.[0];
              e.target.value = "";
              if (picked) void handleAvatarFile(picked);
            }}
          />
        </div>

        {profile?.email ? (
          <div className="space-y-1">
            <span className="block text-xs font-medium text-[var(--text-secondary)]">
              {t("home.profile.email")}
            </span>
            <div className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-3 py-2 text-xs text-[var(--text-muted)]">
              <User size={14} aria-hidden="true" />
              <span>{profile.email}</span>
            </div>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label htmlFor="profile-display-name" className="block text-xs font-medium text-[var(--text-primary)]">
            {t("home.profile.displayName")}
          </label>
          <Input
            id="profile-display-name"
            value={displayName}
            disabled={saving}
            maxLength={60}
            required
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={t("home.profile.displayNamePlaceholder")}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="profile-avatar-url" className="block text-xs font-medium text-[var(--text-primary)]">
            {t("home.profile.avatarUrl")}
          </label>
          <Input
            id="profile-avatar-url"
            value={avatarUrl}
            disabled={saving || uploading}
            maxLength={500}
            onChange={(e) => {
              setAvatarUrl(e.target.value);
              setAvatarBroken(false);
            }}
            placeholder={t("home.profile.avatarPlaceholder")}
          />
        </div>

        <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
          <span className="block text-xs font-medium text-[var(--text-primary)]">
            {t("home.profile.preferences")}
          </span>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-3 py-2">
              <span className="flex items-center gap-1.5 text-xs text-[var(--text-primary)]">
                {mode === "light" ? <Moon size={14} aria-hidden="true" /> : <Sun size={14} aria-hidden="true" />}
                <span>{t("home.profile.theme")}</span>
              </span>
              <div
                role="radiogroup"
                aria-label={t("home.profile.theme")}
                className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "light"}
                  onClick={() => setMode("light")}
                  className={`rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                    mode === "light"
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {t("theme.lightShort")}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "dark"}
                  onClick={() => setMode("dark")}
                  className={`rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                    mode === "dark"
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {t("theme.darkShort")}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-3 py-2">
              <span className="flex items-center gap-1.5 text-xs text-[var(--text-primary)]">
                <Languages size={14} aria-hidden="true" />
                <span>{t("home.profile.language")}</span>
              </span>
              <div
                role="radiogroup"
                aria-label={t("home.profile.language")}
                className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={locale === "zh-CN"}
                  onClick={() => setLocale("zh-CN")}
                  className={`rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                    locale === "zh-CN"
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  中文
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={locale === "en-US"}
                  onClick={() => setLocale("en-US")}
                  className={`rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                    locale === "en-US"
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  EN
                </button>
              </div>
            </div>
          </div>

          {onOpenAgentSettings ? (
            <button
              type="button"
              disabled={isDirty || saving || uploading}
              onClick={() => {
                onClose();
                onOpenAgentSettings();
              }}
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] px-3.5 py-2.5 text-left transition-colors hover:border-[var(--border-control)] hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-55 cursor-pointer"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--action-primary)]">
                  <SlidersHorizontal size={15} aria-hidden="true" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-xs font-semibold text-[var(--text-primary)]">
                    {t("agentWorkbench.openAgentSettings")}
                  </span>
                  <span className="block truncate text-[11px] text-[var(--text-muted)]">
                    {t("home.profile.openAgentSettingsDesc")}
                  </span>
                </span>
              </span>
              <ChevronRight size={15} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}
