/**
 * @inklore/contracts - 七大业务域实体模型与操作载荷契约
 * 严格对齐 docs/system-design/api/*.json 与后端 OpenAPI 3.1.0 规范
 */

import { UUID, Revision, Timestamp } from "./types";

// ==========================================
// 1. 内容域 (Content Domain)
// ==========================================
export interface Novel {
  id: string;
  tenant_id?: string;
  owner_id?: string;
  title: string;
  summary: string;
  category: string;
  status: "active" | "archived" | "deleted";
  previous_status?: "active" | "archived" | null;
  target_words: number;
  target_completion_date: string | null;
  word_count: number;
  logline?: string;
  tags?: string[];
  tone?: string;
  narrative_pov?: string;
  target_audience?: string;
  cover_file_id?: string | null;
  cover_prompt?: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface CreateNovelInput {
  title: string;
  summary?: string;
  category?: string;
  target_words?: number;
  target_completion_date?: string | null;
  logline?: string;
  tags?: string[];
  tone?: string;
  narrative_pov?: string;
  target_audience?: string;
  cover_file_id?: string | null;
  cover_prompt?: string;
}

export interface UpdateNovelInput {
  expected_revision: number;
  title: string;
  summary: string;
  category: string;
  target_words: number;
  target_completion_date: string | null;
  logline?: string;
  tags?: string[];
  tone?: string;
  narrative_pov?: string;
  target_audience?: string;
  cover_file_id?: string | null;
  cover_prompt?: string;
}

export interface WritingStatistics {
  novel_id: string;
  from: string;
  to: string;
  current_word_count: number;
  days: Array<{
    date: string;
    added_words: number;
    removed_words: number;
    net_words: number;
    save_count: number;
    timezone: "Asia/Shanghai";
  }>;
}

export interface Volume {
  id: string;
  novel_id: string;
  title: string;
  summary?: string;
  order_index: number;
  position?: number;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface CreateVolumeInput {
  title: string;
  summary: string;
}

export interface UpdateVolumeInput {
  expected_revision: number;
  title: string;
  summary: string;
}

export interface Chapter {
  id: string;
  novel_id: string;
  volume_id: string | null;
  title: string;
  order_index: number;
  position?: number;
  word_count: number;
  status?: string;
  confirmed_version: number;
  confirmed_version_id?: string | null;
  current_version_id?: string;
  outline_summary?: string;
  chapter_summary?: string;
  story_time?: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface UpdateChapterInput {
  expected_revision: number;
  title: string;
  outline_summary?: string;
  chapter_summary?: string;
  story_time?: string;
}

export interface ChapterVersionSummary {
  id: string;
  chapter_id: string;
  novel_id: string;
  chapter_revision: number;
  title: string;
  content_hash: string;
  word_count: number;
  source: string;
  actor_id?: string | null;
  restored_from_version_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChapterDiffHunk {
  kind: string;
  old_start: number;
  old_length: number;
  new_start: number;
  new_length: number;
  text: string;
}

export interface ChapterDiff {
  from_version_id: string;
  to_version_id: string;
  offset_unit: string;
  hunks: ChapterDiffHunk[];
  coarse: boolean;
}

export interface MediaAsset {
  id: string;
  novel_id: string;
  chapter_id: string | null;
  entity_id: string | null;
  kind: "cover" | "illustration" | "character_portrait" | "scene_art" | string;
  file_id: string;
  prompt: string;
  caption: string;
  model_used: string;
  created_at: string;
  updated_at: string;
}

export type KnowledgeCategory = "style_bible" | "research" | "world_doc" | "glossary" | "web_note";

export interface KnowledgeDoc {
  id: string;
  novel_id: string | null;
  category: KnowledgeCategory | string;
  title: string;
  content: string;
  source_url: string;
  file_id: string | null;
  tags: string[];
  pinned: boolean;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface CreateKnowledgeDocInput {
  novel_id?: string | null;
  category: string;
  title: string;
  content: string;
  source_url?: string;
  file_id?: string | null;
  tags?: string[];
  pinned?: boolean;
}

export interface UpdateKnowledgeDocInput {
  expected_revision: number;
  category: string;
  title: string;
  content: string;
  source_url?: string;
  tags?: string[];
  pinned?: boolean;
}

export interface KnowledgeSearchHit {
  doc_id: string;
  novel_id: string | null;
  category: string;
  title: string;
  pinned: boolean;
  chunk_index: number;
  snippet: string;
  score: number;
  source: string;
}

export interface KnowledgeSearchResult {
  query: string;
  mode: string;
  hits: KnowledgeSearchHit[];
}

export interface CreateChapterInput {
  volume_id: string;
  title: string;
  outline_summary?: string;
  chapter_summary?: string;
  story_time?: string;
}

export interface ChapterBody {
  chapter: Chapter;
  body: string;
}

export interface SaveBodyInput {
  body: string;
  expected_revision: number;
}

export interface RollbackChapterResponse {
  chapter: Chapter;
  body: string;
}

export interface ReorderChapterPlacement {
  chapter_id: string;
  volume_id: string;
  position: number;
}

export interface ReorderOrganizationInput {
  expected_revision: number;
  volume_ids: string[];
  chapters: ReorderChapterPlacement[];
}

export interface OrganizationResponse {
  novel_revision: number;
  volumes: Volume[];
  chapters: Chapter[];
}

export interface CreateImportInput {
  expected_revision: number;
  file_id: string;
  format: "txt" | "md";
}

export interface ImportItem {
  id: string;
  job_id: string;
  novel_id: string;
  title: string;
  position: number;
  word_count: number;
  selected: boolean;
  chapter_id?: string | null;
}

export interface CommitImportInput {
  expected_revision: number;
  expected_novel_revision: number;
  volume_id: string;
  selected_item_ids: string[];
}

export interface CopyNovelInput {
  expected_revision: number;
  title: string;
  include_planning: boolean;
  include_worldview: boolean;
}

export type ChapterBodyResponse = ChapterBody;
export type SaveBodyResponse = ChapterBody;

export interface FactProposalValue {
  kind: "text" | "number" | "boolean" | "entity";
  text_value?: string;
  number_value?: number;
  boolean_value?: boolean;
  entity_id?: string;
}

export interface FactProposal {
  subject_id: string;
  predicate: "life_status" | "realm_rank" | "item_status" | "location" | "relationship" | "custom" | string;
  fact_key: string;
  value?: FactProposalValue | null;
  action: "assert" | "supersede" | "retract";
  target_event_id?: string | null;
  resolution: "none" | "correction" | "retcon";
  reason?: string | null;
}

export interface ConfirmChapterInput {
  expected_revision: number;
  expected_world_revision: number;
  fact_proposals?: FactProposal[];
}

export interface ConfirmChapterResponse {
  chapter: Chapter;
  world_revision: number;
  event_ids: string[];
}

// ==========================================
// 2. 大纲域 (Outline Domain)
// ==========================================
export interface OutlineNode {
  id: string;
  novel_id: string;
  parent_id?: string | null;
  target_id?: string;
  title: string;
  synopsis?: string;
  summary?: string;
  level: "novel" | "master" | "volume" | "chapter";
  order_index?: number;
  position?: number;
  status?: "draft" | "ready" | "archived";
  revision: number;
  created_at: string;
  updated_at?: string;
}

export interface CreateOutlineNodeInput {
  parent_id?: string | null;
  target_id?: string;
  title: string;
  synopsis?: string;
  summary?: string;
  level: "novel" | "master" | "volume" | "chapter";
  order_index?: number;
}

export type OutlineBeatType = "setup" | "conflict" | "turn" | "climax" | "resolution";
export type OutlineHookType = "none" | "danger" | "revelation" | "emotion";

export interface OutlineBeat {
  id: string;
  novel_id: string;
  node_id: string;
  title: string;
  description: string;
  beat_type: OutlineBeatType | string;
  hook_type: OutlineHookType | string;
  tension: number;
  expected_words: number;
  position: number;
  status: "planned" | "written" | string;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface CreateBeatInput {
  node_id: string;
  title: string;
  description: string;
  beat_type: OutlineBeatType;
  hook_type: OutlineHookType;
  tension: number;
  expected_words: number;
}

export interface UpdateBeatInput extends CreateBeatInput {
  expected_revision: number;
  status: "planned" | "written";
}

export type OutlineClueStatus =
  | "planned"
  | "planted"
  | "developing"
  | "revealed"
  | "closed"
  | "abandoned";

export interface OutlineClue {
  id: string;
  novel_id: string;
  title: string;
  description: string;
  status: OutlineClueStatus | string;
  planted_node_id: string | null;
  planned_reveal_node_id: string | null;
  last_node_id: string | null;
  reason: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface CreateClueInput {
  title: string;
  description: string;
  planned_reveal_node_id: string | null;
}

export interface UpdateClueInput {
  expected_revision: number;
  title: string;
  description: string;
  planned_reveal_node_id: string | null;
}

export interface TransitionClueInput {
  expected_revision: number;
  to_status: Exclude<OutlineClueStatus, "planned">;
  node_id: string | null;
  reason: string | null;
}

export interface Scene {
  id: string;
  novel_id: string;
  chapter_id: string;
  node_id?: string;
  title: string;
  summary: string;
  pov_entity_id?: string | null;
  location_entity_id?: string | null;
  order_index?: number;
  position?: number;
  status?: "planned" | "written";
  word_count?: number;
  beats?: string;
  revision?: number;
  source_revision?: number | null;
  source_hash?: string | null;
  start_offset?: number | null;
  end_offset?: number | null;
  created_at: string;
  updated_at?: string;
}

export interface CreateSceneInput {
  chapter_id?: string;
  node_id?: string;
  title: string;
  summary?: string;
  pov_entity_id?: string | null;
  location_entity_id?: string | null;
  order_index?: number;
  beats?: string;
  source_revision?: number | null;
  source_hash?: string | null;
  start_offset?: number | null;
  end_offset?: number | null;
}

export interface PacingPoint {
  node_id: string;
  chapter_id: string;
  ordinal: number;
  tension: number | null;
  beat_count: number;
}

export interface PacingWarning {
  code: string;
  node_ids: string[];
  clue_id: string | null;
}

export interface PacingAnalysis {
  points: PacingPoint[];
  warnings: PacingWarning[];
  outline_revision: number;
  warnings_truncated?: boolean;
}

// ==========================================
// 3. 设定与事实图谱域 (Worldview Domain)
// ==========================================
export interface CharacterProfile {
  appearance?: string;
  personality?: string;
  speech_style?: string;
  catchphrase?: string;
  motivation?: string;
  flaw?: string;
  secret?: string;
  abilities?: string;
  faction?: string;
  [key: string]: unknown;
}

export interface Character {
  id: string;
  novel_id: string;
  name: string;
  role_type: "protagonist" | "antagonist" | "supporting" | "cameo" | string;
  gender?: string;
  goals?: string[];
  summary?: string;
  description?: string;
  aliases?: string[];
  life_status?: string;
  realm_rank?: number;
  status?: string;
  portrait_file_id?: string | null;
  profile?: CharacterProfile;
  avatar_url?: string;
  revision: number;
}

export interface CreateCharacterInput {
  name: string;
  role_type: "protagonist" | "antagonist" | "supporting" | "cameo" | string;
  gender?: string;
  goals?: string[];
  summary?: string;
  description?: string;
  aliases?: string[];
  portrait_file_id?: string | null;
  profile?: CharacterProfile;
}

export interface UpdateCharacterInput {
  expected_revision: number;
  name: string;
  description: string;
  aliases: string[];
  role_type: string;
  status: string;
  portrait_file_id?: string | null;
  profile?: CharacterProfile;
}

export type LoreCategory = "faction" | "place" | "system" | "item" | "history" | "other";

export interface LoreEntry {
  id: string;
  novel_id: string;
  category: LoreCategory | "power_system" | "geography" | string;
  title: string;
  content?: string;
  description?: string;
  status?: string;
  portrait_file_id?: string | null;
  profile?: Record<string, unknown>;
  revision: number;
  created_at?: string;
  updated_at?: string;
}

export interface CreateLoreInput {
  title: string;
  description: string;
  category: LoreCategory;
  portrait_file_id?: string | null;
  profile?: Record<string, unknown>;
}

export interface UpdateLoreInput {
  expected_revision: number;
  title: string;
  description: string;
  category: LoreCategory;
  status: "active" | "archived";
  portrait_file_id?: string | null;
  profile?: Record<string, unknown>;
}

export interface WorldRelation {
  id: string;
  novel_id: string;
  subject_id: string;
  predicate: string;
  object_id: string;
  description: string;
  weight: number;
  status: string;
  revision: number;
  created_at?: string;
  updated_at?: string;
}

export interface CreateRelationInput {
  subject_id: string;
  predicate: string;
  object_id: string;
  description: string;
  weight: number;
}

export interface UpdateRelationInput {
  expected_revision: number;
  subject_id: string;
  predicate: string;
  object_id: string;
  description: string;
  weight: number;
  status: string;
}

export interface GraphNode {
  id: string;
  kind?: "character" | "lore";
  name?: string;
  label?: string;
  type?: string;
  status?: "active" | "archived";
  color?: string;
}

export interface GraphEdge {
  id?: string;
  source?: string;
  target?: string;
  label?: string;
  subject_id?: string;
  object_id?: string;
  predicate?: string;
  weight?: number;
}

export interface WorldviewGraph {
  novel_id?: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated?: boolean;
  world_revision?: number;
}

export interface WorldRevisionResponse {
  revision: number;
}

// ==========================================
// 4. 智能体与工作流域 (Agent Domain)
// ==========================================
export type AgentApprovalMode = "decision_auto" | "yolo" | "high_risk_only" | "review_all";

export interface AgentRunNode {
  id: string;
  node_key?: string;
  role: string;
  parent_node_id?: string | null;
  definition_key?: string;
  model_id?: string | null;
  model_used?: string | null;
  thinking_enabled?: boolean | null;
  reasoning_effort?: string;
  service_tier?: string;
  input_bindings?: Array<{ target_parameter: string; source_node: string; source_pointer: string }>;
  input_tokens?: number;
  output_tokens?: number;
  cost_micros?: number;
  rsi_rounds?: number;
  rsi_scores?: unknown[];
  status: string;
}

export interface AgentRun {
  id: string;
  revision: number;
  workflow_id?: string;
  resource: AgentResourceRef | null;
  policy_version_id: string;
  approval_mode?: AgentApprovalMode;
  pending_questions: AgentQuestion[];
  answered_questions?: AgentAnsweredQuestion[];
  nodes?: AgentRunNode[];
  status: "queued" | "pending" | "running" | "waiting_approval" | "waiting_clarification" | "cancelling" | "succeeded" | "completed" | "failed" | "cancelled";
  instruction?: string;
  prompt?: string;
  context_assembly?: Record<string, unknown>;
  output?: string;
  created_at: string;
  finished_at?: string;
  error_code?: string;
  terminal_reason?: string;
}

export interface AgentResourceSelection {
  start_offset: number;
  end_offset: number;
  source_hash: string;
}

export interface AgentResourceRef {
  resource_id: string;
  resource_type: string;
  source_revision: number;
  novel_id?: string;
  source_hash?: string;
  selection?: AgentResourceSelection;
  selection_scope_verified?: boolean;
}

export interface CancelRunInput {
  expected_revision: number;
}

export interface LearnPreferencesInput {
  novel_id?: string;
  chapter_id?: string;
  original_text: string;
  edited_text: string;
  rejection_reason?: string;
}

export interface LearnedPreferenceProposal {
  title: string;
  category: string;
  content: string;
  rationale: string;
  tags: string[];
}

export interface LearnPreferencesResponse {
  novel_id?: string;
  chapter_id?: string;
  proposals: LearnedPreferenceProposal[];
}

export interface AgentModelOverride {
  model_id?: string;
  thinking_enabled?: boolean;
  reasoning_effort?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  service_tier?: "standard" | "fast" | "ultrafast";
  fast_mode?: boolean;
  temperature?: number;
}

export interface CreateRunInput {
  task_kind: string;
  task_key?: string;
  task_policy_version_id?: string;
  resource?: AgentResourceRef;
  instruction: string;
  definition_id: string;
  workflow_id?: string;
  model_id?: string;
  model_key?: string;
  decision_model_id?: string;
  thinking_enabled?: boolean;
  reasoning_effort?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  service_tier?: "standard" | "fast" | "ultrafast";
  fast_mode?: boolean;
  temperature?: number;
  web_search_enabled?: boolean;
  mcp_enabled?: boolean;
  max_budget_micros?: number;
  agent_overrides?: Record<string, AgentModelOverride>;
  approval_mode?: AgentApprovalMode;
}

export type ScalarOrArrayQuestionSchema =
  | { type: "string"; enum: string[]; allow_custom?: boolean }
  | { type: "string"; minLength?: number; maxLength: number }
  | { type: "array"; uniqueItems: true; items: { type: "string"; enum: string[] }; minItems?: number; maxItems: number; allow_custom?: boolean };

export interface SubQuestionSpec {
  id: string;
  tab_label: string;
  prompt: string;
  response_schema: ScalarOrArrayQuestionSchema;
  options: Array<{ value: string; label_key: string }>;
}

export type QuestionResponseSchema =
  | ScalarOrArrayQuestionSchema
  | { type: "object"; questions: SubQuestionSpec[] };

export interface AgentQuestion {
  id: string;
  revision: number;
  question_version: 1;
  run_id: string;
  node_id: string;
  status: "open" | "answered" | "expired" | "cancelled";
  title_key: string;
  help_key: string;
  response_schema: QuestionResponseSchema;
  options: Array<{ value: string; label_key: string }>;
  context_summary: string;
  source_revision: number;
  source_hash: string;
  expires_at: string;
  answer_hash: string | null;
  answered_at: string | null;
}

export interface AgentAnsweredQuestion {
  id: string;
  run_id: string;
  node_id: string;
  status: "answered";
  title_key: string;
  help_key: string;
  context_summary: string;
  response_schema: QuestionResponseSchema;
  options: Array<{ value: string; label_key: string }>;
  answered_at: string | null;
  answer: string | string[] | Record<string, string | string[]> | null;
}

export interface AnswerQuestionInput {
  expected_revision: number;
  question_version: 1;
  answer: string | string[] | Record<string, string | string[]>;
}

export interface CatalogTaskPolicy {
  policy_id: string;
  policy_version_id: string;
  task_key: string;
  title: string;
  version: number;
  task_kinds: string[];
  input_schema: Record<string, unknown>;
  budget: { max_output_tokens: number; timeout_seconds: number };
}

export interface AgentRunSummary {
  id: string;
  revision: number;
  task_kind: string;
  status: AgentRun["status"];
  approval_mode?: AgentApprovalMode;
  resource: AgentResourceRef | null;
  created_at: string;
}

export interface AgentAuditRun {
  created_at: string;
  updated_at: string;
  kind: "creator" | "diagnostic";
  id: string;
  revision: number;
  task_kind: string;
  status: AgentRun["status"];
  node_count: number;
  duration_ms: number;
  cost_micros: number | null;
  error_code: string | null;
}

export interface AgentAuditRunNode {
  id: string;
  node_key: string;
  role: string;
  parent_node_id?: string | null;
  status: AgentRun["status"];
  phase: string;
  model_id?: string | null;
  model_used?: string;
  input_tokens: number;
  output_tokens: number;
  cost_micros: number;
  rsi_rounds: number;
  rsi_scores?: Array<{ round: number; score: number; passed: boolean; issues?: string[]; refined?: boolean }>;
  iteration: number;
  attempt: number;
  error_code?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface AgentAuditRunEvent {
  node_id?: string;
  approval_id?: string;
  decided_by?: string;
  decision?: string;
  confidence?: number;
  seq: number;
  event_name: string;
  occurred_at: string;
  tool_key?: string;
  success?: boolean;
  duration_ms?: number;
  resource_type?: string;
  action?: string;
  model_used?: string;
  input_tokens?: number;
  output_tokens?: number;
  cost_micros?: number;
  rsi_round?: number;
  rsi_score?: number;
  error_code?: string;
}

export interface AgentAuditArtifact {
  id: string;
  node_id: string;
  content_hash: string;
  source_count: number;
  quality_status?: "passed" | "needs_review";
  quality_hash?: string;
}

export interface AgentAuditExecution {
  id: string;
  node_id: string;
  tool_key: string;
  tool_version_id: string;
  iteration: number;
  call_index: number;
  arguments_hash: string;
  result_hash?: string;
  status: string;
  approval_id?: string;
  decided_by?: string;
  decided_at?: string;
  decision?: string;
}

export interface AgentAuditRunDetail {
  artifacts: AgentAuditArtifact[];
  executions: AgentAuditExecution[];
  has_more: boolean;
  next_cursor: string | null;
  run: AgentAuditRun;
  context_assembly?: {
    novel_id?: string;
    chapter_id?: string;
    budget_chars?: number;
    total_chars?: number;
    layers?: Array<{ name: string; items: number; chars: number; truncated?: boolean }>;
  };
  receipt_count: number;
  nodes: AgentAuditRunNode[];
  events: AgentAuditRunEvent[];
}

export interface ListAuditRunsQuery {
  status?: string;
  task_kind?: string;
  keyword?: string;
  start_time?: string;
  end_time?: string;
}

export interface CatalogDefinition {
  id: string;
  definition_key?: string;
  title: string;
  version_id: string;
  task_kinds: string[];
  node_role?: string;
  is_orchestrator?: boolean;
  is_default_orchestrator?: boolean;
  default_workflow_id?: string | null;
  can_delegate?: boolean;
}

export interface CatalogWorkflowNode {
  node_key: string;
  role: string;
  definition_id?: string;
  definition_key?: string;
  definition_title?: string;
  depends_on: string[];
  required: boolean;
}

export interface CatalogWorkflow {
  id: string;
  workflow_key?: string;
  title: string;
  version_id: string;
  node_count?: number;
  is_default?: boolean;
  scene?: "general" | "workspace" | "chapter" | string;
  task_kinds?: string[];
  nodes?: CatalogWorkflowNode[];
}

export interface CreatorAgentPreference {
  definition_id: string;
  model_id?: string | null;
  thinking_enabled?: boolean | null;
  reasoning_effort?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "";
  service_tier?: "standard" | "fast" | "ultrafast" | "";
  temperature?: number | null;
  updated_at?: string;
}

export interface CreatorWorkspacePreferences {
  scope_key?: string;
  lead_model_id?: string | null;
  decision_model_id?: string | null;
  thinking_enabled?: boolean | null;
  reasoning_effort?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "";
  service_tier?: "standard" | "fast" | "ultrafast" | "";
  temperature?: number | null;
  approval_mode?: AgentApprovalMode | "";
  web_search_enabled?: boolean | null;
  mcp_enabled?: boolean | null;
  max_budget_micros?: number | null;
  chapter_min_words?: number | null;
  chapter_target_words?: number | null;
  chapter_max_words?: number | null;
  updated_at?: string;
}

export interface CreatorPreferencesBundle {
  novel_id?: string;
  items: CreatorAgentPreference[];
  workspace?: CreatorWorkspacePreferences;
  effective_items?: CreatorAgentPreference[];
  effective_workspace?: CreatorWorkspacePreferences;
}

export interface AgentArtifactSource {
  id: string;
  source_domain: string;
  source_type: string;
  source_id: string;
  source_revision: number;
  content_hash: string;
  node_id: string;
  invocation_key: string;
  chunk_index?: number;
  token_count: number;
  disposition: "included" | "compressed" | "dropped";
  memory_kind: string;
}

export interface ArtifactView {
  sources?: AgentArtifactSource[];
  quality_status?: "passed" | "needs_review";
  quality_hash?: string;
  id: string;
  run_id: string;
  node_id: string;
  kind: "chapter_draft" | "rewrite_suggestion" | "outline_suggestion" | "worldview_suggestion" | "analysis_result" | "audit_result";
  target_resource_id: string | null;
  source_revision: number;
  content_hash: string;
  text_content: string | null;
  file_id: string | null;
  is_partial: boolean;
  created_at: string;
  updated_at: string;
}

export interface AgentStreamEvent {
  seq: number;
  type: "text_delta" | "thought_summary" | "tool_call" | "tool_result" | "run_completed" | "run_failed";
  data: Record<string, unknown>;
}

// ==========================================
// 5. 模型网关域 (LLM Domain)
// ==========================================
export type LlmModelType = "llm" | "image" | "embedding" | "rerank" | "decision" | "audio" | "video";

export interface LlmModel {
  id: string;
  name: string;
  title?: string;
  upstream_name?: string;
  provider: string;
  vendor?: string;
  model_type?: LlmModelType;
  capabilities?: string[];
  supports_vision?: boolean;
  supported_thinking_efforts?: Array<"off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max">;
  supported_service_tiers?: Array<"standard" | "fast" | "ultrafast">;
  default_thinking_effort?: string;
  default_service_tier?: string;
  context_window: number;
  max_input_tokens?: number;
  max_output_tokens?: number;
  pricing_input_per_m: number;
  pricing_output_per_m: number;
  enabled?: boolean;
  status: "healthy" | "degraded" | "offline";
}

export interface LlmImageGenerationInput {
  model_id?: string;
  model?: string;
  prompt: string;
  negative_prompt?: string;
  aspect_ratio?: string;
  style?: string;
  n?: number;
  task_key?: string;
}

export interface LlmGeneratedImage {
  file_id?: string;
  b64_json?: string;
  url?: string;
  revised_prompt?: string;
  mime_type?: string;
}

export interface LlmImageGenerationResponse {
  images: LlmGeneratedImage[];
}

export interface KeyChannel {
  id: string;
  provider: string;
  channel_name: string;
  secret_mask: string;
  weight: number;
  status: "active" | "cooling" | "disabled";
  error_rate: string;
}

// ==========================================
// 6. 合规审查与质检域 (Compliance Domain)
// ==========================================
export interface ComplianceReport {
  id: string;
  novel_id: string;
  chapter_id: string;
  chapter_revision: number;
  content_hash: string;
  rule_set_id: string;
  mode: "rules" | "deep";
  state: "pending" | "running" | "succeeded" | "failed" | "cancelled";
  summary?: string;
  ai_flavor_score?: number | null;
  risk_count: number;
  open_count: number;
  block_count: number;
  created_at: string;
}

export interface ComplianceIssue {
  id: string;
  report_id: string;
  rule_id?: string | null;
  detector: "rule" | "llm";
  kind: "sensitive" | "ai_flavor";
  severity: "warning" | "block";
  start_offset: number;
  end_offset: number;
  excerpt: string;
  excerpt_truncated?: boolean;
  message: string;
  suggestion: string;
  confidence: number;
  state: "open" | "ignored";
  created_at: string;
}

export interface CreateScanInput {
  novel_id: string;
  chapter_id: string;
  chapter_revision: number;
  content_hash: string;
  text: string;
}

export interface AgentApproval {
  id: string;
  revision: number;
  created_at: string;
  updated_at: string;
  run_id: string;
  node_id: string;
  owner_user_id: string;
  tool_version_id: string;
  tool_key: string;
  tool_title: string;
  side_effect: "read_only" | "transactional" | "external";
  arguments_hash: string;
  arguments_json: string;
  source_revision: number;
  status: "pending" | "consumed" | "rejected" | "expired" | "cancelled";
  expires_at: string;
  decided_at: string | null;
  decision_reason: string | null;
}
export interface ApprovalDecisionInput {
  expected_revision: number;
  arguments_hash: string;
  source_revision: number;
  reason?: string;
}

// ==========================================
// 7. 灵感与拆书分析域 (Inspiration Domain)
// ==========================================
export interface InspirationAsset {
  id: string;
  revision: number;
  title: string;
  source_kind: "upload" | "paste" | "url" | string;
  file_id?: string;
  author: string;
  source_url?: string | null;
  source_note?: string;
  rights_status: string;
  codepoint_count: number;
  state: string;
  created_at: string;
  updated_at: string;
}

export interface CreateInspirationAssetInput {
  title: string;
  source_kind: "file" | "paste";
  file_id?: string;
  paste_text?: string;
  author?: string;
  source_url?: string;
  source_note: string;
  rights_status: "owned" | "licensed" | "public_domain" | "unknown";
}

export interface InspirationAnalysis {
  id: string;
  revision: number;
  novel_id?: string | null;
  asset_id?: string | null;
  kind: "deconstruction" | "style" | "ideas" | string;
  brief: string;
  state: string;
  failure_code?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateInspirationAnalysisInput {
  kind: "deconstruction" | "style" | "ideas";
  asset_id?: string;
  asset_revision?: number;
  novel_id?: string;
  brief: string;
  budget?: {
    max_input_tokens?: number;
    max_output_tokens?: number;
    max_cost_micros?: number;
  };
}

export interface InspirationReport {
  id: string;
  analysis_id: string;
  summary: string;
  findings: Array<{ title: string; summary: string; detail: string }>;
  patterns: Array<{ name: string; usage: string; summary: string }>;
  ideas: Array<{ title: string; angle: string; summary: string }>;
}

export interface InspirationStyle {
  id: string;
  revision: number;
  title: string;
  state: string;
  current_version_id: string;
  created_at: string;
  updated_at: string;
}

export interface CreateInspirationStyleInput {
  title: string;
  instructions: string;
  metrics?: Record<string, unknown>;
  source_report_id?: string;
}

export interface InspirationCard {
  id: string;
  revision: number;
  novel_id?: string | null;
  title: string;
  category: "opening" | "conflict" | "twist" | "cliffhanger" | "setting" | string;
  body: string;
  rationale: string;
  source_kind: "original" | "reference" | string;
  state: "suggested" | "archived" | "deleted" | string;
  created_at: string;
  updated_at: string;
}

export interface CreateInspirationCardInput {
  novel_id?: string;
  title: string;
  category: "opening" | "conflict" | "twist" | "cliffhanger" | "setting";
  body: string;
  rationale?: string;
  source_kind: "original" | "reference";
  source_report_id?: string;
}
