/**
 * @inklore/transport - 统一业务域 API SDK
 * 严格按照 docs/system-design/api/openapi.json 与后端 7 大业务域路由契约映射
 * 杜绝在前端组件中书写硬编码静态数据，全部经由此 SDK 与后端交互
 */

import { ApiClient } from "../http/client";
import { AuthSession, getOrCreateSharedSession } from "../http/session";
import {
  Novel,
  CreateNovelInput,
  UpdateNovelInput,
  WritingStatistics,
  NetworkError,
  isValidRevision,
  Volume,
  CreateVolumeInput,
  UpdateVolumeInput,
  Chapter,
  ChapterDiff,
  ChapterVersionSummary,
  CreateChapterInput,
  UpdateChapterInput,
  ChapterBodyResponse,
  SaveBodyInput,
  SaveBodyResponse,
  RollbackChapterResponse,
  ReorderOrganizationInput,
  OrganizationResponse,
  CreateImportInput,
  ImportItem,
  CommitImportInput,
  CopyNovelInput,
  ConfirmChapterInput,
  ConfirmChapterResponse,
  MediaAsset,
  KnowledgeDoc,
  CreateKnowledgeDocInput,
  UpdateKnowledgeDocInput,
  KnowledgeSearchResult,
  OutlineNode,
  CreateOutlineNodeInput,
  OutlineBeat,
  CreateBeatInput,
  UpdateBeatInput,
  OutlineClue,
  CreateClueInput,
  UpdateClueInput,
  TransitionClueInput,
  Scene,
  CreateSceneInput,
  PacingAnalysis,
  Character,
  CreateCharacterInput,
  UpdateCharacterInput,
  LoreEntry,
  CreateLoreInput,
  UpdateLoreInput,
  WorldRelation,
  CreateRelationInput,
  UpdateRelationInput,
  WorldviewGraph,
  WorldRevisionResponse,
  AgentRun,
  AgentQuestion,
  ScalarOrArrayQuestionSchema,
  AgentApproval,
  ApprovalDecisionInput,
  AnswerQuestionInput,
  InspirationAsset,
  CreateInspirationAssetInput,
  InspirationAnalysis,
  CreateInspirationAnalysisInput,
  InspirationReport,
  InspirationStyle,
  CreateInspirationStyleInput,
  InspirationCard,
  CreateInspirationCardInput,
  CatalogTaskPolicy,
  AgentRunSummary,
  CancelRunInput,
  LearnPreferencesInput,
  LearnPreferencesResponse,
  CreateRunInput,
  CatalogDefinition,
  CatalogWorkflow,
  CreatorAgentPreference,
  CreatorPreferencesBundle,
  CreatorWorkspacePreferences,
  ArtifactView,
  LlmModel,
  LlmImageGenerationInput,
  LlmImageGenerationResponse,
  ComplianceReport,
  ComplianceIssue,
  CreateScanInput,
  PagedList,
  ContentAPI,
  OutlineAPI,
  DownloadResult,
  UserProfile,
  UpdateProfileInput,
  generateUUID,
} from "@inklore/contracts";

function requireNovel(value: Novel, novelId: string): Novel {
  if (!value || value.id !== novelId || !isValidRevision(value.revision) ||
      typeof value.title !== "string" || typeof value.summary !== "string" || typeof value.category !== "string" ||
      !["active", "archived", "deleted"].includes(value.status) ||
      !Number.isSafeInteger(value.word_count) || value.word_count < 0 || value.word_count > 400000000 ||
      !Number.isSafeInteger(value.target_words) || value.target_words < 0 || value.target_words > 100000000 ||
      !(value.target_completion_date === null || (typeof value.target_completion_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.target_completion_date)))) {
    throw new NetworkError("Incomplete novel response");
  }
  return value;
}

function validateScalarOrArrayQuestionSchema(schema: ScalarOrArrayQuestionSchema) {
  if (!schema || !["string", "array"].includes(schema.type)) {
    throw new NetworkError("Invalid question schema type");
  }
  const choices = schema.type === "array" ? schema.items?.enum : "enum" in schema ? schema.enum : null;
  if (schema.type === "array" && (schema.uniqueItems !== true || !Number.isInteger(schema.maxItems) || schema.maxItems < 1 || schema.maxItems > 20 || !choices)) throw new NetworkError("Invalid multiple choice schema");
  if (choices && (!Array.isArray(choices) || choices.length < 2 || choices.length > 20 || choices.some(choice => typeof choice !== "string") || new Set(choices).size !== choices.length)) throw new NetworkError("Invalid question choices");
  if (schema.type === "string" && !("enum" in schema) && (!Number.isInteger(schema.maxLength) || schema.maxLength < 1 || schema.maxLength > 4000)) throw new NetworkError("Invalid text question schema");
}

function requireQuestion(value: AgentQuestion, runId: string, questionId: string): AgentQuestion {
  if (!value || value.id !== questionId || value.run_id !== runId || !isValidRevision(value.revision) || value.question_version !== 1 ||
      !["open", "answered", "expired", "cancelled"].includes(value.status) || !value.response_schema ||
      !["string", "array", "object"].includes(value.response_schema.type) || !Array.isArray(value.options) ||
      typeof value.title_key !== "string" || typeof value.help_key !== "string" || typeof value.context_summary !== "string" ||
      !isValidRevision(value.source_revision) || !/^[a-f0-9]{64}$/.test(value.source_hash) || !Number.isFinite(Date.parse(value.expires_at)) ||
      !value.options.every(option => option && typeof option.value === "string" && typeof option.label_key === "string")) {
    throw new NetworkError("Incomplete question response");
  }
  const schema = value.response_schema;
  if (schema.type === "object") {
    if (!Array.isArray(schema.questions) || schema.questions.length < 2 || schema.questions.length > 6) {
      throw new NetworkError("Invalid batch question schema");
    }
    for (const sub of schema.questions) {
      if (!sub || typeof sub.id !== "string" || !sub.id || typeof sub.tab_label !== "string" || typeof sub.prompt !== "string" ||
          !Array.isArray(sub.options) || !sub.options.every(option => option && typeof option.value === "string" && typeof option.label_key === "string")) {
        throw new NetworkError("Invalid sub-question response");
      }
      validateScalarOrArrayQuestionSchema(sub.response_schema);
    }
    return value;
  }
  validateScalarOrArrayQuestionSchema(schema);
  return value;
}

function requireApproval(value: AgentApproval, id?: string): AgentApproval {
  if (!value || typeof value.id !== "string" || (id && value.id !== id) || !isValidRevision(value.revision) || !isValidRevision(value.source_revision) ||
      typeof value.run_id !== "string" || typeof value.owner_user_id !== "string" || typeof value.tool_version_id !== "string" ||
      typeof value.tool_key !== "string" || value.tool_key.trim().length === 0 ||
      typeof value.tool_title !== "string" || value.tool_title.trim().length === 0 ||
      !["read_only", "transactional", "external"].includes(value.side_effect) ||
      typeof value.arguments_json !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.arguments_hash) || !Number.isFinite(Date.parse(value.expires_at)) ||
      !["pending", "consumed", "rejected", "expired", "cancelled"].includes(value.status)) throw new NetworkError("Incomplete approval response");
  return value;
}

function requireRun(value: AgentRun, runId?: string): AgentRun {
  if (!value || typeof value.id !== "string" || (runId && value.id !== runId) || !isValidRevision(value.revision) ||
      !["queued", "pending", "running", "waiting_approval", "waiting_clarification", "cancelling", "succeeded", "completed", "failed", "cancelled"].includes(value.status) ||
      !Array.isArray(value.pending_questions) || value.pending_questions.length > 1 || typeof value.policy_version_id !== "string" ||
      (value.resource !== null && typeof value.resource.resource_id !== "string")) throw new NetworkError("Incomplete run response");
  for (const question of value.pending_questions) requireQuestion(question, value.id, question?.id);
  return value;
}

function requirePagedItems<T>(page: PagedList<T>): T[] {
  if (!Array.isArray(page?.items)) throw new Error("Invalid paged API response");
  return page.items;
}

export class ApiSDK {
  constructor(
    private readonly client: ApiClient,
    private readonly session?: AuthSession
  ) {}

  /** 获取当前底层的身份会话管理实例 */
  getSession(): AuthSession | undefined {
    return this.session;
  }

  /** 获取底层统一 HTTP 客户端 */
  getClient(): ApiClient {
    return this.client;
  }



