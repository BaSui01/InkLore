/**
 * @inklore/admin-console - 成员治理相关模态框集合 (UserManagementModals)
 * 严格遵循 Zero Hardcoding Contract、No Emoji Policy 与零硬编码色彩主题
 */

import React, { useEffect, useId, useMemo, useState } from "react";
import { Check, Shield, Layers } from "lucide-react";
import { Button, CopyButton, Input, Modal } from "@inklore/ui";
import { useTranslation } from "@inklore/i18n";
import { PlatformMember, createPlatformMember, updatePlatformMember, resetMemberPassword } from "../api/adminApi";

interface CreateMemberModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}

export function CreateMemberModal({ open, onClose, onSuccess }: CreateMemberModalProps) {
  const { t } = useTranslation();
  const formId = useId();
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [roles, setRoles] = useState<string[]>(["creator"]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setEmail("");
      setDisplayName("");
      setPassword("");
      setRoles(["creator"]);
      setError(null);
    }
  }, [open]);

  const isDirty = useMemo(
    () =>
      Boolean(
        email.trim() ||
          displayName.trim() ||
          password ||
          roles.length !== 1 ||
          roles[0] !== "creator"
      ),
    [email, displayName, password, roles]
  );

  const toggleRole = (roleKey: string) => {
    setRoles((prev) => {
      if (prev.includes(roleKey)) {
        if (prev.length <= 1) {
          setError(t("admin.users.err_last_role_required"));
          return prev;
        }
        setError(null);
        return prev.filter((r) => r !== roleKey);
      } else {
        setError(null);
        return [...prev, roleKey];
      }
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !displayName.trim() || !password.trim()) {
      setError(t("admin.users.err_fields_required"));
      return;
    }
    if (password.length < 8) {
      setError(t("admin.users.form_password_hint"));
      return;
    }
    if (roles.length === 0) {
      setError(t("admin.users.err_role_required"));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await createPlatformMember({
        email: email.trim(),
        display_name: displayName.trim(),
        password,
        roles,
      });
      onSuccess(t("admin.users.success_created"));
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title={t("admin.users.modal_create_title")}
      subtitle={t("admin.users.subtitle")}
      maxWidth="lg"
      dirty={!submitting && isDirty}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={submitting} className="min-h-[44px] sm:min-h-0">
            {t("common.cancel")}
          </Button>
          <Button type="submit" form={formId} variant="primary" size="sm" loading={submitting} className="min-h-[44px] sm:min-h-0">
            {t("common.confirm")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="space-y-4 text-xs">
        {error && (
          <div role="alert" className="p-3 rounded-xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 text-[var(--status-danger)] text-xs font-medium">
            {error}
          </div>
        )}

        <div className="space-y-1.5">
          <label className="block font-semibold text-[var(--text-primary)]">
            {t("admin.users.form_email")} *
          </label>
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="author@example.com"
            required
            className="w-full text-xs"
          />
        </div>

        <div className="space-y-1.5">
          <label className="block font-semibold text-[var(--text-primary)]">
            {t("admin.users.form_display_name")} *
          </label>
          <Input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={t("admin.users.form_display_name_ph")}
            required
            className="w-full text-xs"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`${formId}-password`} className="block font-semibold text-[var(--text-primary)]">
            {t("admin.users.form_password")} *
          </label>
          <Input
            id={`${formId}-password`}
            name="new-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t("admin.users.form_password_hint")}
            autoComplete="new-password"
            required
            className="w-full text-xs"
          />
        </div>

        <div className="space-y-1.5">
          <label className="block font-semibold text-[var(--text-primary)]">
            {t("admin.users.form_roles")} *
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => toggleRole("creator")}
              className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-medium text-center transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                roles.includes("creator")
                  ? "bg-[var(--action-primary)] border-[var(--action-primary)] text-[var(--action-on-primary)] shadow-xs"
                  : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] text-[var(--text-secondary)] hover:border-[var(--text-muted)]"
              }`}
            >
              <Check className={`w-3.5 h-3.5 ${roles.includes("creator") ? "opacity-100" : "opacity-0"}`} />
              <Layers className="w-3.5 h-3.5" />
              <span>{t("admin.users.role_creator")}</span>
            </button>
            <button
              type="button"
              onClick={() => toggleRole("operator")}
              className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-medium text-center transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                roles.includes("operator")
                  ? "bg-[var(--action-primary)] border-[var(--action-primary)] text-[var(--action-on-primary)] shadow-xs"
                  : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] text-[var(--text-secondary)] hover:border-[var(--text-muted)]"
              }`}
            >
              <Check className={`w-3.5 h-3.5 ${roles.includes("operator") ? "opacity-100" : "opacity-0"}`} />
              <Shield className="w-3.5 h-3.5" />
              <span>{t("admin.users.role_operator")}</span>
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

