/**
 * @inklore/ui - 服务条款与隐私政策弹窗 (LegalModal)
 * 纯净排版与零 Emoji 铁律，全面国际化（支持中英文正文切换）
 * 支持滚动阅读进度追踪与双文档完整阅读校验（requireReadComplete）
 */

import React, { useState, useEffect, useRef, useCallback } from "react";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { useTranslation } from "@inklore/i18n";
import { Shield, FileText, Lock, CheckCircle2, Check, ArrowRight, BookOpen } from "lucide-react";

export type LegalTab = "terms" | "privacy";

export interface LegalReadState {
  terms: boolean;
  privacy: boolean;
}

export interface LegalModalProps {
  open: boolean;
  onClose: () => void;
  defaultTab?: LegalTab;
  onAgree?: () => void;
  requireReadComplete?: boolean;
  readState?: LegalReadState;
  onReadStateChange?: (state: LegalReadState) => void;
}

export function LegalModal({
  open,
  onClose,
  defaultTab = "terms",
  onAgree,
  requireReadComplete = false,
  readState: controlledReadState,
  onReadStateChange,
}: LegalModalProps) {
  const { t, locale } = useTranslation();
  const isZh = locale.startsWith("zh");
  const [activeTab, setActiveTab] = useState<LegalTab>(defaultTab);
  const [internalReadState, setInternalReadState] = useState<LegalReadState>({
    terms: false,
    privacy: false,
  });
  const [scrollProgress, setScrollProgress] = useState(0);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const effectiveReadState = controlledReadState ?? internalReadState;
  const effectiveReadStateRef = useRef(effectiveReadState);
  effectiveReadStateRef.current = effectiveReadState;

  const markTabRead = useCallback(
    (tab: LegalTab) => {
      const current = effectiveReadStateRef.current;
      if (current[tab]) return;
      const next = { ...current, [tab]: true };
      setInternalReadState(next);
      onReadStateChange?.(next);
    },
    [onReadStateChange]
  );

  const measureScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 12) {
      setScrollProgress(100);
      markTabRead(activeTab);
      return;
    }
    const pct = Math.min(100, Math.max(0, Math.round((el.scrollTop / maxScroll) * 100)));
    setScrollProgress(pct);
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 24) {
      markTabRead(activeTab);
    }
  }, [activeTab, markTabRead]);

  useEffect(() => {
    if (open) {
      setActiveTab(defaultTab);
    }
  }, [open, defaultTab]);

  useEffect(() => {
    if (!open) return;
    const el = scrollContainerRef.current;
    if (el) {
      el.scrollTop = 0;
    }
    setScrollProgress(effectiveReadStateRef.current[activeTab] ? 100 : 0);
    const raf = window.requestAnimationFrame(() => {
      measureScroll();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, activeTab, measureScroll]);

  const currentTabRead = effectiveReadState[activeTab];
  const otherTab: LegalTab = activeTab === "terms" ? "privacy" : "terms";
  const allRead = effectiveReadState.terms && effectiveReadState.privacy;

  const handlePrimaryAction = () => {
    if (requireReadComplete) {
      if (!currentTabRead) return;
      if (!effectiveReadState[otherTab]) {
        setActiveTab(otherTab);
        return;
      }
    }
    onAgree?.();
    onClose();
  };

  const termsContent = isZh ? (
    <div className="space-y-5 text-xs sm:text-[13.5px] text-[var(--text-secondary)] leading-relaxed">
      <div className="p-4 rounded-[15px] bg-[var(--action-primary)]/8 border border-[var(--action-primary)]/25 text-[var(--text-secondary)] text-xs backdrop-blur-md">
        <div className="font-semibold flex items-center gap-2 mb-1.5 text-[var(--text-primary)]">
          <Shield className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
          <span>核心知识产权声明：作者享有 100% 创作资产所有权</span>
        </div>
        <p className="leading-relaxed">
          InkLore 平台恪守创作者第一原则。您在平台上构思、撰写的大纲、角色档案、世界观设定、章节正文及经由 AI 协同生成的文学作品，其全部知识产权归作者本人所有。平台绝不擅自使用您的私有创作手稿训练任何公开基础模型。
        </p>
      </div>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">01</span>
          一、协议范围与账号服务规范
        </h4>
        <p>
          1.1 本协议是创作者/用户（以下简称“您”）与 InkLore 平台（以下简称“平台”）之间关于使用平台所提供的长篇小说 AI 辅助创作、世界观设定、大纲规划及模型治理服务所订立的有效合约。
        </p>
        <p>
          1.2 您在注册时须提供真实、准确的邮箱与笔名。笔名一经注册不可冒用他人知名作家身份。账号凭据由您妥善保管，因自身保管不当造成的会话泄露与数据变动，由用户自行承担责任。
        </p>
        <p>
          1.3 平台严格物理隔离创作者端（Creator Studio）与系统管理端（Admin Console）。创作者端仅面向创作者本人的创作资产，严禁尝试越权访问管理端接口或尝试绕过租户身份认证。
        </p>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">02</span>
          二、AI 协同创作与版权归属保障
        </h4>
        <p>
          2.1 <strong>作品所有权：</strong>您在平台创建的全部小说、分卷、章节正文、大纲脉络、角色卡片及世界观事实图谱，其著作权完全属于您。平台不享有您作品的任何版权、改编权或衍生权益。
        </p>
        <p>
          2.2 <strong>模型生成物权利：</strong>您通过平台智能体（Agent）及模型调度网关协同生成的剧情片段、改写建议及灵感卡片，经您确认采纳并纳入章节正文后，视为您的创作组成部分，版权完全归您所有。
        </p>
        <p>
          2.3 <strong>手稿隐私与模型训练隔离：</strong>平台承诺，绝不会将您的私有小说正文、大纲与设定数据作为公开基础模型的通用训练语料。模型调用采用请求级实时推理，上下文在生成完成后立即释放。
        </p>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">03</span>
          三、内容合规与出版级安全准则
        </h4>
        <p>
          3.1 您承诺在使用本平台创作内容时，严格遵守国家法律法规、互联网信息管理规定及社会主义核心价值观，不得创作、存储或传播含有违法违规、暴力、侵权或违背公序良俗的内容。
        </p>
        <p>
          3.2 平台内置出版级合规与质检模块（Compliance Domain），对涉嫌违禁词汇或敏感事实进行智能预警与改写建议。合规模块仅提供检测与净化建议，正文修改与发布落库均由作者最终确认。
        </p>
        <p>
          3.3 严禁利用平台提供的智能体或模型调度接口实施自动化批量灌水、抄袭洗稿或发起针对第三方系统的不当攻击。
        </p>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">04</span>
          四、服务可用性与创作资产安全
        </h4>
        <p>
          4.1 <strong>秒级版本暂存与快照比对：</strong>平台编辑器提供自动化增量快照存储与事实账本校验，尽可能降低意外断电或网络波动导致的丢稿风险。
        </p>
        <p>
          4.2 <strong>多格式导出权利：</strong>您拥有随时全量导出自身作品资产（包括正文 TXT/Markdown、大纲树、世界观图谱）的完整权利，平台不设置任何人为数据导出壁垒。
        </p>
        <p>
          4.3 平台尽最大商业努力保障 7x24 小时高可用服务。如遇机房故障、电力中断或不可抗力导致的服务中断，平台将全力抢修并启动灾备恢复机制。
        </p>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">05</span>
          五、协议变更与争议解决
        </h4>
        <p>
          5.1 平台保留根据业务演进与法律法规变化对本协议进行适度修订的权利。更新后的条款将公布于平台并在登录或操作界面给予显著提醒。
        </p>
        <p>
          5.2 若您对修改后的条款存有异议，可随时停止使用或申请注销账号；继续使用平台服务即视为您已充分知悉并同意接受修订后的条款。
        </p>
      </section>
    </div>
  ) : (
    <div className="space-y-5 text-xs sm:text-[13.5px] text-[var(--text-secondary)] leading-relaxed">
      <div className="p-4 rounded-[15px] bg-[var(--action-primary)]/8 border border-[var(--action-primary)]/25 text-[var(--text-secondary)] text-xs backdrop-blur-md">
        <div className="font-semibold flex items-center gap-2 mb-1.5 text-[var(--text-primary)]">
          <Shield className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
          <span>Intellectual Property Guarantee: 100% Author Ownership</span>
        </div>
        <p className="leading-relaxed">
          InkLore follows a Creator-First principle. All outlines, character dossiers, worldview lore, chapters, and literary works co-authored on the platform remain 100% your intellectual property. We never train public foundation models on your private manuscripts.
        </p>
      </div>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">01</span>
          1. Scope & Account Standards
        </h4>
        <p>1.1 These Terms govern your use of InkLore's AI-assisted long-form fiction studio, worldview knowledge graph, outline planner, and model governance services.</p>
        <p>1.2 You agree to register with an accurate email address and pen name without impersonating others, and to safeguard your login credentials.</p>
        <p>1.3 Creator Studio and System Console are strictly isolated. Attempting unauthorized cross-boundary or cross-tenant access is prohibited.</p>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">02</span>
          2. AI Co-Creation & Copyright Ownership
        </h4>
        <p>2.1 <strong>Full Ownership:</strong> You retain full copyright over all novels, volumes, chapters, outlines, and worldview entities created on InkLore.</p>
        <p>2.2 <strong>AI Outputs:</strong> Drafts, rewrites, and inspiration cards adopted by you into your manuscript belong entirely to you.</p>
        <p>2.3 <strong>Training Isolation:</strong> Private manuscripts and lore are processed strictly for real-time inference and are never used to train public models.</p>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">03</span>
          3. Content Compliance & Platform Safety
        </h4>
        <p>3.1 You agree to comply with applicable laws and refrain from storing or distributing unlawful, infringing, or abusive content.</p>
        <p>3.2 Built-in compliance checks provide advisory warnings only; all manuscript edits and final publishing decisions remain under author control.</p>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">04</span>
          4. Data Portability & Service Continuity
        </h4>
        <p>4.1 Automatic incremental snapshots and fact-ledger checks help protect against accidental data loss.</p>
        <p>4.2 You may export your manuscripts, outlines, and worldview graphs in standard formats at any time without artificial lock-in.</p>
      </section>
    </div>
  );

  const privacyContent = isZh ? (
    <div className="space-y-5 text-xs sm:text-[13.5px] text-[var(--text-secondary)] leading-relaxed">
      <div className="p-4 rounded-[15px] bg-[var(--action-primary)]/8 border border-[var(--action-primary)]/25 text-[var(--text-secondary)] text-xs backdrop-blur-md">
        <div className="font-semibold flex items-center gap-2 mb-1.5 text-[var(--text-primary)]">
          <Lock className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
          <span>隐私安全承诺：全链路加密传输与零本地明文存储</span>
        </div>
        <p className="leading-relaxed">
          InkLore 采用端到端数据传输加密（TLS 1.3）与落库加密存储技术。用户身份凭据采用加盐散列保护，认证令牌通过 HttpOnly SameSite=Strict Cookie 维护，严禁前端明文存储任何敏感密钥。
        </p>
      </div>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">01</span>
          一、我们如何收集与使用您的信息
        </h4>
        <p>
          1.1 <strong>注册与认证信息：</strong>当您创建账号时，我们收集您的电子邮箱、笔名及加密后的密码散列。邮箱用于账号登录、密码重置及关键安全验证码投递。
        </p>
        <p>
          1.2 <strong>创作资产数据：</strong>为您提供小说创作与事实维护服务，我们存储您提交的作品元数据、章节正文历史版本、大纲节拍及设定三元组。
        </p>
        <p>
          1.3 <strong>安全与审计日志：</strong>根据网络安全法要求，系统自动记录用户登录 IP（脱敏处理）、操作时间戳（遵循统一北京时间标准）及关键安全事件，用于防御黑客攻击与账户防盗。
        </p>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">02</span>
          二、创作者作品数据与 AI 提示词隐私专款
        </h4>
        <p>
          2.1 <strong>多租户物理/逻辑隔离：</strong>平台在数据库层严格遵循租户与用户范围隔离契约（Tenant & User Scope），除您授权的协同成员外，其他任何用户无权读取您的私有创作数据。
        </p>
        <p>
          2.2 <strong>提示词动态裁剪与脱敏：</strong>当通过 Agent 调度大模型时，后端组装器仅提取与当前章节关联的大纲与事实图谱上下文，动态脱敏用户信息后发送至模型网关，绝不附加任何用户个人身份数据。
        </p>
        <p>
          2.3 <strong>模型供应商交互规范：</strong>平台接入的所有主流大模型供应商均受企业级数据隐私规范约束，确保您的推理数据不会被留存用于模型微调或公共分发。
        </p>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">03</span>
          三、Cookie 与会话凭据管理
        </h4>
        <p>
          3.1 平台使用必要的 HttpOnly 安全 Cookie 来存储会话刷新令牌（Refresh Token），防止跨站脚本（XSS）窃取凭据。
        </p>
        <p>
          3.2 平台不使用任何第三方跟踪型 Cookie，不向任何第三方商业广告网络提供用户行为画像。
        </p>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">04</span>
          四、您的隐私权利与数据可携带性
        </h4>
        <p>
          4.1 <strong>查阅与导出：</strong>您可随时在工作台查阅并导出您的所有小说文件、大纲数据与图谱事实。
        </p>
        <p>
          4.2 <strong>账号注销与彻底删除：</strong>若您决定不再使用 InkLore 服务，您可申请注销账号。注销生效后，系统将依据相关法律规定，彻底删除或匿名化处理您的个人资料与创作手稿。
        </p>
      </section>
    </div>
  ) : (
    <div className="space-y-5 text-xs sm:text-[13.5px] text-[var(--text-secondary)] leading-relaxed">
      <div className="p-4 rounded-[15px] bg-[var(--action-primary)]/8 border border-[var(--action-primary)]/25 text-[var(--text-secondary)] text-xs backdrop-blur-md">
        <div className="font-semibold flex items-center gap-2 mb-1.5 text-[var(--text-primary)]">
          <Lock className="w-4 h-4 text-[var(--action-primary)] shrink-0" />
          <span>Privacy Commitment: Encrypted Transport & Zero Plaintext Secrets</span>
        </div>
        <p className="leading-relaxed">
          InkLore protects data in transit and at rest with modern encryption. Passwords use salted hashing, sessions use HttpOnly SameSite=Strict cookies, and sensitive keys are never exposed in plaintext.
        </p>
      </div>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">01</span>
          1. Information We Collect
        </h4>
        <p>1.1 <strong>Account Credentials:</strong> Email address, pen name, and salted password hash used strictly for authentication and account security.</p>
        <p>1.2 <strong>Creative Assets:</strong> Novel metadata, chapter revisions, outline beats, and worldview triples stored within your isolated scope.</p>
        <p>1.3 <strong>Audit Logs:</strong> Sanitized security logs and timestamps retained to prevent abuse and protect account integrity.</p>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">02</span>
          2. AI Prompt Isolation & Data Security
        </h4>
        <p>2.1 Strict tenant and owner scoping ensures no unauthorized user can read your manuscripts.</p>
        <p>2.2 Agent prompts only assemble relevant story context and strip personal identifiers before dispatching to configured LLM providers.</p>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-decorative)] flex items-center justify-center text-xs font-mono text-[var(--action-primary)] shrink-0">03</span>
          3. Cookies & Your Rights
        </h4>
        <p>3.1 We use strictly necessary HttpOnly session cookies and zero third-party ad-tracking cookies.</p>
        <p>3.2 You can export all creative data or request full account deletion at any time.</p>
      </section>
    </div>
  );

  const footerPrimaryLabel = requireReadComplete
    ? !currentTabRead
      ? t("auth.legal_scroll_hint")
      : !effectiveReadState[otherTab]
      ? otherTab === "privacy"
        ? t("auth.legal_next_privacy")
        : t("auth.legal_next_terms")
      : t("auth.legal_agree_btn")
    : t("auth.legal_agree_btn");

  const canClickPrimary = !requireReadComplete || currentTabRead;

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth="2xl"
      title={
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-[var(--action-primary)]/12 border border-[var(--action-primary)]/25 flex items-center justify-center text-[var(--action-primary)]">
            {activeTab === "terms" ? (
              <FileText className="w-4 h-4" />
            ) : (
              <Lock className="w-4 h-4" />
            )}
          </div>
          <div>
            <div className="text-base font-bold text-[var(--text-primary)]">
              {activeTab === "terms" ? t("auth.terms_title") : t("auth.privacy_title")}
            </div>
            <div className="text-xs text-[var(--text-muted)] font-normal mt-0.5">
              {t("auth.legal_effective_date")}
            </div>
          </div>
        </div>
      }
      footer={
        <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between w-full gap-2.5 sm:gap-4">
          <span className="text-[11px] sm:text-xs text-[var(--text-muted)] text-center sm:text-left">
            {requireReadComplete && !allRead
              ? t("auth.legal_read_required")
              : activeTab === "terms"
              ? t("auth.terms_subtitle")
              : t("auth.privacy_subtitle")}
          </span>
          <div className="flex items-center justify-end gap-2 w-full sm:w-auto">
            <Button variant="outline" size="sm" onClick={onClose} className="flex-1 sm:flex-initial rounded-xl cursor-pointer">
              {t("auth.legal_close_btn")}
            </Button>
            {onAgree && (
              <Button
                variant="primary"
                size="sm"
                onClick={handlePrimaryAction}
                disabled={!canClickPrimary}
                className="flex-1 sm:flex-initial rounded-xl cursor-pointer"
              >
                {requireReadComplete && currentTabRead && !effectiveReadState[otherTab] ? (
                  <>
                    <span>{footerPrimaryLabel}</span>
                    <ArrowRight className="w-4 h-4 ml-1" />
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4 mr-1.5" />
                    <span>{footerPrimaryLabel}</span>
                  </>
                )}
              </Button>
            )}
          </div>
        </div>
      }
    >
      {/* 顶部选项卡与阅读进度指示 */}
      <div className="space-y-2.5 mb-4">
        <div className="p-1 rounded-2xl bg-[var(--bg-subtle)]/80 flex items-center gap-1 backdrop-blur-xl border border-[var(--border-decorative)] shadow-xs">
          <button
            type="button"
            onClick={() => setActiveTab("terms")}
            className={`flex-1 py-2 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
              activeTab === "terms"
                ? "bg-[var(--bg-surface)] text-[var(--action-primary)] shadow-xs font-bold border border-[var(--border-subtle)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span>{t("auth.legal_tab_terms")}</span>
            {requireReadComplete && (
              <span
                className={`ml-1 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-medium ${
                  effectiveReadState.terms
                    ? "bg-[var(--status-success)]/15 text-[var(--status-success)]"
                    : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                }`}
              >
                {effectiveReadState.terms ? (
                  <>
                    <Check className="w-2.5 h-2.5 stroke-[3]" />
                    <span>{t("auth.legal_read_completed")}</span>
                  </>
                ) : (
                  <span>{t("auth.legal_read_pending")}</span>
                )}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("privacy")}
            className={`flex-1 py-2 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
              activeTab === "privacy"
                ? "bg-[var(--bg-surface)] text-[var(--action-primary)] shadow-xs font-bold border border-[var(--border-subtle)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>{t("auth.legal_tab_privacy")}</span>
            {requireReadComplete && (
              <span
                className={`ml-1 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-medium ${
                  effectiveReadState.privacy
                    ? "bg-[var(--status-success)]/15 text-[var(--status-success)]"
                    : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                }`}
              >
                {effectiveReadState.privacy ? (
                  <>
                    <Check className="w-2.5 h-2.5 stroke-[3]" />
                    <span>{t("auth.legal_read_completed")}</span>
                  </>
                ) : (
                  <span>{t("auth.legal_read_pending")}</span>
                )}
              </span>
            )}
          </button>
        </div>

        {requireReadComplete && (
          <div className="space-y-1.5 px-0.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5 text-[var(--action-primary)]" />
                <span>
                  {currentTabRead ? t("auth.legal_read_completed") : t("auth.legal_scroll_hint")}
                </span>
              </span>
              <span className="font-mono tabular-nums">
                {t("auth.legal_progress").replace("{0}", String(scrollProgress))}
              </span>
            </div>
            <div className="h-1 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
              <div
                className="h-full w-full rounded-full bg-[var(--action-primary)] origin-left transition-transform duration-150 ease-out"
                style={{ transform: `scaleX(${Math.max(0.03, scrollProgress / 100)})` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* 可滚动正文阅读容器 */}
      <div
        key={activeTab}
        ref={scrollContainerRef}
        onScroll={measureScroll}
        className="max-h-[48vh] overflow-y-auto pr-2"
      >
        {activeTab === "terms" ? termsContent : privacyContent}
      </div>
    </Modal>
  );
}