  // ==========================================
  // 0. 用户个人资料 (Profile)
  // ==========================================
  readonly profile = {
    get: async (): Promise<UserProfile> => {
      const res = await this.client.request<unknown, UserProfile>({
        operationId: "auth_getProfile",
        method: "GET",
        path: "/v1/auth/profile",
      });
      return res.data;
    },

    update: async (input: UpdateProfileInput): Promise<UserProfile> => {
      const res = await this.client.request<UpdateProfileInput, UserProfile>({
        operationId: "auth_updateProfile",
        method: "PUT",
        path: "/v1/auth/profile",
        body: input,
      });
      return res.data;
    },
  };

  // ==========================================
  // 1. 内容域 (Content Domain)
  // ==========================================
  readonly content = {
    createExport: async (novelId: string, input: ContentAPI.components["schemas"]["CreateExport"], idempotencyKey: string): Promise<ContentAPI.components["schemas"]["Job"]> => {
      const res = await this.client.request<typeof input, ContentAPI.components["schemas"]["Job"]>({
        operationId: "content_createExport", method: "POST",
        path: "/v1/content/novels/:novel_id/exports", pathParams: { novel_id: novelId },
        body: input, idempotencyKey,
      });
      return res.data;
    },

    listJobs: async (novelId: string): Promise<ContentAPI.components["schemas"]["Job"][]> => {
      const res = await this.client.request<unknown, ContentAPI.components["schemas"]["JobPage"]>({
        operationId: "content_listJobs", method: "GET",
        path: "/v1/content/novels/:novel_id/jobs", pathParams: { novel_id: novelId }, query: { limit: 20 },
      });
      return requirePagedItems(res.data);
    },

    downloadExport: async (fileId: string): Promise<DownloadResult> => {
      return this.client.download({
        operationId: "platform_downloadFile", path: "/v1/platform/files/:file_id/download",
        pathParams: { file_id: fileId },
      });
    },

    /** 上传文件至平台文件服务 (POST /v1/platform/files) */
    uploadFile: async (
      file: File,
      purpose: "import" | "inspiration_source" | "avatar",
      novelId?: string
    ): Promise<{ id: string; filename: string; size_bytes: number; media_type: string }> => {
      const form = new FormData();
      form.append("file", file);
      form.append("purpose", purpose);
      if (novelId) form.append("novel_id", novelId);
      const res = await this.client.uploadMultipart<{
        id: string;
        filename: string;
        size_bytes: number;
        media_type: string;
      }>("/v1/platform/files", form);
      return res.data;
    },

    /** 获取完整分卷与章节目录 (GET /v1/content/novels/:novel_id/organization) */
    getOrganization: async (novelId: string): Promise<OrganizationResponse> => {
      const res = await this.client.request<unknown, OrganizationResponse>({
        operationId: "content_getOrganization",
        method: "GET",
        path: "/v1/content/novels/:novel_id/organization",
        pathParams: { novel_id: novelId },
      });
      return {
        novel_revision: res.data?.novel_revision ?? 1,
        volumes: Array.isArray(res.data?.volumes) ? res.data.volumes : [],
        chapters: Array.isArray(res.data?.chapters) ? res.data.chapters : [],
      };
    },

    /** 创建小说导入拆章任务 (POST /v1/content/novels/:novel_id/imports) */
    createImport: async (
      novelId: string,
      input: CreateImportInput,
      idempotencyKey?: string
    ): Promise<ContentAPI.components["schemas"]["Job"]> => {
      const res = await this.client.request<CreateImportInput, ContentAPI.components["schemas"]["Job"]>({
        operationId: "content_createImport",
        method: "POST",
        path: "/v1/content/novels/:novel_id/imports",
        pathParams: { novel_id: novelId },
        body: input,
        idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      });
      return res.data;
    },

    /** 预览导入分章结果 (GET /v1/content/imports/:job_id/preview) */
    previewImport: async (jobId: string, limit = 100): Promise<ImportItem[]> => {
      const res = await this.client.request<unknown, PagedList<ImportItem>>({
        operationId: "content_previewImport",
        method: "GET",
        path: "/v1/content/imports/:job_id/preview",
        pathParams: { job_id: jobId },
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    /** 提交勾选章节至指定分卷 (POST /v1/content/imports/:job_id/commit) */
    commitImport: async (
      jobId: string,
      input: CommitImportInput,
      idempotencyKey?: string
    ): Promise<ContentAPI.components["schemas"]["Job"]> => {
      const res = await this.client.request<CommitImportInput, ContentAPI.components["schemas"]["Job"]>({
        operationId: "content_commitImport",
        method: "POST",
        path: "/v1/content/imports/:job_id/commit",
        pathParams: { job_id: jobId },
        body: input,
        idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      });
      return res.data;
    },

    /** 复制作品副本 (POST /v1/content/novels/:novel_id/copy) */
    copyNovel: async (
      novelId: string,
      input: CopyNovelInput,
      idempotencyKey?: string
    ): Promise<ContentAPI.components["schemas"]["Job"]> => {
      const res = await this.client.request<CopyNovelInput, ContentAPI.components["schemas"]["Job"]>({
        operationId: "content_copyNovel",
        method: "POST",
        path: "/v1/content/novels/:novel_id/copy",
        pathParams: { novel_id: novelId },
        body: input,
        idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      });
      return res.data;
    },

    /** 获取作品书架列表 (GET /v1/content/novels) */
    listNovels: async (params?: { limit?: number; cursor?: string; status?: string }): Promise<Novel[]> => {
      const res = await this.client.request<unknown, PagedList<Novel>>({
        operationId: "content_listNovels",
        method: "GET",
        path: "/v1/content/novels",
        query: params,
      });
      return requirePagedItems(res.data);
    },

    /** 创建新小说 (POST /v1/content/novels) */
    createNovel: async (input: CreateNovelInput): Promise<Novel> => {
      const res = await this.client.request<CreateNovelInput, Novel>({
        operationId: "content_createNovel",
        method: "POST",
        path: "/v1/content/novels",
        body: input,
      });
      return res.data;
    },

    /** 获取小说详情 (GET /v1/content/novels/:novel_id) */
    getNovel: async (novelId: string): Promise<Novel> => {
      const res = await this.client.request<unknown, Novel>({
        operationId: "content_getNovel",
        method: "GET",
        path: "/v1/content/novels/:novel_id",
        pathParams: { novel_id: novelId },
      });
      return requireNovel(res.data, novelId);
    },

    updateNovel: async (novelId: string, input: UpdateNovelInput, idempotencyKey?: string): Promise<Novel> => {
      const res = await this.client.request<UpdateNovelInput, Novel>({
        operationId: "content_updateNovel", method: "PUT",
        path: "/v1/content/novels/:novel_id", pathParams: { novel_id: novelId },
        body: input, expectedRevision: input.expected_revision, idempotencyKey,
      });
      return requireNovel(res.data, novelId);
    },

    /** 软删除作品 (DELETE /v1/content/novels/:novel_id?expected_revision=...) */
    deleteNovel: async (novelId: string, expectedRevision: number, idempotencyKey?: string): Promise<Novel> => {
      const res = await this.client.request<never, Novel>({
        operationId: "content_deleteNovel",
        method: "DELETE",
        path: "/v1/content/novels/:novel_id",
        pathParams: { novel_id: novelId },
        expectedRevision,
        idempotencyKey,
      });
      return requireNovel(res.data, novelId);
    },

    /** 归档作品 (POST /v1/content/novels/:novel_id/archive) */
    archiveNovel: async (novelId: string, expectedRevision: number, idempotencyKey?: string): Promise<Novel> => {
      const res = await this.client.request<{ expected_revision: number }, Novel>({
        operationId: "content_archiveNovel",
        method: "POST",
        path: "/v1/content/novels/:novel_id/archive",
        pathParams: { novel_id: novelId },
        body: { expected_revision: expectedRevision },
        expectedRevision,
        idempotencyKey,
      });
      return requireNovel(res.data, novelId);
    },

    /** 恢复已归档或回收站中的作品 (POST /v1/content/novels/:novel_id/restore) */
    restoreNovel: async (novelId: string, expectedRevision: number, idempotencyKey?: string): Promise<Novel> => {
      const res = await this.client.request<{ expected_revision: number }, Novel>({
        operationId: "content_restoreNovel",
        method: "POST",
        path: "/v1/content/novels/:novel_id/restore",
        pathParams: { novel_id: novelId },
        body: { expected_revision: expectedRevision },
        expectedRevision,
        idempotencyKey,
      });
      return requireNovel(res.data, novelId);
    },

    writingStatistics: async (novelId: string, from: string, to: string, signal?: AbortSignal): Promise<WritingStatistics> => {
      const res = await this.client.request<unknown, WritingStatistics>({
        operationId: "content_statistics", method: "GET",
        path: "/v1/content/novels/:novel_id/statistics", pathParams: { novel_id: novelId },
        query: { from, to }, signal,
      });
      const value = res.data;
      if (!value || value.novel_id !== novelId || value.from !== from || value.to !== to ||
          !Number.isSafeInteger(value.current_word_count) || value.current_word_count < 0 || !Array.isArray(value.days) || value.days.length === 0 ||
          !value.days.every(day => typeof day.date === "string" && day.timezone === "Asia/Shanghai" &&
            Number.isSafeInteger(day.added_words) && day.added_words >= 0 && Number.isSafeInteger(day.removed_words) && day.removed_words >= 0 &&
            Number.isSafeInteger(day.net_words) && day.net_words === day.added_words - day.removed_words && Number.isSafeInteger(day.save_count) && day.save_count >= 0)) {
        throw new NetworkError("Incomplete writing statistics response");
      }
      return value;
    },

    /** 获取卷列表 (GET /v1/content/novels/:novel_id/volumes) */
    listVolumes: async (novelId: string, limit = 100): Promise<Volume[]> => {
      const res = await this.client.request<unknown, PagedList<Volume>>({
        operationId: "content_listVolumes",
        method: "GET",
        path: "/v1/content/novels/:novel_id/volumes",
        pathParams: { novel_id: novelId },
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    /** 创建卷 (POST /v1/content/novels/:novel_id/volumes) */
    createVolume: async (novelId: string, input: CreateVolumeInput): Promise<Volume> => {
      const res = await this.client.request<CreateVolumeInput, Volume>({
        operationId: "content_createVolume",
        method: "POST",
        path: "/v1/content/novels/:novel_id/volumes",
        pathParams: { novel_id: novelId },
        body: input,
      });
      return res.data;
    },

    /** 更新卷元数据 (PUT /v1/content/volumes/:volume_id) */
    updateVolume: async (volumeId: string, input: UpdateVolumeInput, idempotencyKey?: string): Promise<Volume> => {
      const res = await this.client.request<UpdateVolumeInput, Volume>({
        operationId: "content_updateVolume",
        method: "PUT",
        path: "/v1/content/volumes/:volume_id",
        pathParams: { volume_id: volumeId },
        body: input,
        expectedRevision: input.expected_revision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 软删除卷 (DELETE /v1/content/volumes/:volume_id?expected_revision=...) */
    deleteVolume: async (volumeId: string, expectedRevision: number, idempotencyKey?: string): Promise<Volume> => {
      const res = await this.client.request<never, Volume>({
        operationId: "content_deleteVolume",
        method: "DELETE",
        path: "/v1/content/volumes/:volume_id",
        pathParams: { volume_id: volumeId },
        expectedRevision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 获取章节列表 (GET /v1/content/novels/:novel_id/chapters) */
    listChapters: async (novelId: string, limit = 100): Promise<Chapter[]> => {
      const res = await this.client.request<unknown, PagedList<Chapter>>({
        operationId: "content_listChapters",
        method: "GET",
        path: "/v1/content/novels/:novel_id/chapters",
        pathParams: { novel_id: novelId },
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    /** 创建章节 (POST /v1/content/novels/:novel_id/chapters) */
    createChapter: async (novelId: string, input: CreateChapterInput): Promise<Chapter> => {
      const res = await this.client.request<CreateChapterInput, Chapter>({
        operationId: "content_createChapter",
        method: "POST",
        path: "/v1/content/novels/:novel_id/chapters",
        pathParams: { novel_id: novelId },
        body: input,
      });
      return res.data;
    },

    /** 获取章节正文内容 (GET /v1/content/chapters/:chapter_id/body) */
    getChapterBody: async (chapterId: string): Promise<ChapterBodyResponse> => {
      const res = await this.client.request<unknown, ChapterBodyResponse>({
        operationId: "content_getChapterBody",
        method: "GET",
        path: "/v1/content/chapters/:chapter_id/body",
        pathParams: { chapter_id: chapterId },
      });
      return res.data;
    },

    /** 实时保存章节正文 (PUT /v1/content/chapters/:chapter_id/body 带 CAS 期望版本号) */
    saveChapterBody: async (chapterId: string, input: SaveBodyInput, idempotencyKey?: string): Promise<SaveBodyResponse> => {
      const res = await this.client.request<SaveBodyInput, SaveBodyResponse>({
        operationId: "content_saveBody",
        method: "PUT",
        path: "/v1/content/chapters/:chapter_id/body",
        pathParams: { chapter_id: chapterId },
        body: input,
        expectedRevision: input.expected_revision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 章节正式确认 (POST /v1/content/chapters/:chapter_id/confirm 触发跨域事实入账) */
    confirmChapter: async (chapterId: string, input: ConfirmChapterInput): Promise<ConfirmChapterResponse> => {
      const res = await this.client.request<ConfirmChapterInput, ConfirmChapterResponse>({
        operationId: "content_confirmChapter",
        method: "POST",
        path: "/v1/content/chapters/:chapter_id/confirm",
        pathParams: { chapter_id: chapterId },
        body: input,
      });
      return res.data;
    },

    /** 更新章节标题、章纲摘要、滚动摘要与故事时间锚点 (PUT /v1/content/chapters/:chapter_id) */
    updateChapter: async (chapterId: string, input: UpdateChapterInput, idempotencyKey?: string): Promise<Chapter> => {
      const res = await this.client.request<UpdateChapterInput, Chapter>({
        operationId: "content_updateChapter",
        method: "PUT",
        path: "/v1/content/chapters/:chapter_id",
        pathParams: { chapter_id: chapterId },
        body: input,
        expectedRevision: input.expected_revision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 重排作品分卷与章节顺序 (POST /v1/content/novels/:novel_id/organization/reorder) */
    reorderOrganization: async (
      novelId: string,
      input: ReorderOrganizationInput,
      idempotencyKey?: string
    ): Promise<OrganizationResponse> => {
      const res = await this.client.request<ReorderOrganizationInput, OrganizationResponse>({
        operationId: "content_reorderOrganization",
        method: "POST",
        path: "/v1/content/novels/:novel_id/organization/reorder",
        pathParams: { novel_id: novelId },
        body: input,
        idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      });
      return res.data;
    },

    /** 软删除章节 (DELETE /v1/content/chapters/:chapter_id?expected_revision=...) */
    deleteChapter: async (chapterId: string, expectedRevision: number, idempotencyKey?: string): Promise<Chapter> => {
      const res = await this.client.request<never, Chapter>({
        operationId: "content_deleteChapter",
        method: "DELETE",
        path: "/v1/content/chapters/:chapter_id",
        pathParams: { chapter_id: chapterId },
        expectedRevision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 列出章节版本历史 (GET /v1/content/chapters/:chapter_id/versions) */
    listChapterVersions: async (chapterId: string, limit = 20): Promise<ChapterVersionSummary[]> => {
      const res = await this.client.request<unknown, PagedList<ChapterVersionSummary>>({
        operationId: "content_listVersions",
        method: "GET",
        path: "/v1/content/chapters/:chapter_id/versions",
        pathParams: { chapter_id: chapterId },
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    /** 对比任意两个章节版本 Diff (GET /v1/content/chapters/:chapter_id/diff) */
    diffChapterVersions: async (chapterId: string, fromVersionId: string, toVersionId: string): Promise<ChapterDiff> => {
      const res = await this.client.request<unknown, ChapterDiff>({
        operationId: "content_diffVersions",
        method: "GET",
        path: "/v1/content/chapters/:chapter_id/diff",
        pathParams: { chapter_id: chapterId },
        query: { from_version_id: fromVersionId, to_version_id: toVersionId },
      });
      return res.data;
    },

    /** 回滚章节正文至指定历史版本 (POST /v1/content/chapters/:chapter_id/rollback) */
    rollbackChapter: async (chapterId: string, expectedRevision: number, versionId: string, idempotencyKey?: string): Promise<RollbackChapterResponse> => {
      const res = await this.client.request<{ expected_revision: number; version_id: string }, RollbackChapterResponse>({
        operationId: "content_rollbackChapter",
        method: "POST",
        path: "/v1/content/chapters/:chapter_id/rollback",
        pathParams: { chapter_id: chapterId },
        body: { expected_revision: expectedRevision, version_id: versionId },
        expectedRevision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 获取小说视觉素材列表 (GET /v1/content/novels/:novel_id/media) */
    listMedia: async (novelId: string, params?: { kind?: string; limit?: number }): Promise<MediaAsset[]> => {
      const res = await this.client.request<unknown, { items: MediaAsset[] }>({
        operationId: "content_listMedia",
        method: "GET",
        path: "/v1/content/novels/:novel_id/media",
        pathParams: { novel_id: novelId },
        query: params,
      });
      return Array.isArray(res.data?.items) ? res.data.items : [];
    },

    /** L2 RSI: extract reusable writing style preference proposals from author edits/feedback. */
    learnPreferences: async (input: LearnPreferencesInput): Promise<LearnPreferencesResponse> => {
      const res = await this.client.request<LearnPreferencesInput, LearnPreferencesResponse>({
        operationId: "agent_learnPreferences",
        method: "POST",
        path: "/v1/agents/preferences/learn",
        body: input,
      });
      return res.data;
    },

    /** 软删除小说视觉素材 (DELETE /v1/content/novels/:novel_id/media/:asset_id) */
    deleteMedia: async (novelId: string, assetId: string): Promise<void> => {
      await this.client.request<never, unknown>({
        operationId: "content_deleteMedia",
        method: "DELETE",
        path: "/v1/content/novels/:novel_id/media/:asset_id",
        pathParams: { novel_id: novelId, asset_id: assetId },
      });
    },

    /** 列出本书或作者全局知识库文档 */
    listKnowledgeDocs: async (params?: {
      novelId?: string | null;
      scope?: "all" | "novel" | "global";
      category?: string;
      pinned?: boolean;
      q?: string;
      limit?: number;
    }): Promise<KnowledgeDoc[]> => {
      const query: Record<string, string | number | boolean> = {};
      if (params?.category) query.category = params.category;
      if (params?.pinned !== undefined) query.pinned = params.pinned;
      if (params?.q) query.q = params.q;
      if (params?.limit) query.limit = params.limit;
      if (params?.novelId && params?.scope) query.scope = params.scope;
      const isNovel = Boolean(params?.novelId);
      const res = await this.client.request<unknown, { items: KnowledgeDoc[] }>({
        operationId: isNovel ? "content_listNovelKnowledge" : "content_listGlobalKnowledge",
        method: "GET",
        path: isNovel ? "/v1/content/novels/:novel_id/knowledge" : "/v1/content/knowledge",
        ...(isNovel ? { pathParams: { novel_id: params!.novelId! } } : {}),
        query,
      });
      return Array.isArray(res.data?.items) ? res.data.items : [];
    },

    /** 读取单篇知识库文档全文 */
    getKnowledgeDoc: async (docId: string): Promise<KnowledgeDoc> => {
      const res = await this.client.request<unknown, KnowledgeDoc>({
        operationId: "content_getKnowledgeDoc",
        method: "GET",
        path: "/v1/content/knowledge/:doc_id",
        pathParams: { doc_id: docId },
      });
      return res.data;
    },

    /** 创建本书或全局知识库文档 */
    createKnowledgeDoc: async (novelId: string | null, input: CreateKnowledgeDocInput): Promise<KnowledgeDoc> => {
      const isNovel = Boolean(novelId);
      const res = await this.client.request<CreateKnowledgeDocInput, KnowledgeDoc>({
        operationId: isNovel ? "content_createNovelKnowledge" : "content_createGlobalKnowledge",
        method: "POST",
        path: isNovel ? "/v1/content/novels/:novel_id/knowledge" : "/v1/content/knowledge",
        ...(isNovel ? { pathParams: { novel_id: novelId! } } : {}),
        body: { ...input, novel_id: novelId ?? null },
      });
      return res.data;
    },

    /** 更新知识库文档并触发增量重切片 (PUT /v1/content/knowledge/:doc_id) */
    updateKnowledgeDoc: async (docId: string, input: UpdateKnowledgeDocInput): Promise<KnowledgeDoc> => {
      const res = await this.client.request<UpdateKnowledgeDocInput, KnowledgeDoc>({
        operationId: "content_updateKnowledgeDoc",
        method: "PUT",
        path: "/v1/content/knowledge/:doc_id",
        pathParams: { doc_id: docId },
        body: input,
      });
      return res.data;
    },

    /** 软删除知识库文档 (DELETE /v1/content/knowledge/:doc_id?expected_revision=...) */
    deleteKnowledgeDoc: async (docId: string, expectedRevision: number): Promise<void> => {
      await this.client.request<never, unknown>({
        operationId: "content_deleteKnowledgeDoc",
        method: "DELETE",
        path: "/v1/content/knowledge/:doc_id",
        pathParams: { doc_id: docId },
        expectedRevision,
      });
    },

    /** 知识库混合检索测试 (POST /v1/content/knowledge/search) */
    searchKnowledge: async (input: {
      novel_id?: string | null;
      query: string;
      category?: string;
      pinned_only?: boolean;
      limit?: number;
    }): Promise<KnowledgeSearchResult> => {
      const res = await this.client.request<typeof input, KnowledgeSearchResult>({
        operationId: "content_searchKnowledge",
        method: "POST",
        path: "/v1/content/knowledge/search",
        body: input,
      });
      return res.data;
    },
  };

  // ==========================================
  // 2. 大纲域 (Outline Domain)
  // ==========================================
  readonly outline = {
    /** 获取作品大纲节点 (GET /v1/outline/novels/:novel_id/nodes) */
    listNodes: async (novelId: string, limit = 100): Promise<OutlineNode[]> => {
      const res = await this.client.request<unknown, PagedList<OutlineNode>>({
        operationId: "outline_listNodes",
        method: "GET",
        path: "/v1/outline/novels/:novel_id/nodes",
        pathParams: { novel_id: novelId },
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    /** 创建大纲节点 (POST /v1/outline/novels/:novel_id/nodes) */
    createNode: async (novelId: string, input: CreateOutlineNodeInput): Promise<OutlineNode> => {
      const res = await this.client.request<CreateOutlineNodeInput, OutlineNode>({
        operationId: "outline_createNode",
        method: "POST",
        path: "/v1/outline/novels/:novel_id/nodes",
        pathParams: { novel_id: novelId },
        body: input,
      });
      return res.data;
    },

    /** 更新大纲节点 (PUT /v1/outline/nodes/:node_id) */
    updateNode: async (
      nodeId: string,
      input: OutlineAPI.components["schemas"]["UpdateNode"],
      idempotencyKey?: string
    ): Promise<OutlineAPI.components["schemas"]["Node"]> => {
      const res = await this.client.request<
        OutlineAPI.components["schemas"]["UpdateNode"],
        OutlineAPI.components["schemas"]["Node"]
      >({
        operationId: "outline_updateNode",
        method: "PUT",
        path: "/v1/outline/nodes/:node_id",
        pathParams: { node_id: nodeId },
        body: input,
        expectedRevision: input.expected_revision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 删除大纲节点 (DELETE /v1/outline/nodes/:node_id?expected_revision=...) */
    deleteNode: async (
      nodeId: string,
      expectedRevision: number,
      idempotencyKey?: string
    ): Promise<OutlineAPI.components["schemas"]["Node"]> => {
      const res = await this.client.request<
        never,
        OutlineAPI.components["schemas"]["Node"]
      >({
        operationId: "outline_deleteNode",
        method: "DELETE",
        path: "/v1/outline/nodes/:node_id",
        pathParams: { node_id: nodeId },
        expectedRevision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 重排大纲节点/节拍/场景顺序 (POST /v1/outline/nodes/:node_id/reorder) */
    reorder: async (
      nodeId: string,
      input: OutlineAPI.components["schemas"]["Reorder"],
      idempotencyKey?: string
    ): Promise<OutlineAPI.components["schemas"]["OrderResult"]> => {
      const res = await this.client.request<
        OutlineAPI.components["schemas"]["Reorder"],
        OutlineAPI.components["schemas"]["OrderResult"]
      >({
        operationId: "outline_reorder",
        method: "POST",
        path: "/v1/outline/nodes/:node_id/reorder",
        pathParams: { node_id: nodeId },
        body: input,
        expectedRevision: input.expected_revision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 获取指定章节节点下节拍列表 (GET /v1/outline/novels/:novel_id/beats?node_id=...) */
    listBeats: async (novelId: string, nodeId: string, limit = 100): Promise<OutlineBeat[]> => {
      const res = await this.client.request<unknown, PagedList<OutlineBeat>>({
        operationId: "outline_listBeats",
        method: "GET",
        path: "/v1/outline/novels/:novel_id/beats",
        pathParams: { novel_id: novelId },
        query: { node_id: nodeId, limit },
      });
      return requirePagedItems(res.data);
    },

    /** 创建节拍 (POST /v1/outline/novels/:novel_id/beats) */
    createBeat: async (novelId: string, input: CreateBeatInput): Promise<OutlineBeat> => {
      const res = await this.client.request<CreateBeatInput, OutlineBeat>({
        operationId: "outline_createBeat",
        method: "POST",
        path: "/v1/outline/novels/:novel_id/beats",
        pathParams: { novel_id: novelId },
        body: input,
      });
      return res.data;
    },

    /** 更新节拍 (PUT /v1/outline/beats/:beat_id) */
    updateBeat: async (beatId: string, input: UpdateBeatInput, idempotencyKey?: string): Promise<OutlineBeat> => {
      const res = await this.client.request<UpdateBeatInput, OutlineBeat>({
        operationId: "outline_updateBeat",
        method: "PUT",
        path: "/v1/outline/beats/:beat_id",
        pathParams: { beat_id: beatId },
        body: input,
        expectedRevision: input.expected_revision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 删除节拍 (DELETE /v1/outline/beats/:beat_id?expected_revision=...) */
    deleteBeat: async (beatId: string, expectedRevision: number, idempotencyKey?: string): Promise<OutlineBeat> => {
      const res = await this.client.request<never, OutlineBeat>({
        operationId: "outline_deleteBeat",
        method: "DELETE",
        path: "/v1/outline/beats/:beat_id",
        pathParams: { beat_id: beatId },
        expectedRevision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 获取作品场景规划 (GET /v1/outline/novels/:novel_id/scenes?node_id=...) */
    listScenes: async (novelId: string, nodeId?: string, limit = 100): Promise<Scene[]> => {
      const query: Record<string, string | number> = { limit };
      if (nodeId) query.node_id = nodeId;
      const res = await this.client.request<unknown, PagedList<Scene>>({
        operationId: "outline_listScenes",
        method: "GET",
        path: "/v1/outline/novels/:novel_id/scenes",
        pathParams: { novel_id: novelId },
        query,
      });
      return requirePagedItems(res.data);
    },

    /** 创建场景 (POST /v1/outline/novels/:novel_id/scenes) */
    createScene: async (novelId: string, input: CreateSceneInput): Promise<Scene> => {
      const res = await this.client.request<CreateSceneInput, Scene>({
        operationId: "outline_createScene",
        method: "POST",
        path: "/v1/outline/novels/:novel_id/scenes",
        pathParams: { novel_id: novelId },
        body: input,
      });
      return res.data;
    },

    /** 更新场景 (PUT /v1/outline/scenes/:scene_id) */
    updateScene: async (
      sceneId: string,
      input: OutlineAPI.components["schemas"]["UpdateScene"],
      idempotencyKey?: string
    ): Promise<OutlineAPI.components["schemas"]["Scene"]> => {
      const res = await this.client.request<
        OutlineAPI.components["schemas"]["UpdateScene"],
        OutlineAPI.components["schemas"]["Scene"]
      >({
        operationId: "outline_updateScene",
        method: "PUT",
        path: "/v1/outline/scenes/:scene_id",
        pathParams: { scene_id: sceneId },
        body: input,
        expectedRevision: input.expected_revision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 删除场景 (DELETE /v1/outline/scenes/:scene_id?expected_revision=...) */
    deleteScene: async (
      sceneId: string,
      expectedRevision: number,
      idempotencyKey?: string
    ): Promise<OutlineAPI.components["schemas"]["Scene"]> => {
      const res = await this.client.request<
        never,
        OutlineAPI.components["schemas"]["Scene"]
      >({
        operationId: "outline_deleteScene",
        method: "DELETE",
        path: "/v1/outline/scenes/:scene_id",
        pathParams: { scene_id: sceneId },
        expectedRevision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 获取伏笔线索列表 (GET /v1/outline/novels/:novel_id/clues) */
    listClues: async (novelId: string, limit = 100): Promise<OutlineClue[]> => {
      const res = await this.client.request<unknown, PagedList<OutlineClue>>({
        operationId: "outline_listClues",
        method: "GET",
        path: "/v1/outline/novels/:novel_id/clues",
        pathParams: { novel_id: novelId },
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    /** 创建伏笔线索 (POST /v1/outline/novels/:novel_id/clues) */
    createClue: async (novelId: string, input: CreateClueInput): Promise<OutlineClue> => {
      const res = await this.client.request<CreateClueInput, OutlineClue>({
        operationId: "outline_createClue",
        method: "POST",
        path: "/v1/outline/novels/:novel_id/clues",
        pathParams: { novel_id: novelId },
        body: input,
      });
      return res.data;
    },

    /** 更新伏笔线索 (PUT /v1/outline/clues/:clue_id) */
    updateClue: async (clueId: string, input: UpdateClueInput, idempotencyKey?: string): Promise<OutlineClue> => {
      const res = await this.client.request<UpdateClueInput, OutlineClue>({
        operationId: "outline_updateClue",
        method: "PUT",
        path: "/v1/outline/clues/:clue_id",
        pathParams: { clue_id: clueId },
        body: input,
        expectedRevision: input.expected_revision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 推进伏笔状态 (POST /v1/outline/clues/:clue_id/transition) */
    transitionClue: async (clueId: string, input: TransitionClueInput, idempotencyKey?: string): Promise<OutlineClue> => {
      const res = await this.client.request<TransitionClueInput, OutlineClue>({
        operationId: "outline_transitionClue",
        method: "POST",
        path: "/v1/outline/clues/:clue_id/transition",
        pathParams: { clue_id: clueId },
        body: input,
        expectedRevision: input.expected_revision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 删除伏笔线索 (DELETE /v1/outline/clues/:clue_id?expected_revision=...) */
    deleteClue: async (clueId: string, expectedRevision: number, idempotencyKey?: string): Promise<OutlineClue> => {
      const res = await this.client.request<never, OutlineClue>({
        operationId: "outline_deleteClue",
        method: "DELETE",
        path: "/v1/outline/clues/:clue_id",
        pathParams: { clue_id: clueId },
        expectedRevision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 获取章节节奏与张力曲线诊断数据 (GET /v1/outline/novels/:novel_id/pacing) */
    getPacing: async (novelId: string): Promise<PacingAnalysis> => {
      const res = await this.client.request<unknown, PacingAnalysis>({
        operationId: "outline_getPacing",
        method: "GET",
        path: "/v1/outline/novels/:novel_id/pacing",
        pathParams: { novel_id: novelId },
      });
      return res.data;
    },
  };

  // ==========================================
  // 3. 设定与事实图谱域 (Worldview Domain)
  // ==========================================
  readonly worldview = {
    /** 获取角色列表 (GET /v1/worldview/novels/:novel_id/characters) */
    listCharacters: async (novelId: string, limit = 100): Promise<Character[]> => {
      const res = await this.client.request<unknown, PagedList<Character>>({
        operationId: "worldview_listCharacters",
        method: "GET",
        path: "/v1/worldview/novels/:novel_id/characters",
        pathParams: { novel_id: novelId },
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    /** 创建角色档案 (POST /v1/worldview/novels/:novel_id/characters) */
    createCharacter: async (novelId: string, input: CreateCharacterInput): Promise<Character> => {
      const res = await this.client.request<CreateCharacterInput, Character>({
        operationId: "worldview_createCharacter",
        method: "POST",
        path: "/v1/worldview/novels/:novel_id/characters",
        pathParams: { novel_id: novelId },
        body: input,
      });
      return res.data;
    },

    /** 更新角色档案与立体资料卡 (PUT /v1/worldview/characters/:character_id) */
    updateCharacter: async (characterId: string, input: UpdateCharacterInput, idempotencyKey?: string): Promise<Character> => {
      const res = await this.client.request<UpdateCharacterInput, Character>({
        operationId: "worldview_updateCharacter",
        method: "PUT",
        path: "/v1/worldview/characters/:character_id",
        pathParams: { character_id: characterId },
        body: input,
        expectedRevision: input.expected_revision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 软删除角色 (DELETE /v1/worldview/characters/:character_id?expected_revision=...) */
    deleteCharacter: async (characterId: string, expectedRevision: number, idempotencyKey?: string): Promise<Character> => {
      const res = await this.client.request<never, Character>({
        operationId: "worldview_deleteCharacter",
        method: "DELETE",
        path: "/v1/worldview/characters/:character_id",
        pathParams: { character_id: characterId },
        expectedRevision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 获取角色关系列表 (GET /v1/worldview/novels/:novel_id/relations) */
    listRelations: async (novelId: string, limit = 100): Promise<WorldRelation[]> => {
      const res = await this.client.request<unknown, PagedList<WorldRelation>>({
        operationId: "worldview_listRelations",
        method: "GET",
        path: "/v1/worldview/novels/:novel_id/relations",
        pathParams: { novel_id: novelId },
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    /** 创建角色关系边 (POST /v1/worldview/novels/:novel_id/relations) */
    createRelation: async (novelId: string, input: CreateRelationInput): Promise<WorldRelation> => {
      const res = await this.client.request<CreateRelationInput, WorldRelation>({
        operationId: "worldview_createRelation",
        method: "POST",
        path: "/v1/worldview/novels/:novel_id/relations",
        pathParams: { novel_id: novelId },
        body: input,
      });
      return res.data;
    },

    /** 更新角色关系边 (PUT /v1/worldview/relations/:relation_id) */
    updateRelation: async (relationId: string, input: UpdateRelationInput, idempotencyKey?: string): Promise<WorldRelation> => {
      const res = await this.client.request<UpdateRelationInput, WorldRelation>({
        operationId: "worldview_updateRelation",
        method: "PUT",
        path: "/v1/worldview/relations/:relation_id",
        pathParams: { relation_id: relationId },
        body: input,
        expectedRevision: input.expected_revision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 软删除关系边 (DELETE /v1/worldview/relations/:relation_id?expected_revision=...) */
    deleteRelation: async (relationId: string, expectedRevision: number, idempotencyKey?: string): Promise<WorldRelation> => {
      const res = await this.client.request<never, WorldRelation>({
        operationId: "worldview_deleteRelation",
        method: "DELETE",
        path: "/v1/worldview/relations/:relation_id",
        pathParams: { relation_id: relationId },
        expectedRevision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 获取世界观词条列表 (GET /v1/worldview/novels/:novel_id/lore) */
    listLore: async (novelId: string, limit = 100): Promise<LoreEntry[]> => {
      const res = await this.client.request<unknown, PagedList<LoreEntry>>({
        operationId: "worldview_listLore",
        method: "GET",
        path: "/v1/worldview/novels/:novel_id/lore",
        pathParams: { novel_id: novelId },
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    /** 创建世界观词条 (POST /v1/worldview/novels/:novel_id/lore) */
    createLore: async (novelId: string, input: CreateLoreInput): Promise<LoreEntry> => {
      const res = await this.client.request<CreateLoreInput, LoreEntry>({
        operationId: "worldview_createLore",
        method: "POST",
        path: "/v1/worldview/novels/:novel_id/lore",
        pathParams: { novel_id: novelId },
        body: input,
      });
      return res.data;
    },

    /** 更新世界观词条 (PUT /v1/worldview/lore/:lore_id) */
    updateLore: async (loreId: string, input: UpdateLoreInput, idempotencyKey?: string): Promise<LoreEntry> => {
      const res = await this.client.request<UpdateLoreInput, LoreEntry>({
        operationId: "worldview_updateLore",
        method: "PUT",
        path: "/v1/worldview/lore/:lore_id",
        pathParams: { lore_id: loreId },
        body: input,
        expectedRevision: input.expected_revision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 软删除世界观词条 (DELETE /v1/worldview/lore/:lore_id?expected_revision=...) */
    deleteLore: async (loreId: string, expectedRevision: number, idempotencyKey?: string): Promise<LoreEntry> => {
      const res = await this.client.request<never, LoreEntry>({
        operationId: "worldview_deleteLore",
        method: "DELETE",
        path: "/v1/worldview/lore/:lore_id",
        pathParams: { lore_id: loreId },
        expectedRevision,
        idempotencyKey,
      });
      return res.data;
    },

    /** 获取世界观当前修订版本号 */
    getWorldRevision: async (novelId: string): Promise<WorldRevisionResponse> => {
      const res = await this.client.request<unknown, WorldRevisionResponse>({
        operationId: "worldview_getWorldRevision",
        method: "GET",
        path: "/v1/worldview/novels/:novel_id/world-revision",
        pathParams: { novel_id: novelId },
      });
      return res.data;
    },

    /** 获取力导向关系知识图谱 (GET /v1/worldview/novels/:novel_id/graph) */
    getGraph: async (novelId: string): Promise<WorldviewGraph> => {
      const res = await this.client.request<unknown, WorldviewGraph>({
        operationId: "worldview_getGraph",
        method: "GET",
        path: "/v1/worldview/novels/:novel_id/graph",
        pathParams: { novel_id: novelId },
      });
      return res.data;
    },
  };

  // ==========================================
  // 4. 智能体域 (Agent Domain)
  // ==========================================
  readonly agent = {
    /** Creator-safe published workflow catalog. */
    listCatalogWorkflows: async (): Promise<CatalogWorkflow[]> => {
      const items: CatalogWorkflow[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const res = await this.client.request<unknown, PagedList<CatalogWorkflow>>({
          operationId: "agent_listCatalogWorkflows",
          method: "GET",
          path: "/v1/agents/catalog/workflows",
          query: { limit: 100, cursor },
        });
        const page = res.data;
        if (!page || !Array.isArray(page.items) || typeof page.has_more !== "boolean" || (page.has_more && !page.next_cursor)) {
          throw new Error("Invalid workflow catalog response");
        }
        items.push(...page.items);
        cursor = page.has_more ? page.next_cursor || undefined : undefined;
        if (cursor && seen.has(cursor)) throw new NetworkError("Catalog cursor repeated");
        if (cursor) seen.add(cursor);
      } while (cursor);
      return items;
    },

    /** Creator-safe published definition catalog. */
    listCatalogDefinitions: async (): Promise<CatalogDefinition[]> => {
      const items: CatalogDefinition[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const res = await this.client.request<unknown, PagedList<CatalogDefinition>>({
          operationId: "agent_listCatalogDefinitions",
          method: "GET",
          path: "/v1/agents/catalog/definitions",
          query: { limit: 100, cursor },
        });
        const page = res.data;
        if (!page || !Array.isArray(page.items) || typeof page.has_more !== "boolean" || (page.has_more && !page.next_cursor)) {
          throw new Error("Invalid definition catalog response");
        }
        items.push(...page.items);
        cursor = page.has_more ? page.next_cursor || undefined : undefined;
        if (cursor && seen.has(cursor)) throw new NetworkError("Catalog cursor repeated");
        if (cursor) seen.add(cursor);
      } while (cursor);
      return items;
    },

    /** List creator's full preference bundle (per-agent + global/novel workspace preferences). */
    listPreferencesBundle: async (novelId?: string): Promise<CreatorPreferencesBundle> => {
      const res = await this.client.request<unknown, CreatorPreferencesBundle>({
        operationId: "agent_listPreferences",
        method: "GET",
        path: "/v1/agents/preferences",
        query: novelId ? { novel_id: novelId } : undefined,
      });
      return {
        novel_id: res.data?.novel_id,
        items: Array.isArray(res.data?.items) ? res.data.items : [],
        workspace: res.data?.workspace,
        effective_items: Array.isArray(res.data?.effective_items) ? res.data.effective_items : undefined,
        effective_workspace: res.data?.effective_workspace,
      };
    },

    /** Persist creator's full preference bundle (per-agent + optional workspace/novel scope). */
    savePreferencesBundle: async (
      input: {
        novel_id?: string;
        items: CreatorAgentPreference[];
        workspace?: CreatorWorkspacePreferences;
      },
      idempotencyKey?: string
    ): Promise<CreatorPreferencesBundle> => {
      const res = await this.client.request<typeof input, CreatorPreferencesBundle>({
        operationId: "agent_savePreferences",
        method: "PUT",
        path: "/v1/agents/preferences",
        body: input,
        idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      });
      return {
        novel_id: res.data?.novel_id,
        items: Array.isArray(res.data?.items) ? res.data.items : [],
        workspace: res.data?.workspace,
        effective_items: Array.isArray(res.data?.effective_items) ? res.data.effective_items : undefined,
        effective_workspace: res.data?.effective_workspace,
      };
    },

    /** List creator's saved per-agent default model and thinking preferences. */
    listPreferences: async (novelId?: string): Promise<CreatorAgentPreference[]> => {
      const res = await this.client.request<unknown, CreatorPreferencesBundle>({
        operationId: "agent_listPreferences",
        method: "GET",
        path: "/v1/agents/preferences",
        query: novelId ? { novel_id: novelId } : undefined,
      });
      return Array.isArray(res.data?.effective_items)
        ? res.data.effective_items
        : Array.isArray(res.data?.items)
          ? res.data.items
          : [];
    },

    /** Persist creator's per-agent default model and thinking preferences. */
    savePreferences: async (items: CreatorAgentPreference[], idempotencyKey?: string): Promise<CreatorAgentPreference[]> => {
      const res = await this.client.request<{ items: CreatorAgentPreference[] }, CreatorPreferencesBundle>({
        operationId: "agent_savePreferences",
        method: "PUT",
        path: "/v1/agents/preferences",
        body: { items },
        idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      });
      return Array.isArray(res.data?.items) ? res.data.items : [];
    },

    /** L2 RSI: extract reusable writing style preference proposals from author edits/feedback. */
    learnPreferences: async (input: LearnPreferencesInput): Promise<LearnPreferencesResponse> => {
      const res = await this.client.request<LearnPreferencesInput, LearnPreferencesResponse>({
        operationId: "agent_learnPreferences",
        method: "POST",
        path: "/v1/agents/preferences/learn",
        body: input,
      });
      return res.data;
    },

    listCatalogTaskPolicies: async (): Promise<CatalogTaskPolicy[]> => {
      const items: CatalogTaskPolicy[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const { data } = await this.client.request<unknown, PagedList<CatalogTaskPolicy>>({ operationId: "agent_catalog_task_policies", method: "GET", path: "/v1/agents/catalog/task-policies", query: { limit: 100, cursor } });
        if (!data || !Array.isArray(data.items) || typeof data.has_more !== "boolean" ||
            !data.items.every(item => item && typeof item.policy_version_id === "string" && typeof item.task_key === "string" && Array.isArray(item.task_kinds) && item.budget)) throw new NetworkError("Incomplete task policy catalog");
        items.push(...data.items);
        cursor = data.has_more ? data.next_cursor || undefined : undefined;
        if (data.has_more && (!cursor || seen.has(cursor))) throw new NetworkError("Invalid task policy cursor");
        if (cursor) seen.add(cursor);
      } while (cursor);
      return items;
    },

    listRuns: async (cursor?: string): Promise<PagedList<AgentRunSummary>> => {
      const { data } = await this.client.request<unknown, PagedList<AgentRunSummary>>({ operationId: "agent_list_runs", method: "GET", path: "/v1/agents/runs", query: { limit: 100, cursor } });
      if (!data || !Array.isArray(data.items) || typeof data.has_more !== "boolean") throw new NetworkError("Incomplete run history");
      return data;
    },

    getQuestion: async (runId: string, questionId: string): Promise<AgentQuestion> => {
      const { data } = await this.client.request<unknown, AgentQuestion>({ operationId: "agent_get_run_question", method: "GET", path: "/v1/agents/runs/:run_id/questions/:question_id", pathParams: { run_id: runId, question_id: questionId } });
      return requireQuestion(data, runId, questionId);
    },

    answerQuestion: async (runId: string, questionId: string, input: AnswerQuestionInput, idempotencyKey: string): Promise<AgentQuestion> => {
      const { data } = await this.client.request<AnswerQuestionInput, AgentQuestion>({ operationId: "agent_answer_run_question", method: "POST", path: "/v1/agents/runs/:run_id/questions/:question_id/answer", pathParams: { run_id: runId, question_id: questionId }, body: input, idempotencyKey });
      const question = requireQuestion(data, runId, questionId);
      if (question.status !== "answered") throw new NetworkError("Incomplete answer acknowledgement");
      return question;
    },

    listApprovals: async (): Promise<AgentApproval[]> => {
      const items: AgentApproval[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const { data } = await this.client.request<unknown, PagedList<AgentApproval>>({ operationId: "agent_list_approvals", method: "GET", path: "/v1/agents/approvals", query: { limit: 100, cursor } });
        if (!data || !Array.isArray(data.items) || typeof data.has_more !== "boolean") throw new NetworkError("Incomplete approvals page");
        items.push(...data.items.map(item => requireApproval(item)));
        cursor = data.has_more ? data.next_cursor ?? undefined : undefined;
        if (data.has_more && (!cursor || seen.has(cursor))) throw new NetworkError("Invalid approvals cursor");
        if (cursor) seen.add(cursor);
      } while (cursor);
      return items;
    },
    getApproval: async (id: string): Promise<AgentApproval> => {
      const { data } = await this.client.request<unknown, AgentApproval>({ operationId: "agent_get_approval", method: "GET", path: "/v1/agents/approvals/:approval_id", pathParams: { approval_id: id } });
      return requireApproval(data, id);
    },
    decideApproval: async (id: string, decision: "approve" | "reject", input: ApprovalDecisionInput, idempotencyKey: string): Promise<AgentApproval> => {
      const { data } = await this.client.request<ApprovalDecisionInput, AgentApproval>({ operationId: `agent_${decision}_approval`, method: "POST", path: `/v1/agents/approvals/:approval_id/${decision}`, pathParams: { approval_id: id }, body: input, idempotencyKey });
      const approval = requireApproval(data, id);
      if (approval.status !== (decision === "approve" ? "consumed" : "rejected")) throw new NetworkError("Incomplete approval acknowledgement");
      return approval;
    },

    /** 启动智能体运行任务 (POST /v1/agents/runs) */
    createRun: async (input: CreateRunInput, idempotencyKey?: string): Promise<AgentRun> => {
      const res = await this.client.request<CreateRunInput, AgentRun>({
        operationId: "agent_createRun",
        method: "POST",
        path: "/v1/agents/runs",
        body: input,
        idempotencyKey,
      });
      return requireRun(res.data);
    },

    cancelRun: async (runId: string, input: CancelRunInput, idempotencyKey?: string): Promise<AgentRun> => {
      const res = await this.client.request<CancelRunInput, AgentRun>({
        operationId: "agent_cancel_run",
        method: "POST",
        path: "/v1/agents/runs/:run_id/cancel",
        pathParams: { run_id: runId },
        body: input,
        idempotencyKey,
      });
      return requireRun(res.data, runId);
    },

    /** 获取指定运行详情 (GET /v1/agents/runs/:run_id) */
    getRun: async (runId: string): Promise<AgentRun> => {
      const res = await this.client.request<unknown, AgentRun>({
        operationId: "agent_getRun",
        method: "GET",
        path: "/v1/agents/runs/:run_id",
        pathParams: { run_id: runId },
      });
      return requireRun(res.data, runId);
    },

    /** 获取运行生成的产物列表 (GET /v1/agents/runs/:run_id/artifacts) */
    listArtifacts: async (runId: string): Promise<ArtifactView[]> => {
      const res = await this.client.request<unknown, PagedList<ArtifactView>>({
        operationId: "agent_listArtifacts",
        method: "GET",
        path: "/v1/agents/runs/:run_id/artifacts",
        pathParams: { run_id: runId },
      });
      return requirePagedItems(res.data);
    },

    /** 获取 SSE 事件流 URL */
    getRunEventsUrl: (runId: string): string => {
      return `/v1/agents/runs/${runId}/events`;
    },
  };

  // ==========================================
  // 5. 模型网关域 (LLM Domain)
  // ==========================================
  readonly llm = {
    /** 获取在册可用模型列表 (GET /v1/llm/models) */
    listModels: async (params?: { limit?: number; cursor?: string }): Promise<LlmModel[]> => {
      const res = await this.client.request<unknown, PagedList<LlmModel>>({
        operationId: "llm_list_models",
        method: "GET",
        path: "/v1/llm/models",
        query: params,
      });
      return requirePagedItems(res.data);
    },

    /** 调用管理端在册生图模型生成封面或立绘 (POST /v1/llm/images/generations) */
    generateImage: async (input: LlmImageGenerationInput, idempotencyKey?: string): Promise<LlmImageGenerationResponse> => {
      const res = await this.client.request<LlmImageGenerationInput, LlmImageGenerationResponse>({
        operationId: "llm_generateImage",
        method: "POST",
        path: "/v1/llm/images/generations",
        body: input,
        idempotencyKey,
      });
      return res.data;
    },
  };

  // ==========================================
  // 6. 合规审查与质检域 (Compliance Domain)
  // ==========================================
  readonly compliance = {
    /** 提交章节快速扫描 (POST /v1/compliance/scans) */
    scan: async (input: CreateScanInput): Promise<ComplianceReport> => {
      const res = await this.client.request<CreateScanInput, ComplianceReport>({
        operationId: "compliance_scan",
        method: "POST",
        path: "/v1/compliance/scans",
        body: input,
      });
      return res.data;
    },

    /** 获取扫描报告详情 (GET /v1/compliance/reports/:report_id) */
    getReport: async (reportId: string): Promise<ComplianceReport> => {
      const res = await this.client.request<unknown, ComplianceReport>({
        operationId: "compliance_get_report",
        method: "GET",
        path: "/v1/compliance/reports/:report_id",
        pathParams: { report_id: reportId },
      });
      return res.data;
    },

    /** 获取报告问题列表 (GET /v1/compliance/reports/:report_id/issues) */
    listIssues: async (reportId: string, params?: { limit?: number; cursor?: string; severity?: string }): Promise<ComplianceIssue[]> => {
      const res = await this.client.request<unknown, PagedList<ComplianceIssue>>({
        operationId: "compliance_list_issues",
        method: "GET",
        path: "/v1/compliance/reports/:report_id/issues",
        pathParams: { report_id: reportId },
        query: params,
      });
      return requirePagedItems(res.data);
    },

    /** 忽略问题 (POST /v1/compliance/reports/:report_id/issues/:issue_id/ignore) */
    ignoreIssue: async (reportId: string, issueId: string, reason?: string): Promise<ComplianceIssue> => {
      const res = await this.client.request<{ reason: string }, ComplianceIssue>({
        operationId: "compliance_ignore_issue",
        method: "POST",
        path: "/v1/compliance/reports/:report_id/issues/:issue_id/ignore",
        pathParams: { report_id: reportId, issue_id: issueId },
        body: { reason: reason || "Author ignored" },
      });
      return res.data;
    },
  };

  // ==========================================
  // 7. 灵感与拆书分析域 (Inspiration Domain)
  // ==========================================
  readonly inspiration = {
    listAssets: async (limit = 50): Promise<InspirationAsset[]> => {
      const res = await this.client.request<unknown, PagedList<InspirationAsset>>({
        operationId: "inspiration_listAssets",
        method: "GET",
        path: "/v1/inspiration/assets",
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    createAsset: async (input: CreateInspirationAssetInput, idempotencyKey?: string): Promise<InspirationAsset> => {
      const res = await this.client.request<CreateInspirationAssetInput, InspirationAsset>({
        operationId: "inspiration_createAsset",
        method: "POST",
        path: "/v1/inspiration/assets",
        body: input,
        idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      });
      return res.data;
    },

    deleteAsset: async (assetId: string, expectedRevision: number): Promise<void> => {
      await this.client.request<never, unknown>({
        operationId: "inspiration_deleteAsset",
        method: "DELETE",
        path: "/v1/inspiration/assets/:asset_id",
        pathParams: { asset_id: assetId },
        expectedRevision,
      });
    },

    listAnalyses: async (limit = 50): Promise<InspirationAnalysis[]> => {
      const res = await this.client.request<unknown, PagedList<InspirationAnalysis>>({
        operationId: "inspiration_listAnalyses",
        method: "GET",
        path: "/v1/inspiration/analyses",
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    createAnalysis: async (
      input: CreateInspirationAnalysisInput,
      idempotencyKey?: string
    ): Promise<InspirationAnalysis> => {
      const res = await this.client.request<CreateInspirationAnalysisInput, InspirationAnalysis>({
        operationId: "inspiration_createAnalysis",
        method: "POST",
        path: "/v1/inspiration/analyses",
        body: input,
        idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      });
      return res.data;
    },

    getAnalysisReport: async (analysisId: string): Promise<InspirationReport> => {
      const res = await this.client.request<unknown, InspirationReport>({
        operationId: "inspiration_getReport",
        method: "GET",
        path: "/v1/inspiration/analyses/:analysis_id/report",
        pathParams: { analysis_id: analysisId },
      });
      return res.data;
    },

    listStyles: async (limit = 50): Promise<InspirationStyle[]> => {
      const res = await this.client.request<unknown, PagedList<InspirationStyle>>({
        operationId: "inspiration_listStyles",
        method: "GET",
        path: "/v1/inspiration/styles",
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    createStyle: async (input: CreateInspirationStyleInput, idempotencyKey?: string): Promise<InspirationStyle> => {
      const res = await this.client.request<CreateInspirationStyleInput, InspirationStyle>({
        operationId: "inspiration_createStyle",
        method: "POST",
        path: "/v1/inspiration/styles",
        body: input,
        idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      });
      return res.data;
    },

    listCards: async (limit = 50): Promise<InspirationCard[]> => {
      const res = await this.client.request<unknown, PagedList<InspirationCard>>({
        operationId: "inspiration_listCards",
        method: "GET",
        path: "/v1/inspiration/cards",
        query: { limit },
      });
      return requirePagedItems(res.data);
    },

    createCard: async (input: CreateInspirationCardInput, idempotencyKey?: string): Promise<InspirationCard> => {
      const res = await this.client.request<CreateInspirationCardInput, InspirationCard>({
        operationId: "inspiration_createCard",
        method: "POST",
        path: "/v1/inspiration/cards",
        body: input,
        idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      });
      return res.data;
    },

    setCardState: async (
      cardId: string,
      input: { expected_revision: number; state: "suggested" | "archived" },
      idempotencyKey?: string
    ): Promise<InspirationCard> => {
      const res = await this.client.request<typeof input, InspirationCard>({
        operationId: "inspiration_setCardState",
        method: "POST",
        path: "/v1/inspiration/cards/:card_id/state",
        pathParams: { card_id: cardId },
        body: input,
        idempotencyKey: idempotencyKey ?? crypto.randomUUID(),
      });
      return res.data;
    },
  };

  // ==========================================
  // 8. 平台文件服务 (Files)
  // ==========================================
  readonly files = {
    downloadBlob: async (fileId: string, signal?: AbortSignal): Promise<DownloadResult> => {
      return this.client.download({
        operationId: "platform_downloadFile",
        path: "/v1/platform/files/:file_id/download",
        pathParams: { file_id: fileId },
        signal,
      });
    },

    uploadChunked: async (
      file: File,
      purpose: "import" | "inspiration_source" | "avatar",
      options?: {
        novelId?: string;
        chunkSize?: number;
        onProgress?: (percent: number) => void;
        signal?: AbortSignal;
      }
    ): Promise<{ id: string; filename: string; size_bytes: number; media_type: string }> => {
      const requestedChunkSize = options?.chunkSize ?? 1024 * 1024;
      const clampedChunkSize = Math.min(Math.max(requestedChunkSize, 64 * 1024), 16 * 1024 * 1024);
      options?.onProgress?.(0);

      const sessionRes = await this.client.request<
        {
          filename: string;
          media_type: string;
          purpose: "import" | "inspiration_source" | "avatar";
          novel_id?: string;
          total_bytes: number;
          chunk_size?: number;
        },
        {
          upload_id: string;
          chunk_size: number;
          status: string;
          parts?: Array<{ part_number: number }>;
        }
      >({
        operationId: "platform_initiateUpload",
        method: "POST",
        path: "/v1/platform/files/uploads",
        body: {
          filename: file.name,
          media_type: file.type || "application/octet-stream",
          purpose,
          novel_id: options?.novelId,
          total_bytes: file.size,
          chunk_size: clampedChunkSize,
        },
        signal: options?.signal,
        idempotencyKey: generateUUID(),
      });

      const session = sessionRes.data;
      const chunkSize = session.chunk_size > 0 ? session.chunk_size : clampedChunkSize;
      const totalParts = Math.max(1, Math.ceil(file.size / chunkSize));
      const completedSet = new Set((session.parts ?? []).map((p) => p.part_number));

      for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
        if (!completedSet.has(partNumber)) {
          const start = (partNumber - 1) * chunkSize;
          const end = Math.min(start + chunkSize, file.size);
          const chunk = file.slice(start, end);
          await this.client.uploadBinary<unknown>(
            `/v1/platform/files/uploads/${encodeURIComponent(session.upload_id)}/parts/${partNumber}`,
            chunk,
            {
              method: "PUT",
              contentType: "application/octet-stream",
              signal: options?.signal,
            }
          );
        }
        options?.onProgress?.(Math.min(95, Math.round((partNumber / totalParts) * 95)));
      }

      const completeRes = await this.client.request<
        Record<string, never>,
        { id: string; filename: string; size_bytes: number; media_type: string }
      >({
        operationId: "platform_completeUpload",
        method: "POST",
        path: "/v1/platform/files/uploads/:upload_id/complete",
        pathParams: { upload_id: session.upload_id },
        body: {},
        signal: options?.signal,
        idempotencyKey: generateUUID(),
      });

      options?.onProgress?.(100);
      return completeRes.data;
    },
  };
}

/** 创建单例 API SDK (在 Vite HMR 下复用 globalThis 单例) */
const DEFAULT_CREATOR_SDK_KEY = "__inkloreDefaultCreatorSDK";

export function getApiSDK(client?: ApiClient, session?: AuthSession): ApiSDK {
  if (client) {
    return new ApiSDK(client, session);
  }
  const g = globalThis as Record<string, unknown>;
  let defaultSDK = g[DEFAULT_CREATOR_SDK_KEY] as ApiSDK | undefined;
  if (!defaultSDK) {
    const defaultSession = getOrCreateSharedSession("creator", "");
    const defaultClient = new ApiClient({
      baseUrl: "",
      session: defaultSession,
    });
    defaultSDK = new ApiSDK(defaultClient, defaultSession);
    g[DEFAULT_CREATOR_SDK_KEY] = defaultSDK;
  }
  return defaultSDK;
}