interface EditMemberModalProps {
  open: boolean;
  member: PlatformMember | null;
  isSelf?: boolean;
  isLastOperator?: boolean;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}

export function EditMemberModal({
  open,
  member,
  isSelf = false,
  isLastOperator = false,
  onClose,
  onSuccess,
}: EditMemberModalProps) {
  const { t } = useTranslation();
  const formId = useId();
  const [roles, setRoles] = useState<string[]>(() => (member ? [...member.roles] : []));
  const [status, setStatus] = useState<"active" | "disabled">(() => (member ? member.status : "active"));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (member) {
      setRoles([...member.roles]);
      setStatus(member.status);
      setError(null);
    }
  }, [member, open]);

  const isDirty = useMemo(() => {
    if (!member) return false;
    const orig = member.roles.toSorted().join(",");
    const curr = roles.toSorted().join(",");
    return orig !== curr || status !== member.status;
  }, [member, roles, status]);

  if (!member) return null;

  const cannotDisable = isSelf || isLastOperator;
  const disableTooltip = isSelf
    ? t("admin.users.cannot_disable_self")
    : isLastOperator
    ? t("admin.users.last_operator_disable_forbidden")
    : undefined;

  const toggleRole = (roleKey: string) => {
    if (roleKey === "operator" && roles.includes("operator")) {
      if (isLastOperator) {
        setError(t("admin.users.last_operator_role_forbidden"));
        return;
      }
      if (isSelf) {
        setError(t("admin.users.cannot_remove_self_operator"));
        return;
      }
    }
    setRoles((prev) => {
      if (prev.includes(roleKey)) {
        if (prev.length <= 1) {
          setError(t("admin.users.err_last_role_required"));
          return prev;
        }
        setError(null);
        return prev.filter((r) => r !== roleKey);
      } else {
        setError(null);
        return [...prev, roleKey];
      }
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (roles.length === 0) {
      setError(t("admin.users.err_last_role_required"));
      return;
    }
    if (cannotDisable && status === "disabled") {
      setError(disableTooltip || t("admin.users.err_cannot_disable"));
      return;
    }
    if (isLastOperator && !roles.includes("operator")) {
      setError(t("admin.users.last_operator_role_forbidden"));
      return;
    }
    if (isSelf && !roles.includes("operator")) {
      setError(t("admin.users.cannot_remove_self_operator"));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await updatePlatformMember(member.id, {
        expected_revision: member.revision,
        roles,
        status,
      });
      onSuccess(t("admin.users.success_updated"));
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title={t("admin.users.modal_edit_title")}
      subtitle={`${member.display_name} · ${member.email}`}
      maxWidth="lg"
      dirty={!submitting && isDirty}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={submitting} className="min-h-[44px] sm:min-h-0">
            {t("common.cancel")}
          </Button>
          <Button type="submit" form={formId} variant="primary" size="sm" loading={submitting} className="min-h-[44px] sm:min-h-0">
            {t("common.save")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="space-y-4 text-xs">
        {error && (
          <div role="alert" className="p-3 rounded-xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 text-[var(--status-danger)] text-xs font-medium">
            {error}
          </div>
        )}

        <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-decorative)] space-y-1.5">
          <div className="font-semibold text-sm text-[var(--text-primary)]">{member.display_name}</div>
          <div className="text-xs font-mono text-[var(--text-secondary)] break-all">{member.email}</div>
          <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]">
            <span className="text-[11px] font-mono text-[var(--text-muted)] break-all tabular-nums">
              ID: {member.id}
            </span>
            <CopyButton text={member.id} size="icon" variant="ghost" className="h-7 w-7 shrink-0" />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block font-semibold text-[var(--text-primary)]">
            {t("admin.users.form_roles")}
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => toggleRole("creator")}
              className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-medium text-center transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                roles.includes("creator")
                  ? "bg-[var(--action-primary)] border-[var(--action-primary)] text-[var(--action-on-primary)] shadow-xs"
                  : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] text-[var(--text-secondary)] hover:border-[var(--text-muted)]"
              }`}
            >
              <Check className={`w-3.5 h-3.5 ${roles.includes("creator") ? "opacity-100" : "opacity-0"}`} />
              <Layers className="w-3.5 h-3.5" />
              <span>{t("admin.users.role_creator")}</span>
            </button>
            <button
              type="button"
              onClick={() => toggleRole("operator")}
              className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-medium text-center transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                roles.includes("operator")
                  ? "bg-[var(--action-primary)] border-[var(--action-primary)] text-[var(--action-on-primary)] shadow-xs"
                  : "bg-[var(--bg-canvas)] border-[var(--border-decorative)] text-[var(--text-secondary)] hover:border-[var(--text-muted)]"
              }`}
              title={
                isLastOperator
                  ? t("admin.users.last_operator_role_forbidden")
                  : isSelf
                  ? t("admin.users.cannot_remove_self_operator")
                  : undefined
              }
            >
              <Check className={`w-3.5 h-3.5 ${roles.includes("operator") ? "opacity-100" : "opacity-0"}`} />
              <Shield className="w-3.5 h-3.5" />
              <span>{t("admin.users.role_operator")}</span>
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block font-semibold text-[var(--text-primary)]">
            {t("admin.users.form_status")}
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <label className="min-h-[44px] px-3 py-2 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="status"
                value="active"
                checked={status === "active"}
                onChange={() => setStatus("active")}
                className="accent-[var(--action-primary)]"
              />
              <span className="font-medium text-[var(--text-primary)]">{t("admin.users.status_active")}</span>
            </label>
            <label
              className={`min-h-[44px] px-3 py-2 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-paper)] flex items-center gap-2 ${cannotDisable ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
              title={disableTooltip}
            >
              <input
                type="radio"
                name="status"
                value="disabled"
                checked={status === "disabled"}
                disabled={cannotDisable}
                onChange={() => !cannotDisable && setStatus("disabled")}
                className="accent-[var(--action-primary)]"
              />
              <span className="font-medium text-[var(--text-primary)]">{t("admin.users.status_disabled")}</span>
            </label>
          </div>
          {cannotDisable && disableTooltip && (
            <p className="text-[11px] text-[var(--status-warning)] font-medium pt-0.5">
              {disableTooltip}
            </p>
          )}
        </div>
      </form>
    </Modal>
  );
}

interface ResetPasswordModalProps {
  open: boolean;
  member: PlatformMember | null;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}

export function ResetPasswordModal({ open, member, onClose, onSuccess }: ResetPasswordModalProps) {
  const { t } = useTranslation();
  const formId = useId();
  const [newPassword, setNewPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setNewPassword("");
      setError(null);
    }
  }, [open, member?.id]);

  if (!member) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      setError(t("admin.users.err_pwd_min_length"));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await resetMemberPassword(member.id, {
        expected_revision: member.revision,
        new_password: newPassword,
      });
      onSuccess(t("admin.users.success_pwd_reset"));
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title={t("admin.users.modal_reset_pwd_title")}
      subtitle={`${member.display_name} · ${member.email}`}
      maxWidth="lg"
      dirty={!submitting && newPassword.length > 0}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={submitting} className="min-h-[44px] sm:min-h-0">
            {t("common.cancel")}
          </Button>
          <Button type="submit" form={formId} variant="primary" size="sm" loading={submitting} className="min-h-[44px] sm:min-h-0">
            {t("common.confirm")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="space-y-4 text-xs">
        {error && (
          <div role="alert" className="p-3 rounded-xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 text-[var(--status-danger)] text-xs font-medium">
            {error}
          </div>
        )}

        <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-decorative)] space-y-1">
          <p className="text-[var(--text-secondary)] leading-relaxed">
            {t("admin.users.modal_reset_pwd_desc")}
          </p>
          <p className="text-[11px] font-mono text-[var(--text-muted)] break-all">
            {member.display_name} · {member.email}
          </p>
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`${formId}-new-password`} className="block font-semibold text-[var(--text-primary)]">
            {t("admin.users.form_new_password")}
          </label>
          <Input
            id={`${formId}-new-password`}
            name="new-password"
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder={t("admin.users.form_password_hint")}
            autoComplete="new-password"
            required
            className="w-full text-xs"
          />
        </div>
      </form>
    </Modal>
  );
}
