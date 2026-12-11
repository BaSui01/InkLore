/**
 * @inklore/transport - 身份会话管理 (AuthSession)
 * 严格遵循 20-FRONTEND-REUSE-AND-STATE-CONTRACTS.md §3.1 & §3.2
 * 
 * 核心铁律：
 * 1. access_token 与 csrf_token 严格仅在内存持有，绝不持久化到 localStorage/sessionStorage/IndexedDB。
 * 2. 刷新页面时优先单往返 POST /v1/auth/refresh，仅在 403 时回退 GET /v1/auth/session-csrf 获取 nonce 后重试。
 * 3. 401 触发单飞 (Single-Flight) 刷新：同页面并发 401 仅触发一次网络刷新，其余请求挂起等待。
 * 4. 登出先清空内存凭据并递增 sessionEpoch，防止已失效主体缓存闪现或串门。
 */

import {
  Audience,
  SessionSnapshot,
  SessionStatus,
  UserPrincipal,
  ScopeKey,
  SuccessEnvelope,
  ApiError,
} from "@inklore/contracts";

import { reportSafeDiagnostic } from "./diagnostic";
import { stripTrailingSlashes } from "../base-url";

export interface AuthSessionOptions {
  audience: Audience;
  baseUrl?: string;
  onSessionInvalid?: () => void;
}

export type EmailPurpose = "login" | "register" | "reset";
export interface EmailCapabilities { enabled: boolean; code_length: number; expires_in: number; retry_after_seconds: number; }
export interface EmailChallenge { challenge_id: string; expires_at: string; retry_after_seconds: number; }
interface StoredEmailChallenge extends Partial<EmailChallenge> {
  email: string; purpose: EmailPurpose; tenant_id: string; request_key: string;
  requested_at: number; retry_at: number; failed?: boolean;
  pending_request_key?: string;
}
export type LoginCredentials = ({ email: string; password?: string; code?: string; challenge_id?: string } | {
  username: string; password: string;
}) & { tenant_id?: string; captcha_id?: string; captcha_code?: string };
export interface RegisterData {
  email: string; password: string; pen_name: string; code?: string; challenge_id?: string;
  captcha_id?: string; captcha_code?: string;
}
export interface EmailResetData {
  email: string; code: string; newPassword: string; tenant_id?: string;
  captcha_id?: string; captcha_code?: string;
}

export type SessionListener = (snapshot: SessionSnapshot) => void;

export class AuthSession {
  private readonly audience: Audience;
  private readonly baseUrl: string;
  private readonly onSessionInvalidCallback?: () => void;

  private accessToken: string | null = null;
  private csrfToken: string | null = null;
  private principal: UserPrincipal | null = null;
  private accessExpiresAt: number | null = null;
  private status: SessionStatus = "bootstrapping";
  private sessionEpoch = 1;

  private refreshPromise: Promise<string> | null = null;
  private switchTenantPromise: Promise<UserPrincipal> | null = null;
  private bootstrapPromise: Promise<SessionSnapshot> | null = null;
  private refreshTimer: number | null = null;
  private readonly listeners = new Set<SessionListener>();
  private broadcastChannel: BroadcastChannel | null = null;

