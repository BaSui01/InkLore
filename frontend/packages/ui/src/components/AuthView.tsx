/**
 * @inklore/ui - 统一认证页面与组件 (AuthView)
 * 纯净排版与零 Emoji 铁律，全面国际化
 * 遵循设计系统语义 Token，彻底杜绝颜色与表单硬编码
 * 现代开源鉴权表单体系（参考 Supabase / Clerk / Shadcn UI）：
 * - 登录模式：支持「密码登录」与「验证码登录」双模平滑切换
 * - 注册模式：邮箱、笔名/昵称、验证码、密码、确认密码与条款
 * - 找回密码模式：邮箱、安全验证码（60s 倒计时）、新密码重置
 * - 全流程图形防刷验证码（前后端双验支持与交互式 Canvas 动态生成）
 * - 完整流转：登录、注册、找回密码、第三方登录（GitHub、Google、微信）无缝切换
 */

import React, { useState, useEffect, useCallback, useId } from "react";
import { useTranslation } from "@inklore/i18n";
import { Input } from "./Input";
import { Button } from "./Button";
import { useApiErrorNotifier } from "./authError";
import { useToast } from "./Toast";
import { AuthPageLayout } from "./AuthPageLayout";
import { GithubIcon, GoogleIcon, WeChatIcon } from "./AuthSocialIcons";
import { GraphicCaptcha } from "./GraphicCaptcha";
import { LegalModal, LegalTab, LegalReadState } from "./LegalModal";
import {
  Mail,
  Lock,
  User,
  Eye,
  EyeOff,
  Check,
  CheckCircle2,
  ArrowLeft,
  Info,
  Terminal,
  Feather,
  KeyRound,
  ShieldCheck,
} from "lucide-react";

type AuthErrorField =
  | "email"
  | "penName"
  | "verifyCode"
  | "password"
  | "confirmPassword"
  | "newPassword"
  | "confirmNewPassword"
  | "captcha"
  | "terms";

export type AuthMode = "login" | "register" | "forgot-password";
export type LoginMethod = "password" | "code";
export type OAuthProvider = "github" | "google" | "wechat";

export interface AuthViewProps {
  variant?: "page" | "card";
  audience?: "creator" | "admin";
  mode?: AuthMode;
  initialMode?: AuthMode;
  defaultEmail?: string;
  allowRegister?: boolean;
  allowForgotPassword?: boolean;
  allowOAuth?: boolean;
  allowUsername?: boolean;
  onNavigateMode?: (mode: AuthMode) => void;
  onLoginSubmit?: (credentials: {
    email: string;
    password?: string;
    code?: string;
    captcha?: string;
    captcha_id?: string;
    captcha_code?: string;
    rememberMe: boolean;
    tenant_id?: string;
  }) => Promise<any>;
  onRegisterSubmit?: (data: {
    email: string;
    password: string;
    penName: string;
    code?: string;
    captcha?: string;
    captcha_id?: string;
    captcha_code?: string;
  }) => Promise<any>;
  onForgotPasswordSubmit?: (data: {
    email: string;
    code: string;
    newPassword: string;
    captcha?: string;
    captcha_id?: string;
    captcha_code?: string;
  }) => Promise<any>;
  getEmailCapabilities?: () => Promise<{ enabled: boolean }>;
  getEmailCooldown?: (email: string) => number;
  onSendVerificationCode?: (email: string, purpose: "login" | "register" | "reset") => Promise<any>;
  onOAuthClick?: (provider: OAuthProvider) => void;
  onSuccess?: (mode: AuthMode) => void;
  title?: React.ReactNode;
  subtitle?: string;
  className?: string;
}

