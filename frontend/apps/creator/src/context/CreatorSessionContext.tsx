/**
 * @inklore/creator - 创作者端身份会话上下文
 * 纯净排版与零 Emoji 铁律，100% 面向个人作者定位
 */

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import { SessionSnapshot, UpdateProfileInput, UserPrincipal, UserProfile } from "@inklore/contracts";
import { getApiSDK, AuthSession, LoginCredentials, EmailResetData, EmailCapabilities, EmailChallenge, EmailPurpose, RegisterData, reportSafeDiagnostic } from "@inklore/transport";
import { RecoveryRepository } from "@inklore/recovery";
import { AuthMode } from "@inklore/ui";
import { AUTH_VIEWS, authPath, navigateCreator, readCreatorLocation } from "../navigation";

export interface CreatorSessionContextValue {
  snapshot: SessionSnapshot;
  isAuthenticated: boolean;
  principal: UserPrincipal | null;
  profile: UserProfile | null;
  refreshProfile: () => Promise<UserProfile | null>;
  updateProfile: (input: UpdateProfileInput) => Promise<UserProfile>;
  login: (credentials: LoginCredentials) => Promise<UserPrincipal>;
  register: (data: Omit<RegisterData, "pen_name"> & { penName: string }) => Promise<void>;
  emailCapabilities: () => Promise<EmailCapabilities>;
  sendVerificationCode: (email: string, purpose: EmailPurpose) => Promise<EmailChallenge>;
  getEmailCooldown: (email: string) => number;
  resetPassword: (data: EmailResetData) => Promise<void>;
  forgotPassword: (email: string) => Promise<void>;
  logout: () => Promise<void>;
  openAuthPage: (mode?: AuthMode) => void;
}

const CreatorSessionContext = createContext<CreatorSessionContextValue | null>(null);

// 个人作者端默认工作区租户（后台静默映射，绝不对作者展示）
export function CreatorSessionProvider({ children }: { children: React.ReactNode }) {
  const sdk = getApiSDK();
  const session = sdk.getSession() || new AuthSession({ audience: "creator" });
  const recoveryRepoRef = useRef<RecoveryRepository | null>(null);

  const [snapshot, setSnapshot] = useState<SessionSnapshot>(() => session.getSnapshot());
  const [profile, setProfile] = useState<UserProfile | null>(null);

  useEffect(() => {
    // 订阅 Session 变更，并同步当前快照以兼容 HMR 热更新
    const unsubscribe = session.subscribe((newSnapshot) => {
      setSnapshot(newSnapshot);
    });
    setSnapshot(session.getSnapshot());

    // 仅当会话处于初始引导态时尝试从 Cookie 恢复会话
    if (session.getStatus() === "bootstrapping") {
      session.bootstrap().catch((err) => {
        reportSafeDiagnostic("creator.bootstrap_failed", err);
      });
    }

    return unsubscribe;
  }, [session]);

  const openAuthPage = useCallback((mode: AuthMode = "login") => {
    const route = readCreatorLocation();
    const returnTo = AUTH_VIEWS.includes(route.view)
      ? route.returnTo : window.location.pathname + window.location.search;
    navigateCreator(authPath(mode, returnTo || "/"));
  }, []);

  const login = useCallback(
    async (credentials: LoginCredentials) => session.login(credentials),
    [session]
  );

  const register = useCallback(
    async (data: Omit<RegisterData, "pen_name"> & { penName: string }) => {
      await session.register({
        email: data.email,
        password: data.password,
        pen_name: data.penName,
        code: data.code, challenge_id: data.challenge_id, captcha_id: data.captcha_id, captcha_code: data.captcha_code,
      });
    },
    [session]
  );

  const forgotPassword = useCallback(
    async (email: string) => {
      await session.forgotPassword(email);
    },
    [session]
  );

  const emailCapabilities = useCallback(() => session.emailCapabilities(), [session]);
  const sendVerificationCode = useCallback((email: string, purpose: EmailPurpose) => session.sendVerificationCode(email, purpose), [session]);
  const getEmailCooldown = useCallback((email: string) => session.getEmailCooldown(email), [session]);
  const resetPassword = useCallback((data: EmailResetData) => session.resetPassword(data), [session]);

  const refreshProfile = useCallback(async () => {
    if (!session.isAuthenticated()) {
      setProfile(null);
      return null;
    }
    const next = await sdk.profile.get();
    setProfile(next);
    session.updatePrincipalProfile({
      display_name: next.display_name,
      avatar_url: next.avatar_url,
      user_revision: next.revision,
    });
    return next;
  }, [sdk, session]);

  const updateProfile = useCallback(
    async (input: UpdateProfileInput) => {
      const updated = await sdk.profile.update(input);
      setProfile(updated);
      session.updatePrincipalProfile({
        display_name: updated.display_name,
        avatar_url: updated.avatar_url,
        user_revision: updated.revision,
      });
      return updated;
    },
    [sdk, session]
  );

  useEffect(() => {
    if (snapshot.status !== "authenticated") {
      setProfile(null);
      return;
    }
    let active = true;
    sdk.profile
      .get()
      .then((next) => {
        if (!active) return;
        setProfile(next);
        session.updatePrincipalProfile({
          display_name: next.display_name,
          avatar_url: next.avatar_url,
          user_revision: next.revision,
        });
      })
      .catch((err) => {
        reportSafeDiagnostic("creator.profile_load_failed", err);
      });
    return () => {
      active = false;
    };
  }, [sdk, session, snapshot.status, snapshot.sessionEpoch]);

  const logout = useCallback(async () => {
    const currentPrincipal = session.getPrincipal();
    try {
      await session.logout();
    } finally {
      if (currentPrincipal?.tenant_id && currentPrincipal?.user_id) {
        try {
          if (!recoveryRepoRef.current) {
            recoveryRepoRef.current = new RecoveryRepository();
          }
          await recoveryRepoRef.current.clearSubject(
            currentPrincipal.tenant_id,
            currentPrincipal.user_id
          );
        } catch (err) {
          reportSafeDiagnostic("creator.recovery_clear_subject_failed", err);
        }
      }
    }
  }, [session]);

  const value: CreatorSessionContextValue = {
    snapshot,
    isAuthenticated: session.isAuthenticated(),
    principal: session.getPrincipal(),
    profile,
    refreshProfile,
    updateProfile,
    login,
    register,
    forgotPassword, emailCapabilities, sendVerificationCode, getEmailCooldown, resetPassword,
    logout,
    openAuthPage,
  };

  return (
    <CreatorSessionContext.Provider value={value}>
      {children}
    </CreatorSessionContext.Provider>
  );
}

export function useCreatorSession(): CreatorSessionContextValue {
  const ctx = useContext(CreatorSessionContext);
  if (!ctx) {
    throw new Error("useCreatorSession must be used within a CreatorSessionProvider");
  }
  return ctx;
}