  constructor(options: AuthSessionOptions) {
    this.audience = options.audience;
    this.baseUrl = stripTrailingSlashes(options.baseUrl || "");
    this.onSessionInvalidCallback = options.onSessionInvalid;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        this.broadcastChannel = new BroadcastChannel(`inklore_auth_${this.audience}`);
        this.broadcastChannel.onmessage = (event: MessageEvent<{ type?: string }>) => {
          const msgType = event.data?.type;
          if (msgType === "logout") {
            this.clearCredentials("anonymous");
          } else if (msgType === "session_changed" && this.status === "anonymous") {
            void this.bootstrap();
          }
        };
      } catch {
        this.broadcastChannel = null;
      }
    }
  }

  /** 获取当前端别 (creator 或 admin) */
  getAudience(): Audience {
    return this.audience;
  }

  /** 获取当前内存访问令牌 */
  getAccessToken(): string | null {
    return this.accessToken;
  }

  /** 获取当前 CSRF 令牌 */
  getCsrfToken(): string | null {
    return this.csrfToken;
  }

  /** 获取当前主体信息 */
  getPrincipal(): UserPrincipal | null {
    return this.principal ? { ...this.principal } : null;
  }

  /** 获取当前作用域键 */
  getScope(novelId?: string): ScopeKey | null {
    if (!this.principal) return null;
    return {
      tenantId: this.principal.tenant_id,
      userId: this.principal.user_id,
      audience: this.audience,
      sessionEpoch: this.sessionEpoch,
      permissionRevision: this.principal.membership_revision,
      novelId,
    };
  }

  /** 获取当前主体会话纪元代数（每次登录/登出/重置时单调自增） */
  getSessionEpoch(): number {
    return this.sessionEpoch;
  }

  /** 获取当前会话状态 */
  getStatus(): SessionStatus {
    return this.status;
  }

  /** 是否已完成认证 */
  isAuthenticated(): boolean {
    return this.status === "authenticated" && Boolean(this.accessToken);
  }

  /** 获取只读会话快照 */
  getSnapshot(): SessionSnapshot {
    return {
      status: this.status,
      principal: this.getPrincipal(),
      scope: this.getScope(),
      accessExpiresAt: this.accessExpiresAt,
      sessionEpoch: this.sessionEpoch,
    };
  }

  /** 订阅会话状态变更 */
  subscribe(listener: SessionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        reportSafeDiagnostic("auth.listener_failed");
      }
    }
  }

  /**
   * 引导初始化会话 (Session Bootstrap)
   * 页面首次加载或刷新时调用：
   * 1. 若会话已认证（如 Vite HMR 热更新复用单例），直接返回当前快照，不重复刷新
   * 2. 优先单往返直接 POST /v1/auth/refresh (依赖 HttpOnly Cookie 与 credentials: same-origin)
   * 3. 仅当返回 HTTP 403 (需显式 CSRF 令牌) 时，回退 GET /v1/auth/session-csrf?audience={audience} 后重试一次
   */
  bootstrap(): Promise<SessionSnapshot> {
    if (this.isAuthenticated()) {
      return Promise.resolve(this.getSnapshot());
    }
    if (this.bootstrapPromise) return this.bootstrapPromise;
    this.bootstrapPromise = this.executeBootstrap().finally(() => {
      this.bootstrapPromise = null;
    });
    return this.bootstrapPromise;
  }

  private async executeBootstrap(): Promise<SessionSnapshot> {
    const startEpoch = this.sessionEpoch;
    this.status = "bootstrapping";
    this.notify();

    try {
      // 步骤 1：优先单往返直接刷新会话
      await this.refresh();
      return this.getSnapshot();
    } catch (err) {
      if (this.sessionEpoch !== startEpoch) {
        return this.getSnapshot();
      }
      // 步骤 2：仅在 CSRF 强制校验返回 403 时，回退获取 CSRF nonce 并重试一次
      if (err instanceof ApiError && err.httpStatus === 403) {
        try {
          const csrfUrl = `${this.baseUrl}/v1/auth/session-csrf?audience=${encodeURIComponent(this.audience)}`;
          const csrfRes = await fetch(csrfUrl, {
            method: "GET",
            credentials: "same-origin",
            headers: {
              Accept: "application/json",
              "X-Request-ID": typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
            },
          });

          if (!csrfRes.ok) {
            if (this.sessionEpoch === startEpoch) {
              this.clearCredentials("anonymous");
            }
            return this.getSnapshot();
          }

          const csrfBody: SuccessEnvelope<{ csrf_token: string }> = await csrfRes.json();
          if (!csrfBody.data?.csrf_token) {
            if (this.sessionEpoch === startEpoch) {
              this.clearCredentials("anonymous");
            }
            return this.getSnapshot();
          }
          if (this.sessionEpoch !== startEpoch) {
            return this.getSnapshot();
          }
          this.csrfToken = csrfBody.data.csrf_token;

          await this.refresh();
          return this.getSnapshot();
        } catch {
          if (this.sessionEpoch === startEpoch) {
            this.clearCredentials("anonymous");
          }
          return this.getSnapshot();
        }
      }

      if (this.sessionEpoch === startEpoch) {
        this.clearCredentials("anonymous");
      }
      return this.getSnapshot();
    }
  }

  /**
   * 用户登录
   */
  async login(credentials: LoginCredentials): Promise<UserPrincipal> {
    const emailLogin = "email" in credentials && credentials.code !== undefined;
    const loginUrl = `${this.baseUrl}/v1/auth/${emailLogin ? "email-login" : "login"}`;
    const requestBody: Record<string, string> = {
      ...(emailLogin ? {} : { password: credentials.password || "" }),
      audience: this.audience,
    };
    if ("email" in credentials) requestBody.email = credentials.email;
    else requestBody.username = credentials.username;
    if (credentials.tenant_id) requestBody.tenant_id = credentials.tenant_id;
    if (emailLogin && "email" in credentials) {
      requestBody.code = credentials.code || "";
      requestBody.challenge_id = credentials.challenge_id || this.emailProof(credentials.email, "login", credentials.tenant_id).challenge_id!;
    }
    if (credentials.captcha_id && credentials.captcha_code) {
      requestBody.captcha_id = credentials.captcha_id;
      requestBody.captcha_code = credentials.captcha_code;
    }
    const res = await fetch(loginUrl, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Request-ID": typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      },
      body: JSON.stringify(requestBody),
    });

    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError({
        httpStatus: res.status,
        code: body.code || "auth.invalid_credentials",
        message_key: body.message_key,
        details: body.details,
        request_id: body.request_id,
        trace_id: body.trace_id,
      });
    }

    const sessionData = body.data;
    this.applySession({
      accessToken: sessionData.access_token,
      csrfToken: sessionData.csrf_token,
      principal: sessionData.principal,
      expiresInSeconds: sessionData.expires_in,
      incrementEpoch: true,
    });
    return this.principal!;
  }

  async switchTenant(tenantId: string): Promise<UserPrincipal> {
    if (this.switchTenantPromise) {
      return this.switchTenantPromise;
    }
    this.switchTenantPromise = this.executeSwitchTenant(tenantId).finally(() => {
      this.switchTenantPromise = null;
    });
    return this.switchTenantPromise;
  }

  private async executeSwitchTenant(tenantId: string): Promise<UserPrincipal> {
    if (this.refreshPromise) {
      try {
        await this.refreshPromise;
      } catch {
        // Proceed to validate active credentials below.
      }
    }
    if (this.audience !== "admin" || !this.accessToken || !this.csrfToken) {
      throw new Error("An active Admin session is required to switch tenant");
    }
    const startEpoch = this.sessionEpoch;
    const res = await fetch(`${this.baseUrl}/v1/auth/switch-tenant`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${this.accessToken}`,
        "X-CSRF-Token": this.csrfToken,
        "X-Request-ID": typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      },
      body: JSON.stringify({ tenant_id: tenantId }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError({
        httpStatus: res.status,
        code: body.code || "auth.forbidden",
        message_key: body.message_key,
        details: body.details,
        request_id: body.request_id,
        trace_id: body.trace_id,
      });
    }
    if (this.sessionEpoch !== startEpoch) {
      throw new ApiError({
        httpStatus: 409,
        code: "auth.session_epoch_mismatch",
        message_key: "errors.auth.session_epoch_mismatch",
        details: {},
      });
    }
    const sessionData = body.data;
    if (!sessionData?.access_token || !sessionData?.csrf_token || !sessionData?.principal) {
      throw new Error("Invalid tenant-switch response");
    }
    this.applySession({
      accessToken: sessionData.access_token,
      csrfToken: sessionData.csrf_token,
      principal: sessionData.principal,
      expiresInSeconds: sessionData.expires_in,
      incrementEpoch: true,
    });
    return this.principal!;
  }

  /**
   * 创作者自主注册 (Creator Register)
   */
  async register(data: RegisterData): Promise<UserPrincipal> {
    const registerUrl = `${this.baseUrl}/v1/auth/register`;
    const res = await fetch(registerUrl, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Request-ID": typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      },
      body: JSON.stringify({
        email: data.email,
        password: data.password,
        pen_name: data.pen_name,
        ...(data.code ? { code: data.code, challenge_id: data.challenge_id || this.emailProof(data.email, "register").challenge_id } : {}),
        ...(data.captcha_id && data.captcha_code ? { captcha_id: data.captcha_id, captcha_code: data.captcha_code } : {}),
      }),
    });

    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError({
        httpStatus: res.status,
        code: body.code || "auth.account_unavailable",
        message_key: body.message_key,
        details: body.details,
        request_id: body.request_id,
        trace_id: body.trace_id,
      });
    }

    const sessionData = body.data;
    this.applySession({
      accessToken: sessionData.access_token,
      csrfToken: sessionData.csrf_token,
      principal: sessionData.principal,
      expiresInSeconds: sessionData.expires_in,
      incrementEpoch: true,
    });
    return this.principal!;
  }

  private emailStorageKey(purpose: EmailPurpose): string {
    return `inklore.email-challenge.${this.audience}.${purpose}`;
  }

  private readEmailChallenge(purpose: EmailPurpose): StoredEmailChallenge | undefined {
    try {
      const value = sessionStorage.getItem(this.emailStorageKey(purpose));
      if (!value) return undefined;
      const record = JSON.parse(value) as StoredEmailChallenge;
      if (record.purpose !== purpose || typeof record.requested_at !== "number" || Date.now() - record.requested_at > 300_000) return undefined;
      return record;
    } catch { return undefined; }
  }

  private writeEmailChallenge(record: StoredEmailChallenge): void {
    // Only opaque challenge metadata is persisted; never OTPs, access/CSRF tokens,
    // passwords or mail credentials. Storage failure remains visible and actionable.
    try { sessionStorage.setItem(this.emailStorageKey(record.purpose), JSON.stringify(record)); }
    catch { throw new Error("Email challenge storage is unavailable"); }
  }

  private emailProof(email: string, purpose: EmailPurpose, tenantId = ""): StoredEmailChallenge {
    const record = this.readEmailChallenge(purpose);
    if (!record?.challenge_id || record.email !== email.trim().toLowerCase() || record.tenant_id !== tenantId || !record.expires_at || Date.parse(record.expires_at) <= Date.now()) {
      throw new ApiError({ httpStatus: 401, code: "auth.invalid_credentials" });
    }
    return record;
  }

  getEmailCooldown(email: string): number {
    const normalized = email.trim().toLowerCase();
    return Math.max(0, ...(["login", "register", "reset"] as const).map((purpose) => {
      const record = this.readEmailChallenge(purpose);
      return record?.email === normalized ? Math.ceil((record.retry_at - Date.now()) / 1000) : 0;
    }));
  }

  private async publicRequest<T>(path: string, data?: unknown, idempotencyKey?: string): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: data === undefined ? "GET" : "POST", credentials: "same-origin", signal: AbortSignal.timeout(20_000),
      headers: { Accept: "application/json", ...(data === undefined ? {} : { "Content-Type": "application/json" }),
        "X-Request-ID": crypto.randomUUID(), ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError({ httpStatus: res.status, code: body.code || "platform.dependency_unavailable", message_key: body.message_key, details: body.details, request_id: body.request_id, trace_id: body.trace_id });
    if (!body.data) throw new Error("Invalid authentication response");
    return body.data as T;
  }

  emailCapabilities(): Promise<EmailCapabilities> {
    return this.publicRequest<EmailCapabilities>("/v1/auth/email-capabilities");
  }

  async sendVerificationCode(email: string, purpose: EmailPurpose, tenantId = ""): Promise<EmailChallenge> {
    email = email.trim().toLowerCase();
    const previous = this.readEmailChallenge(purpose);
    const bound = previous?.email === email && previous.tenant_id === tenantId;
    if (bound && previous.challenge_id && previous.expires_at && previous.retry_at > Date.now()) {
      return { challenge_id: previous.challenge_id, expires_at: previous.expires_at, retry_after_seconds: this.getEmailCooldown(email) };
    }
    const now = Date.now();
    const priorChallenge = bound && previous?.challenge_id && previous.expires_at &&
      Date.parse(previous.expires_at) > now ? previous : undefined;
    // A resend must not erase the last delivered, still-valid proof. Keep the
    // uncertain resend's operation key separately so retry cannot duplicate it.
    const requestKey = bound && previous?.pending_request_key ? previous.pending_request_key :
      bound && !previous?.challenge_id && !previous?.failed ? previous!.request_key : crypto.randomUUID();
    const record: StoredEmailChallenge = {
      ...priorChallenge, email, purpose, tenant_id: tenantId,
      request_key: requestKey, pending_request_key: requestKey,
      // Keep the original reservation age across uncertain retries. Otherwise
      // repeated retries can keep an ambiguous request alive forever.
      requested_at: bound && previous?.pending_request_key ? previous.requested_at : now,
      retry_at: now + 60_000,
    };
    this.writeEmailChallenge(record);
    try {
      const result = await this.publicRequest<EmailChallenge>("/v1/auth/email-challenges", {
        email, purpose, audience: this.audience, ...(tenantId ? { tenant_id: tenantId } : {}),
      }, requestKey);
      if (!result.challenge_id || !Number.isFinite(Date.parse(result.expires_at))) throw new Error("Invalid email challenge response");
      this.writeEmailChallenge({ ...record, ...result, pending_request_key: undefined,
        retry_at: Date.now() + result.retry_after_seconds * 1000, failed: false });
      return result;
    } catch (error) {
      // The provider may have accepted an ambiguous request. Preserve its key
      // for retries, but never lose the prior valid challenge on 429/503.
      // A definitive provider-side 503 is persisted as failed and cannot be
      // replayed with the same request key. Network failures remain uncertain.
      const certainRejection = error instanceof ApiError &&
        ((error.httpStatus < 500 && error.code !== "platform.operation_in_progress") ||
          (error.httpStatus === 503 && error.code === "platform.dependency_unavailable"));
      this.writeEmailChallenge({ ...record,
        pending_request_key: certainRejection ? undefined : requestKey,
        failed: certainRejection,
      });
      throw error;
    }
  }

  forgotPassword(email: string): Promise<EmailChallenge> {
    return this.sendVerificationCode(email, "reset");
  }

  async resetPassword(data: EmailResetData): Promise<void> {
    const record = this.emailProof(data.email, "reset", data.tenant_id);
    const result = await this.publicRequest<{ reset: boolean }>("/v1/auth/reset-password", {
      email: data.email, challenge_id: record.challenge_id, code: data.code, new_password: data.newPassword, audience: this.audience,
      ...(data.tenant_id ? { tenant_id: data.tenant_id } : {}),
      ...(data.captcha_id && data.captcha_code ? { captcha_id: data.captcha_id, captcha_code: data.captcha_code } : {}),
    });
    if (!result.reset) throw new Error("Password reset was not confirmed");
    try { sessionStorage.removeItem(this.emailStorageKey("reset")); } catch { reportSafeDiagnostic("auth.challenge_cleanup_failed"); }
    this.clearCredentials("anonymous");
  }

  /**
   * 单飞刷新 (Single-Flight Refresh)
   * 并发 401 请求同时到达时，共享唯一的刷新 Promise。
   */
  async refresh(): Promise<string> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = this.executeRefresh()
      .then((token) => token)
      .finally(() => {
        this.refreshPromise = null;
      });

    return this.refreshPromise;
  }

  private withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
    if (
      typeof navigator !== "undefined" &&
      navigator.locks &&
      typeof navigator.locks.request === "function"
    ) {
      return navigator.locks.request(`inklore:auth:refresh:${this.audience}`, fn);
    }
    return fn();
  }

  private async executeRefresh(): Promise<string> {
    return this.withRefreshLock(async () => {
      if (this.switchTenantPromise) {
        try {
          await this.switchTenantPromise;
        } catch {
          // Fall through to refresh check.
        }
      }
      const startEpoch = this.sessionEpoch;
      try {
        if (this.sessionEpoch !== startEpoch) {
          throw new ApiError({
            httpStatus: 409,
            code: "auth.session_epoch_changed",
            message_key: "errors.auth.session_epoch_changed",
            details: {},
          });
        }
        const refreshUrl = `${this.baseUrl}/v1/auth/refresh`;
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Request-ID": typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
        };

        if (this.csrfToken) {
          headers["X-CSRF-Token"] = this.csrfToken;
        }

        const res = await fetch(refreshUrl, {
          method: "POST",
          credentials: "same-origin",
          headers,
          body: JSON.stringify({ audience: this.audience }),
        });

        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (this.sessionEpoch === startEpoch && this.status !== "bootstrapping") {
            this.clearCredentials("expired");
            if (this.onSessionInvalidCallback) {
              this.onSessionInvalidCallback();
            }
          }
          throw new ApiError({
            httpStatus: res.status,
            code: body.code || "auth.unauthenticated",
            message_key: body.message_key,
            details: body.details,
            request_id: body.request_id,
            trace_id: body.trace_id,
          });
        }

        if (this.sessionEpoch !== startEpoch) {
          throw new ApiError({
            httpStatus: 409,
            code: "auth.session_epoch_changed",
            message_key: "errors.auth.session_epoch_changed",
            details: {},
          });
        }

        const data = body.data;
        this.applySession({
          accessToken: data.access_token,
          csrfToken: data.csrf_token,
          principal: data.principal,
          expiresInSeconds: data.expires_in,
          incrementEpoch: false,
          preserveExistingMetadata: true,
        });
        return this.accessToken!;
      } catch (err) {
        if (this.sessionEpoch === startEpoch && this.status !== "bootstrapping") {
          this.clearCredentials("expired");
        }
        throw err;
      }
    });
  }

  /**
   * 用户登出
   */
  async logout(): Promise<void> {
    this.clearRefreshTimer();
    try {
      const logoutUrl = `${this.baseUrl}/v1/auth/logout`;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Request-ID": typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      };
      if (this.csrfToken) {
        headers["X-CSRF-Token"] = this.csrfToken;
      }

      await fetch(logoutUrl, {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({ audience: this.audience }),
      });
    } finally {
      // 无论后端是否返回 200，前端立即清除内存凭据并推进纪元
      this.clearCredentials("anonymous");
      try {
        this.broadcastChannel?.postMessage({ type: "logout" });
      } catch {}
    }
  }

  /**
   * 手动注入/更新会话凭据（用于运维鉴权或开发调试）
   */
  setSession(
    accessToken: string,
    principal: UserPrincipal,
    csrfToken?: string,
    expiresAt?: number
  ): void {
    this.applySession({
      accessToken,
      principal,
      csrfToken,
      expiresAt: expiresAt || Date.now() + 3600 * 1000,
      incrementEpoch: true,
    });
  }

  /** 统一写入内存会话凭据并调度到期前静默续期 */
  private applySession(params: {
    accessToken: string;
    principal?: UserPrincipal | null;
    csrfToken?: string | null;
    expiresInSeconds?: number;
    expiresAt?: number;
    incrementEpoch: boolean;
    preserveExistingMetadata?: boolean;
  }): void {
    if (params.incrementEpoch) {
      this.sessionEpoch += 1;
    }
    this.accessToken = params.accessToken;
    if (params.preserveExistingMetadata) {
      if (params.csrfToken) {
        this.csrfToken = params.csrfToken;
      }
      if (params.principal) {
        this.principal = params.principal;
      }
    } else {
      this.csrfToken = params.csrfToken || null;
      this.principal = params.principal ?? null;
    }
    const expiresInMs =
      params.expiresAt !== undefined
        ? Math.max(0, params.expiresAt - Date.now())
        : (params.expiresInSeconds || 900) * 1000;
    this.accessExpiresAt = params.expiresAt ?? Date.now() + expiresInMs;
    this.status = "authenticated";

    this.scheduleSilentRefresh(expiresInMs);
    this.notify();
    if (params.incrementEpoch) {
      try {
        this.broadcastChannel?.postMessage({ type: "session_changed" });
      } catch {}
    }
  }

  /** 在访问令牌过期前 ~90 秒静默续期，防止写作者/管理员操作途中突遇 401 */
  private scheduleSilentRefresh(expiresInMs: number): void {
    this.clearRefreshTimer();
    if (typeof window === "undefined" || !Number.isFinite(expiresInMs) || expiresInMs <= 0) {
      return;
    }
    const delayMs = Math.max(15_000, expiresInMs - 90_000);
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      if (!this.isAuthenticated()) {
        return;
      }
      this.refresh().catch(() => {
        // 静默续期失败交由后续请求 401 单飞刷新或会话失效回调处理
      });
    }, delayMs);
  }

  private clearRefreshTimer(): void {
    if (this.refreshTimer !== null) {
      if (typeof window !== "undefined") {
        window.clearTimeout(this.refreshTimer);
      } else {
        clearTimeout(this.refreshTimer);
      }
      this.refreshTimer = null;
    }
  }

  /** 更新内存中的主体展示资料（昵称、头像、版本号）并通知订阅方 */
  updatePrincipalProfile(patch: {
    display_name?: string;
    avatar_url?: string;
    user_revision?: number;
  }): void {
    if (!this.principal) return;
    this.principal = {
      ...this.principal,
      ...(patch.display_name !== undefined ? { display_name: patch.display_name } : {}),
      ...(patch.avatar_url !== undefined ? { avatar_url: patch.avatar_url } : {}),
      ...(patch.user_revision !== undefined ? { user_revision: patch.user_revision } : {}),
    };
    this.notify();
  }

  /** 清除内存凭据并触发纪元更新 */
  private clearCredentials(newStatus: "anonymous" | "expired"): void {
    this.clearRefreshTimer();
    this.sessionEpoch += 1;
    this.accessToken = null;
    this.csrfToken = null;
    this.principal = null;
    this.accessExpiresAt = null;
    this.status = newStatus;
    this.notify();
  }
}

const SHARED_SESSIONS_KEY = "__inkloreAuthSessions";

export function getOrCreateSharedSession(audience: Audience, baseUrl = ""): AuthSession {
  const key = `${audience}:${stripTrailingSlashes(baseUrl)}`;
  const g = globalThis as Record<string, unknown>;
  let store = g[SHARED_SESSIONS_KEY] as Map<string, AuthSession> | undefined;
  if (!store) {
    store = new Map<string, AuthSession>();
    g[SHARED_SESSIONS_KEY] = store;
  }
  let session = store.get(key);
  if (!session) {
    session = new AuthSession({ audience, baseUrl });
    store.set(key, session);
  }
  return session;
}