export function AuthView({
  variant = "card",
  audience = "creator",
  mode: controlledMode,
  initialMode = "login",
  defaultEmail = "",
  allowRegister = true,
  allowForgotPassword = true,
  allowOAuth = true,
  allowUsername = false,
  onNavigateMode,
  onLoginSubmit,
  onRegisterSubmit,
  onForgotPasswordSubmit,
  getEmailCapabilities,
  getEmailCooldown,
  onSendVerificationCode,
  onOAuthClick,
  onSuccess,
  title,
  subtitle,
  className,
}: AuthViewProps) {
  const { t } = useTranslation();
  const fieldIdPrefix = useId();
  const toast = useToast();
  const notifyApiError = useApiErrorNotifier();

  // 模式与登录子方式控制
  const [internalMode, setInternalMode] = useState<AuthMode>(controlledMode || initialMode);
  const activeMode = controlledMode || internalMode;
  const [loginMethod, setLoginMethod] = useState<LoginMethod>("password");
  const [errorField, setErrorField] = useState<AuthErrorField | null>(null);

  const changeMode = useCallback(
    (newMode: AuthMode) => {
      setInternalMode(newMode);
      setErrorField(null);
      onNavigateMode?.(newMode);
    },
    [onNavigateMode]
  );

  useEffect(() => {
    if (controlledMode) {
      setInternalMode(controlledMode);
      setErrorField(null);
    }
  }, [controlledMode]);

  // 表单状态
  const [email, setEmail] = useState(defaultEmail);
  const [penName, setPenName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [verifyCode, setVerifyCode] = useState("");
  const [captchaInput, setCaptchaInput] = useState("");
  const [rememberMe, setRememberMe] = useState(true);
  const [agreeTerms, setAgreeTerms] = useState(false);
  const [captchaId, setCaptchaId] = useState("");
  const [captchaRefreshKey, setCaptchaRefreshKey] = useState(0);

  const handleCaptchaChange = useCallback((c: { id: string }) => {
    setCaptchaId(c.id);
    setCaptchaInput("");
  }, []);
  const refreshCaptcha = useCallback(() => {
    setCaptchaInput("");
    setCaptchaId("");
    setCaptchaRefreshKey((key) => key + 1);
  }, []);
  const [isLegalModalOpen, setIsLegalModalOpen] = useState(false);
  const [legalTab, setLegalTab] = useState<LegalTab>("terms");
  const [legalReadState, setLegalReadState] = useState<LegalReadState>({
    terms: false,
    privacy: false,
  });
  const hasCompletedLegalRead = legalReadState.terms && legalReadState.privacy;

  const openLegalReader = useCallback(
    (preferredTab?: LegalTab) => {
      const nextTab =
        preferredTab || (!legalReadState.terms ? "terms" : "privacy");
      setLegalTab(nextTab);
      setIsLegalModalOpen(true);
    },
    [legalReadState.terms]
  );

  // 监听 URL Hash 自动唤起服务条款与隐私政策
  useEffect(() => {
    const checkHash = () => {
      const hash = window.location.hash.toLowerCase();
      if (hash === "#terms" || hash === "#/terms") {
        setLegalTab("terms");
        setIsLegalModalOpen(true);
      } else if (hash === "#privacy" || hash === "#/privacy") {
        setLegalTab("privacy");
        setIsLegalModalOpen(true);
      }
    };
    checkHash();
    window.addEventListener("hashchange", checkHash);
    return () => window.removeEventListener("hashchange", checkHash);
  }, []);

  // 密码可见性
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);

  // 加载与错误字段高亮状态（通知统一由右上角可关闭 Toast 弹出）
  const [loading, setLoading] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [codeCooldown, setCodeCooldown] = useState(0);
  const [emailCodeEnabled, setEmailCodeEnabled] = useState(false);
  const canUseEmailCodes = Boolean(emailCodeEnabled && onSendVerificationCode);

  const pushValidationError = useCallback(
    (field: AuthErrorField, message: string) => {
      setErrorField(field);
      toast.error({ title: message, durationMs: 4800 });
    },
    [toast]
  );

  const handleRemoteError = useCallback(
    (err: any) => {
      const resolved = notifyApiError(err);
      switch (resolved.field) {
        case "captcha_code":
        case "captcha_id":
          setErrorField("captcha");
          break;
        case "password":
        case "new_password":
          setErrorField(activeMode === "forgot-password" ? "newPassword" : "password");
          break;
        case "email":
        case "username":
          setErrorField("email");
          break;
        case "pen_name":
          setErrorField("penName");
          break;
        case "code":
        case "challenge_id":
          setErrorField("verifyCode");
          break;
        default:
          if (resolved.code === "auth.invalid_credentials") {
            if (activeMode === "forgot-password" || activeMode === "register" || loginMethod === "code") {
              setErrorField("verifyCode");
            } else {
              setErrorField("password");
            }
          } else {
            setErrorField(null);
          }
      }
    },
    [notifyApiError, activeMode, loginMethod]
  );

  const fieldErrorStyle = (field: AuthErrorField) =>
    errorField === field
      ? "!border-[var(--status-danger)] focus:!border-[var(--status-danger)] ring-2 ring-[var(--status-danger)]/20"
      : "";

  useEffect(() => {
    let alive = true;
    setEmailCodeEnabled(false);
    getEmailCapabilities?.().then((result) => { if (alive) setEmailCodeEnabled(result.enabled); })
      .catch((error) => { if (alive) notifyApiError(error); });
    return () => { alive = false; };
  }, [getEmailCapabilities, notifyApiError]);

  useEffect(() => {
    setVerifyCode("");
    setCodeCooldown(getEmailCooldown?.(email) || 0);
  }, [email, activeMode, getEmailCooldown]);

  const canSendCodeTrigger = Boolean(onSendVerificationCode);

  useEffect(() => {
    if (codeCooldown <= 0) return;
    const timer = setTimeout(() => {
      setCodeCooldown((prev) => prev - 1);
    }, 1000);
    return () => clearTimeout(timer);
  }, [codeCooldown]);

  const validateEmail = (val: string): boolean => {
    const email = val.trim();
    const at = email.indexOf("@");
    if (at <= 0 || at === email.length - 1 || email.indexOf("@", at + 1) !== -1) {
      return false;
    }
    const dot = email.indexOf(".", at + 2);
    return dot !== -1 && dot < email.length - 1 && !/\s/.test(email);
  };

  const validateLoginIdentifier = (val: string): boolean =>
    (allowUsername && val.trim() === "root") || validateEmail(val);

  const validateCaptcha = (): boolean => {
    if (!captchaId) {
      pushValidationError("captcha", t("auth.captcha_unavailable"));
      return false;
    }
    const trimmed = captchaInput.trim();
    if (!trimmed) {
      pushValidationError("captcha", t("auth.captcha_required"));
      return false;
    }
    if (trimmed.length !== 4) {
      pushValidationError("captcha", t("auth.captcha_mismatch"));
      return false;
    }
    return true;
  };

  // 发送邮箱验证码
  const handleSendCode = async (purpose: "login" | "register" | "reset") => {
    setErrorField(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !validateEmail(trimmedEmail)) {
      pushValidationError("email", t("auth.email_required"));
      return;
    }

    if (!canUseEmailCodes) {
      toast.warning({ title: t("auth.email_code_unavailable"), durationMs: 4800 });
      return;
    }
    setSendingCode(true);
    try {
      const result = await onSendVerificationCode!(trimmedEmail, purpose);
      toast.success({ title: t("auth.send_code_success"), durationMs: 5000 });
      setCodeCooldown(result?.retry_after_seconds || 60);
    } catch (err: any) {
      handleRemoteError(err);
      setCodeCooldown(getEmailCooldown?.(trimmedEmail) || 0);
    } finally {
      setSendingCode(false);
    }
  };

  // 登录提交
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorField(null);

    const trimmedEmail = email.trim();
    if (loginMethod === "code") {
      if (!trimmedEmail || !validateEmail(trimmedEmail)) {
        pushValidationError("email", t("auth.email_required"));
        return;
      }
    } else if (!trimmedEmail || !validateLoginIdentifier(trimmedEmail)) {
      pushValidationError(
        "email",
        t(allowUsername ? "auth.login_identifier_required" : "auth.email_required")
      );
      return;
    }

    if (loginMethod === "password") {
      if (!password || Array.from(password).length < 6) {
        pushValidationError("password", t("auth.password_required"));
        return;
      }
      if (new TextEncoder().encode(password).length > 72) {
        pushValidationError("password", t("auth.password_too_long"));
        return;
      }
    } else {
      if (!/^[0-9]{6}$/.test(verifyCode.trim())) {
        pushValidationError("verifyCode", t("auth.verify_code_required"));
        return;
      }
    }

    if (!validateCaptcha()) {
      return;
    }

    setLoading(true);
    try {
      if (!onLoginSubmit) throw new Error(t("auth.operation_unavailable"));
      {
        await onLoginSubmit({
          email: trimmedEmail,
          password: loginMethod === "password" ? password : undefined,
          code: loginMethod === "code" ? verifyCode.trim() : undefined,
          captcha: captchaInput.trim(),
          captcha_id: captchaId || undefined,
          captcha_code: captchaInput.trim(),
          rememberMe,
        });
      }
      onSuccess?.("login");
    } catch (err: any) {
      handleRemoteError(err);
      refreshCaptcha();
    } finally {
      setLoading(false);
    }
  };

  // 注册提交
  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorField(null);

    const trimmedEmail = email.trim();
    const trimmedPenName = penName.trim();

    if (!trimmedEmail || !validateEmail(trimmedEmail)) {
      pushValidationError("email", t("auth.email_required"));
      return;
    }
    if (!trimmedPenName) {
      pushValidationError("penName", t("auth.pen_name_required"));
      return;
    }
    if (verifyCode.trim() && !/^[0-9]{6}$/.test(verifyCode.trim())) {
      pushValidationError("verifyCode", t("auth.verify_code_required"));
      return;
    }
    if (!password || Array.from(password).length < 6) {
      pushValidationError("password", t("auth.password_required"));
      return;
    }
    if (new TextEncoder().encode(password).length > 72) {
      pushValidationError("password", t("auth.password_too_long"));
      return;
    }
    if (password !== confirmPassword) {
      pushValidationError("confirmPassword", t("auth.password_mismatch"));
      return;
    }
    if (!validateCaptcha()) {
      return;
    }
    if (!hasCompletedLegalRead) {
      pushValidationError("terms", t("auth.legal_read_required"));
      openLegalReader();
      return;
    }
    if (!agreeTerms) {
      pushValidationError("terms", t("auth.terms_required"));
      return;
    }

    setLoading(true);
    try {
      if (!onRegisterSubmit) throw new Error(t("auth.operation_unavailable"));
      {
        await onRegisterSubmit({
          email: trimmedEmail,
          password,
          penName: trimmedPenName,
          code: verifyCode.trim(),
          captcha: captchaInput.trim(),
          captcha_id: captchaId || undefined,
          captcha_code: captchaInput.trim(),
        });
      }
      onSuccess?.("register");
    } catch (err: any) {
      handleRemoteError(err);
      refreshCaptcha();
    } finally {
      setLoading(false);
    }
  };

  // 找回密码提交
  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorField(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !validateEmail(trimmedEmail)) {
      pushValidationError("email", t("auth.email_required"));
      return;
    }
    if (!/^[0-9]{6}$/.test(verifyCode.trim())) {
      pushValidationError("verifyCode", t("auth.verify_code_required"));
      return;
    }
    if (!newPassword || Array.from(newPassword).length < 6) {
      pushValidationError("newPassword", t("auth.password_required"));
      return;
    }
    if (new TextEncoder().encode(newPassword).length > 72) {
      pushValidationError("newPassword", t("auth.password_too_long"));
      return;
    }
    if (newPassword !== confirmNewPassword) {
      pushValidationError("confirmNewPassword", t("auth.password_mismatch"));
      return;
    }
    if (!validateCaptcha()) {
      return;
    }

    setLoading(true);
    try {
      if (!onForgotPasswordSubmit || !canUseEmailCodes) throw new Error(t("auth.email_code_unavailable"));
      {
        await onForgotPasswordSubmit({
          email: trimmedEmail,
          code: verifyCode.trim(),
          newPassword,
          captcha: captchaInput.trim(),
          captcha_id: captchaId || undefined,
          captcha_code: captchaInput.trim(),
        });
      }
      setNewPassword("");
      setConfirmNewPassword("");
      setVerifyCode("");
      refreshCaptcha();
      toast.success({ title: t("auth.reset_success"), durationMs: 5000 });
      onSuccess?.("forgot-password");
    } catch (err: any) {
      handleRemoteError(err);
      refreshCaptcha();
    } finally {
      setLoading(false);
    }
  };

  const handleOAuth = (provider: OAuthProvider) => {
    setErrorField(null);
    if (onOAuthClick) {
      onOAuthClick(provider);
      return;
    }
    const providerNames: Record<OAuthProvider, string> = {
      github: "GitHub",
      google: "Google",
      wechat: t("auth.oauth_wechat"),
    };
    toast.info({ title: t("auth.oauth_coming_soon", providerNames[provider]), durationMs: 4200 });
  };

  const isCreator = audience === "creator";

  // Shared heading for full-page and modal authentication views.
  const cardHeaderNode = title || (
    <div className="auth-card-header">
      <div className="auth-heading-mark">
        {!isCreator ? <Terminal className="w-5 h-5" /> : <Feather className="w-5 h-5" />}
      </div>
      <h3 className="text-[25px] font-semibold tracking-tight text-[var(--text-primary)] leading-tight">
        {activeMode === "forgot-password"
          ? t("auth.forgot_title")
          : !isCreator
          ? t("auth.admin_login_title")
          : activeMode === "login"
          ? t("auth.login_title")
          : t("auth.register_title")}
      </h3>
      <p className="text-[13.5px] text-[var(--text-secondary)] mt-1.5 font-normal leading-relaxed">
        {subtitle ||
          (activeMode === "forgot-password"
            ? t("auth.forgot_subtitle")
            : !isCreator
            ? t("auth.admin_login_subtitle")
            : activeMode === "login"
            ? t("auth.login_subtitle")
            : t("auth.register_subtitle"))}
      </p>
    </div>
  );

  // 表单主体内容
  const formContent = (
    <div className="space-y-4">
      {(activeMode === "forgot-password" || (activeMode === "login" && loginMethod === "code")) && !canUseEmailCodes && (
        <div role="status" className="flex items-start gap-2.5 p-3 rounded-[15px] bg-[var(--auth-glass-input,var(--bg-subtle))] border border-[var(--auth-glass-border,var(--border-decorative))] text-[var(--text-secondary)] text-xs backdrop-blur-md">
          <Info className="w-4 h-4 shrink-0 mt-0.5 text-[var(--action-primary)]" />
          <span className="flex-1 leading-relaxed">{t("auth.email_code_unavailable")}</span>
        </div>
      )}

      {/* 2. 登录模式 (Login Mode - 无 Tab 单流表单) */}
      {activeMode === "login" && (
        <form onSubmit={handleLogin} noValidate className="space-y-4">

          {/* 邮箱输入 */}
          <div>
            <label
              htmlFor={`${fieldIdPrefix}-login-email`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {allowUsername && loginMethod === "password" ? t("auth.login_identifier") : t("auth.email")}
            </label>
            <div className="relative">
              <Input
                id={`${fieldIdPrefix}-login-email`}
                name={allowUsername && loginMethod === "password" ? "username" : "email"}
                type={allowUsername && loginMethod === "password" ? "text" : "email"}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorField === "email") setErrorField(null);
                }}
                placeholder={allowUsername && loginMethod === "password" ? t("auth.login_identifier_ph") : t("auth.email_ph")}
                className={`pl-10 text-sm h-[46px] rounded-[15px] ${fieldErrorStyle("email")}`}
                aria-invalid={errorField === "email" || undefined}
                autoComplete={allowUsername && loginMethod === "password" ? "username" : "email"}
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="next"
                autoFocus
                required
              />
              <Mail className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>

          {/* 密码登录方式：密码输入 */}
          {loginMethod === "password" && (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor={`${fieldIdPrefix}-login-password`}
                  className="text-[12px] font-medium tracking-wide text-[var(--text-secondary)]"
                >
                  {t("auth.password")}
                </label>
                {allowForgotPassword && canUseEmailCodes && (
                  <button
                    type="button"
                    onClick={() => changeMode("forgot-password")}
                    className="text-xs text-[var(--text-muted)] hover:text-[var(--action-primary)] transition-colors cursor-pointer"
                  >
                    {t("auth.forgot_password_link")}
                  </button>
                )}
              </div>
              <div className="relative">
                <Input
                  id={`${fieldIdPrefix}-login-password`}
                  name="password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errorField === "password") setErrorField(null);
                  }}
                  placeholder={t("auth.password_ph")}
                  className={`pl-10 pr-10 text-sm h-[46px] rounded-[15px] ${fieldErrorStyle("password")}`}
                  aria-invalid={errorField === "password" || undefined}
                  autoComplete="current-password"
                  enterKeyHint="next"
                  required
                />
                <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors p-1.5 rounded-lg cursor-pointer"
                  aria-label={showPassword ? t("auth.hide_password") : t("auth.show_password")}
                  aria-pressed={showPassword}
                  title={showPassword ? t("auth.hide_password") : t("auth.show_password")}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          {/* 验证码登录方式：邮箱验证码输入 */}
          {loginMethod === "code" && (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor={`${fieldIdPrefix}-login-code`}
                  className="text-[12px] font-medium tracking-wide text-[var(--text-secondary)]"
                >
                  {t("auth.verify_code")}
                </label>
                {allowForgotPassword && canUseEmailCodes && (
                  <button
                    type="button"
                    onClick={() => changeMode("forgot-password")}
                    className="text-xs text-[var(--text-muted)] hover:text-[var(--action-primary)] transition-colors cursor-pointer"
                  >
                    {t("auth.forgot_password_link")}
                  </button>
                )}
              </div>
              <div className="flex gap-2.5">
                <div className="relative flex-1">
                  <Input
                    id={`${fieldIdPrefix}-login-code`}
                    name="otp"
                    type="text"
                    value={verifyCode}
                    onChange={(e) => {
                      setVerifyCode(e.target.value);
                      if (errorField === "verifyCode") setErrorField(null);
                    }}
                    placeholder={t("auth.verify_code_ph")}
                    className={`pl-10 text-sm h-[46px] rounded-[15px] font-mono tracking-widest ${fieldErrorStyle("verifyCode")}`}
                    aria-invalid={errorField === "verifyCode" || undefined}
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    enterKeyHint="next"
                    maxLength={6}
                    required
                  />
                  <KeyRound className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="auth-glass-outline-btn h-[46px] px-3.5 text-xs font-semibold rounded-[15px] shrink-0 cursor-pointer tabular-nums"
                  disabled={!canUseEmailCodes || codeCooldown > 0 || sendingCode}
                  title={!canUseEmailCodes ? t("auth.email_code_unavailable") : undefined}
                  onClick={() => handleSendCode("login")}
                >
                  {codeCooldown > 0
                    ? `${t("auth.resend_code_cooldown").replace("{0}", String(codeCooldown))}`
                    : sendingCode
                    ? t("auth.submitting")
                    : t("auth.send_code")}
                </Button>
              </div>
            </div>
          )}

          {/* 图形防刷验证码 */}
          <div>
            <label
              htmlFor={`${fieldIdPrefix}-login-captcha`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {t("auth.captcha")}
            </label>
            <div className="flex items-center gap-2.5">
              <div className="relative flex-1">
                <Input
                  id={`${fieldIdPrefix}-login-captcha`}
                  name="captcha"
                  type="text"
                  value={captchaInput}
                  onChange={(e) => {
                    setCaptchaInput(e.target.value);
                    if (errorField === "captcha") setErrorField(null);
                  }}
                  placeholder={t("auth.captcha_ph")}
                  className={`pl-10 text-sm h-[46px] rounded-[15px] font-mono tracking-[0.22em] ${fieldErrorStyle("captcha")}`}
                  aria-invalid={errorField === "captcha" || undefined}
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  enterKeyHint="done"
                  maxLength={4}
                  required
                />
                <ShieldCheck className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <GraphicCaptcha
                key={captchaRefreshKey}
                onCaptchaChange={handleCaptchaChange}
                refreshTitle={t("auth.refresh_captcha")}
                unavailableTitle={t("auth.captcha_unavailable")}
              />
            </div>
          </div>

          {/* 记住登录状态 & 可选邮箱验证码切换 */}
          <div className="flex items-center justify-between text-xs pt-1">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors group">
              <div className="relative flex items-center justify-center">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="sr-only peer"
                />
                <div className={`w-4 h-4 rounded-md border transition-all flex items-center justify-center ${
                  rememberMe
                    ? "bg-[var(--action-primary)] border-[var(--action-primary)] text-[var(--action-on-primary)] shadow-xs"
                    : "border-[var(--border-control)] bg-[var(--bg-paper)] group-hover:border-[var(--action-primary)]/70"
                } peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--focus-ring)]/30`}>
                  {rememberMe && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
              </div>
              <span className="font-medium">{t("auth.remember_me")}</span>
            </label>
            {canSendCodeTrigger && (
              <button
                type="button"
                onClick={() => {
                  setLoginMethod(loginMethod === "password" ? "code" : "password");
                  setErrorField(null);
                }}
                className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--action-primary)] transition-colors cursor-pointer"
              >
                {loginMethod === "password" ? t("auth.tab_code_login") : t("auth.tab_pwd_login")}
              </button>
            )}
          </div>

          <Button
            type="submit"
            variant="primary"
            className="w-full h-[46px] text-sm font-semibold rounded-[15px] cursor-pointer mt-1"
            loading={loading}
          >
            {loading ? t("auth.submitting") : t("auth.submit_login")}
          </Button>
        </form>
      )}

      {/* 3. 注册模式 (Register Mode) */}
      {activeMode === "register" && (
        <form onSubmit={handleRegister} noValidate className="space-y-3.5">
          {/* 邮箱 */}
          <div>
            <label
              htmlFor={`${fieldIdPrefix}-register-email`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {t("auth.email")}
            </label>
            <div className="relative">
              <Input
                id={`${fieldIdPrefix}-register-email`}
                name="email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorField === "email") setErrorField(null);
                }}
                placeholder={t("auth.email_ph")}
                className={`pl-10 text-sm h-[46px] rounded-[15px] ${fieldErrorStyle("email")}`}
                aria-invalid={errorField === "email" || undefined}
                autoComplete="email"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="next"
                autoFocus
                required
              />
              <Mail className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>

          {/* 昵称/笔名 */}
          <div>
            <label
              htmlFor={`${fieldIdPrefix}-register-pen-name`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {t("auth.pen_name")}
            </label>
            <div className="relative">
              <Input
                id={`${fieldIdPrefix}-register-pen-name`}
                name="nickname"
                type="text"
                value={penName}
                onChange={(e) => {
                  setPenName(e.target.value);
                  if (errorField === "penName") setErrorField(null);
                }}
                placeholder={t("auth.pen_name_ph")}
                className={`pl-10 text-sm h-[46px] rounded-[15px] ${fieldErrorStyle("penName")}`}
                aria-invalid={errorField === "penName" || undefined}
                autoComplete="nickname"
                enterKeyHint="next"
                required
              />
              <User className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>

          {/* 仅在真实邮件验证码后端接通时展示 */}
          {canUseEmailCodes && (
            <div>
            <label
              htmlFor={`${fieldIdPrefix}-register-code`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {t("auth.verify_code_optional")}
            </label>
            <div className="flex gap-2.5">
              <div className="relative flex-1">
                <Input
                  id={`${fieldIdPrefix}-register-code`}
                  name="otp"
                  type="text"
                  value={verifyCode}
                  onChange={(e) => {
                    setVerifyCode(e.target.value);
                    if (errorField === "verifyCode") setErrorField(null);
                  }}
                  placeholder={t("auth.verify_code_ph")}
                  className={`pl-10 text-sm h-[46px] rounded-[15px] font-mono tracking-widest ${fieldErrorStyle("verifyCode")}`}
                  aria-invalid={errorField === "verifyCode" || undefined}
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  enterKeyHint="next"
                  maxLength={6}
                />
                <KeyRound className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <Button
                type="button"
                variant="outline"
                className="auth-glass-outline-btn h-[46px] px-3.5 text-xs font-semibold rounded-[15px] shrink-0 cursor-pointer tabular-nums"
                disabled={!canUseEmailCodes || codeCooldown > 0 || sendingCode}
                onClick={() => handleSendCode("register")}
              >
                {codeCooldown > 0
                  ? `${t("auth.resend_code_cooldown").replace("{0}", String(codeCooldown))}`
                  : sendingCode
                  ? t("auth.submitting")
                  : t("auth.send_code")}
              </Button>
            </div>
          </div>
          )}

          {/* 密码 */}
          <div>
            <label
              htmlFor={`${fieldIdPrefix}-register-password`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {t("auth.password")}
            </label>
            <div className="relative">
              <Input
                id={`${fieldIdPrefix}-register-password`}
                name="new-password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errorField === "password") setErrorField(null);
                }}
                placeholder={t("auth.password_ph")}
                className={`pl-10 pr-10 text-sm h-[46px] rounded-[15px] ${fieldErrorStyle("password")}`}
                aria-invalid={errorField === "password" || undefined}
                autoComplete="new-password"
                enterKeyHint="next"
                required
              />
              <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors p-1.5 rounded-lg cursor-pointer"
                aria-label={showPassword ? t("auth.hide_password") : t("auth.show_password")}
                aria-pressed={showPassword}
                title={showPassword ? t("auth.hide_password") : t("auth.show_password")}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* 确认密码 */}
          <div>
            <label
              htmlFor={`${fieldIdPrefix}-register-confirm-password`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {t("auth.password_confirm")}
            </label>
            <div className="relative">
              <Input
                id={`${fieldIdPrefix}-register-confirm-password`}
                name="confirm-password"
                type={showConfirmPassword ? "text" : "password"}
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (errorField === "confirmPassword") setErrorField(null);
                }}
                placeholder={t("auth.password_confirm_ph")}
                className={`pl-10 pr-10 text-sm h-[46px] rounded-[15px] ${fieldErrorStyle("confirmPassword")}`}
                aria-invalid={errorField === "confirmPassword" || undefined}
                autoComplete="new-password"
                enterKeyHint="next"
                required
              />
              <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <button
                type="button"
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors p-1.5 rounded-lg cursor-pointer"
                aria-label={showConfirmPassword ? t("auth.hide_password") : t("auth.show_password")}
                aria-pressed={showConfirmPassword}
                title={showConfirmPassword ? t("auth.hide_password") : t("auth.show_password")}
              >
                {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* 图形防刷验证码 */}
          <div>
            <label
              htmlFor={`${fieldIdPrefix}-register-captcha`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {t("auth.captcha")}
            </label>
            <div className="flex items-center gap-2.5">
              <div className="relative flex-1">
                <Input
                  id={`${fieldIdPrefix}-register-captcha`}
                  name="captcha"
                  type="text"
                  value={captchaInput}
                  onChange={(e) => {
                    setCaptchaInput(e.target.value);
                    if (errorField === "captcha") setErrorField(null);
                  }}
                  placeholder={t("auth.captcha_ph")}
                  className={`pl-10 text-sm h-[46px] rounded-[15px] font-mono tracking-[0.22em] ${fieldErrorStyle("captcha")}`}
                  aria-invalid={errorField === "captcha" || undefined}
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  enterKeyHint="done"
                  maxLength={4}
                  required
                />
                <ShieldCheck className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <GraphicCaptcha
                key={captchaRefreshKey}
                onCaptchaChange={handleCaptchaChange}
                refreshTitle={t("auth.refresh_captcha")}
                unavailableTitle={t("auth.captcha_unavailable")}
              />
            </div>
          </div>

          {/* 服务条款与隐私政策（必须先阅读完整两份文档方可勾选） */}
          <div className="text-xs pt-0.5 space-y-1.5">
            <label className="inline-flex items-start gap-2.5 cursor-pointer select-none text-[var(--text-secondary)] leading-relaxed group">
              <div className="relative flex items-center justify-center mt-0.5 shrink-0">
                <input
                  type="checkbox"
                  checked={agreeTerms}
                  onChange={(e) => {
                    if (!hasCompletedLegalRead) {
                      setErrorField(null);
                      openLegalReader();
                      return;
                    }
                    setAgreeTerms(e.target.checked);
                    if (errorField === "terms") setErrorField(null);
                  }}
                  className="sr-only peer"
                />
                <div className={`w-4 h-4 rounded-md border transition-all flex items-center justify-center ${
                  agreeTerms
                    ? "bg-[var(--action-primary)] border-[var(--action-primary)] text-[var(--action-on-primary)] shadow-xs"
                    : "border-[var(--border-control)] bg-[var(--bg-paper)] group-hover:border-[var(--action-primary)]/70"
                } peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--focus-ring)]/30`}>
                  {agreeTerms && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
              </div>
              <span>
                {t("auth.agree_terms")}{" "}
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    openLegalReader("terms");
                  }}
                  className="text-[var(--action-primary)] hover:text-[var(--action-hover)] hover:underline font-semibold cursor-pointer"
                >
                  {t("auth.terms_service")}
                </button>{" "}
                {t("auth.and")}{" "}
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    openLegalReader("privacy");
                  }}
                  className="text-[var(--action-primary)] hover:text-[var(--action-hover)] hover:underline font-semibold cursor-pointer"
                >
                  {t("auth.privacy_policy")}
                </button>
              </span>
            </label>
            <div className="pl-6.5">
              {hasCompletedLegalRead ? (
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--status-success)] font-medium">
                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                  <span>{t("auth.legal_read_completed")}</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => openLegalReader()}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--action-primary)] transition-colors cursor-pointer underline-offset-2 hover:underline"
                >
                  {t("auth.legal_click_to_read")}
                </button>
              )}
            </div>
          </div>

          <Button
            type="submit"
            variant="primary"
            className="w-full h-[46px] text-sm font-semibold rounded-[15px] cursor-pointer mt-1"
            loading={loading}
          >
            {loading ? t("auth.submitting") : t("auth.submit_register")}
          </Button>
        </form>
      )}

      {/* 4. 找回密码模式 (Forgot Password Mode) */}
      {activeMode === "forgot-password" && (
        <form onSubmit={handleForgotPassword} noValidate className="space-y-4">
          {/* 邮箱 */}
          <div>
            <label
              htmlFor={`${fieldIdPrefix}-reset-email`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {t("auth.email")}
            </label>
            <div className="relative">
              <Input
                id={`${fieldIdPrefix}-reset-email`}
                name="email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorField === "email") setErrorField(null);
                }}
                placeholder={t("auth.email_ph")}
                className={`pl-10 text-sm h-[46px] rounded-[15px] ${fieldErrorStyle("email")}`}
                aria-invalid={errorField === "email" || undefined}
                autoComplete="email"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="next"
                autoFocus
                required
              />
              <Mail className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>

          {/* 邮箱安全验证码 */}
          <div>
            <label
              htmlFor={`${fieldIdPrefix}-reset-code`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {t("auth.verify_code")}
            </label>
            <div className="flex gap-2.5">
              <div className="relative flex-1">
                <Input
                  id={`${fieldIdPrefix}-reset-code`}
                  name="otp"
                  type="text"
                  value={verifyCode}
                  onChange={(e) => {
                    setVerifyCode(e.target.value);
                    if (errorField === "verifyCode") setErrorField(null);
                  }}
                  placeholder={t("auth.verify_code_ph")}
                  className={`pl-10 text-sm h-[46px] rounded-[15px] font-mono tracking-widest ${fieldErrorStyle("verifyCode")}`}
                  aria-invalid={errorField === "verifyCode" || undefined}
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  enterKeyHint="next"
                  maxLength={6}
                  required
                />
                <KeyRound className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <Button
                type="button"
                variant="outline"
                className="auth-glass-outline-btn h-[46px] px-3.5 text-xs font-semibold rounded-[15px] shrink-0 cursor-pointer tabular-nums"
                disabled={!canUseEmailCodes || codeCooldown > 0 || sendingCode}
                title={!canUseEmailCodes ? t("auth.email_code_unavailable") : undefined}
                onClick={() => handleSendCode("reset")}
              >
                {codeCooldown > 0
                  ? `${t("auth.resend_code_cooldown").replace("{0}", String(codeCooldown))}`
                  : sendingCode
                  ? t("auth.submitting")
                  : t("auth.send_code")}
              </Button>
            </div>
          </div>

          {/* 设置新密码 */}
          <div>
            <label
              htmlFor={`${fieldIdPrefix}-reset-password`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {t("auth.new_password")}
            </label>
            <div className="relative">
              <Input
                id={`${fieldIdPrefix}-reset-password`}
                name="new-password"
                type={showNewPassword ? "text" : "password"}
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  if (errorField === "newPassword") setErrorField(null);
                }}
                placeholder={t("auth.new_password_ph")}
                className={`pl-10 pr-10 text-sm h-[46px] rounded-[15px] ${fieldErrorStyle("newPassword")}`}
                aria-invalid={errorField === "newPassword" || undefined}
                autoComplete="new-password"
                enterKeyHint="next"
                required
              />
              <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <button
                type="button"
                onClick={() => setShowNewPassword(!showNewPassword)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors p-1.5 rounded-lg cursor-pointer"
                aria-label={showNewPassword ? t("auth.hide_password") : t("auth.show_password")}
                aria-pressed={showNewPassword}
                title={showNewPassword ? t("auth.hide_password") : t("auth.show_password")}
              >
                {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* 确认新密码 */}
          <div>
            <label
              htmlFor={`${fieldIdPrefix}-reset-confirm-password`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {t("auth.new_password_confirm")}
            </label>
            <div className="relative">
              <Input
                id={`${fieldIdPrefix}-reset-confirm-password`}
                name="confirm-new-password"
                type={showConfirmNewPassword ? "text" : "password"}
                value={confirmNewPassword}
                onChange={(e) => {
                  setConfirmNewPassword(e.target.value);
                  if (errorField === "confirmNewPassword") setErrorField(null);
                }}
                placeholder={t("auth.new_password_confirm_ph")}
                className={`pl-10 pr-10 text-sm h-[46px] rounded-[15px] ${fieldErrorStyle("confirmNewPassword")}`}
                aria-invalid={errorField === "confirmNewPassword" || undefined}
                autoComplete="new-password"
                enterKeyHint="next"
                required
              />
              <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <button
                type="button"
                onClick={() => setShowConfirmNewPassword(!showConfirmNewPassword)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors p-1.5 rounded-lg cursor-pointer"
                aria-label={showConfirmNewPassword ? t("auth.hide_password") : t("auth.show_password")}
                aria-pressed={showConfirmNewPassword}
                title={showConfirmNewPassword ? t("auth.hide_password") : t("auth.show_password")}
              >
                {showConfirmNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* 图形防刷验证码 */}
          <div>
            <label
              htmlFor={`${fieldIdPrefix}-reset-captcha`}
              className="block text-[12px] font-medium tracking-wide text-[var(--text-secondary)] mb-1.5"
            >
              {t("auth.captcha")}
            </label>
            <div className="flex items-center gap-2.5">
              <div className="relative flex-1">
                <Input
                  id={`${fieldIdPrefix}-reset-captcha`}
                  name="captcha"
                  type="text"
                  value={captchaInput}
                  onChange={(e) => {
                    setCaptchaInput(e.target.value);
                    if (errorField === "captcha") setErrorField(null);
                  }}
                  placeholder={t("auth.captcha_ph")}
                  className={`pl-10 text-sm h-[46px] rounded-[15px] font-mono tracking-[0.22em] ${fieldErrorStyle("captcha")}`}
                  aria-invalid={errorField === "captcha" || undefined}
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  enterKeyHint="done"
                  maxLength={4}
                  required
                />
                <ShieldCheck className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <GraphicCaptcha
                key={captchaRefreshKey}
                onCaptchaChange={handleCaptchaChange}
                refreshTitle={t("auth.refresh_captcha")}
                unavailableTitle={t("auth.captcha_unavailable")}
              />
            </div>
          </div>

          <Button
            type="submit"
            variant="primary"
            className="w-full h-[46px] text-sm font-semibold rounded-[15px] cursor-pointer mt-1"
            loading={loading}
          >
            {loading ? t("auth.submitting") : t("auth.submit_reset")}
          </Button>

          <div className="text-center pt-1">
            <button
              type="button"
              onClick={() => changeMode("login")}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--action-primary)] transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{t("auth.back_to_login")}</span>
            </button>
          </div>
        </form>
      )}

      {/* 5. 第三方快速登录入口（GitHub / Google / 微信） */}
      {allowOAuth && activeMode !== "forgot-password" && (
        <div className="pt-1.5 space-y-2.5">
          <div className="relative flex items-center justify-center">
            <div className="border-t border-[var(--border-decorative)] w-full" />
            <span className="bg-[var(--bg-surface)] px-2.5 text-[11px] text-[var(--text-muted)] shrink-0 absolute font-medium">
              {t("auth.or_oauth")}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => handleOAuth("github")}
              className="flex items-center justify-center gap-2 py-2 px-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-[var(--text-primary)] text-xs font-medium transition-all shadow-2xs hover:border-[var(--border-control)] active:scale-[0.98] cursor-pointer"
              title={t("auth.oauth_github")}
            >
              <GithubIcon className="w-4 h-4" />
              <span>GitHub</span>
            </button>

            <button
              type="button"
              onClick={() => handleOAuth("google")}
              className="flex items-center justify-center gap-2 py-2 px-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-[var(--text-primary)] text-xs font-medium transition-all shadow-2xs hover:border-[var(--border-control)] active:scale-[0.98] cursor-pointer"
              title={t("auth.oauth_google")}
            >
              <GoogleIcon className="w-4 h-4" />
              <span>Google</span>
            </button>

            <button
              type="button"
              onClick={() => handleOAuth("wechat")}
              className="flex items-center justify-center gap-2 py-2 px-3 rounded-xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-[var(--text-primary)] text-xs font-medium transition-all shadow-2xs hover:border-[var(--border-control)] active:scale-[0.98] cursor-pointer"
              title={t("auth.oauth_wechat")}
            >
              <WeChatIcon className="w-4 h-4" />
              <span>{t("auth.oauth_wechat")}</span>
            </button>
          </div>
        </div>
      )}

      {/* 6. 底部账号状态切换与协议入口 */}
      <div className="pt-2 space-y-2 text-center text-xs text-[var(--text-muted)]">
        {activeMode === "login" ? (
          allowRegister && (
            <div>
              {t("auth.no_account")}{" "}
              <button
                type="button"
                onClick={() => changeMode("register")}
                className="text-[var(--action-primary)] hover:text-[var(--action-hover)] hover:underline font-semibold cursor-pointer"
              >
                {t("auth.sign_up_now")}
              </button>
            </div>
          )
        ) : activeMode === "register" ? (
          <div>
            {t("auth.has_account")}{" "}
            <button
              type="button"
              onClick={() => changeMode("login")}
              className="text-[var(--action-primary)] hover:text-[var(--action-hover)] hover:underline font-semibold cursor-pointer"
            >
              {t("auth.sign_in_now")}
            </button>
          </div>
        ) : null}

        {variant === "page" && activeMode !== "register" && (
          <div className="flex items-center justify-center gap-2 text-[11px] text-[var(--text-muted)]/90">
            <button
              type="button"
              onClick={() => {
                setLegalTab("terms");
                setIsLegalModalOpen(true);
              }}
              className="hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              {t("auth.terms_service")}
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => {
                setLegalTab("privacy");
                setIsLegalModalOpen(true);
              }}
              className="hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              {t("auth.privacy_policy")}
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {variant === "page" ? (
        <AuthPageLayout audience={audience} className={className}>
          {cardHeaderNode}
          {formContent}
        </AuthPageLayout>
      ) : (
        <div className={`space-y-4 pt-1 ${className || ""}`}>
          {cardHeaderNode}
          {formContent}
        </div>
      )}
      <LegalModal
        open={isLegalModalOpen}
        onClose={() => setIsLegalModalOpen(false)}
        defaultTab={legalTab}
        requireReadComplete={activeMode === "register"}
        readState={legalReadState}
        onReadStateChange={setLegalReadState}
        onAgree={
          activeMode === "register"
            ? () => {
                setAgreeTerms(true);
                setErrorField(null);
              }
            : undefined
        }
      />
    </>
  );
}
