/**
 * @inklore/i18n - 后端域错误码统一词条 (errors.ts)
 * 覆盖 docs/system-design/api/error-catalog.json 全量错误码及前端传输契约错误码。
 */

export const errorsZhCN: Record<string, string> = {
  // Agent Domain
  "errors.agent.approval_binding_mismatch": "审批单与当前运行操作绑定不一致，请刷新后重试",
  "errors.agent.approval_consumed": "该审批请求已被处理，无法重复提交",
  "errors.agent.approval_expired": "审批请求已超时失效，请重新发起运行",
  "errors.agent.approval_source_changed": "关联正文或设定在等待审批期间已被修改，原审批已失效",
  "errors.agent.context_budget_exceeded": "上下文装配预算超出上限，请精简参考范围或补充内容",
  "errors.agent.diagnostic_not_allowed": "当前配置禁止提交该诊断信息",
  "errors.agent.event_cursor_invalid": "运行事件流游标无效或已过期，请刷新重新同步",
  "errors.agent.execution_outcome_unknown": "工具执行结果状态未知，系统已暂停自动重试以防重复写入",
  "errors.agent.invalid_configuration": "智能体运行或审批配置无效，请检查策略与工作区设置",
  "errors.agent.invalid_dag": "工作流有向无环图（DAG）结构非法或存在无效节点依赖",
  "errors.agent.loop_detected": "检测到工作流循环依赖或执行死循环，已中止运行",
  "errors.agent.max_iterations_exceeded": "智能体执行步数已达上限，请拆分任务或缩小指令范围后重试",
  "errors.agent.question_already_answered": "该澄清问题已被回答，无需重复提交",
  "errors.agent.question_binding_mismatch": "澄清问题与当前运行节点不匹配，请刷新后重试",
  "errors.agent.question_expired": "澄清问题已超时失效，请重新发起任务",
  "errors.agent.run_capacity_exceeded": "当前智能体并发运行数已达上限，请等待现有任务完成",
  "errors.agent.source_changed": "目标资源版本已发生变化，请刷新后再执行操作",
  "errors.agent.task_policy_version_changed": "任务策略版本已更新，请使用最新版本重试",

  // Auth Domain
  "errors.auth.cross_tenant_account": "禁止跨租户访问或关联其他工作区账号",
  "errors.auth.last_operator": "不能移除或降级最后一个系统管理员账号",
  "errors.auth.refresh_reused": "检测到登录刷新令牌被重复使用，会话已强制失效，请重新登录",
  "errors.auth.ws_ticket_invalid": "实时通知连接票据无效或已过期，正在尝试重新建立连接",

  // Compliance Domain
  "errors.compliance.analysis_too_large": "待检测文本篇幅超出单次合规检查上限，请分段送检",
  "errors.compliance.budget_exhausted": "合规检测可用预算已耗尽，请调整配额后重试",
  "errors.compliance.hash_mismatch": "待采纳文本与报告快照摘要不一致，请重新运行检测",
  "errors.compliance.invalid_issue_selection": "所选合规问题项无效或不属于当前报告",
  "errors.compliance.invalid_rule": "合规规则定义格式或约束条件不合法",
  "errors.compliance.invalid_state": "当前合规任务或规则状态不允许执行此操作",
  "errors.compliance.review_required": "当前操作需要先完成人工合规复核",
  "errors.compliance.review_stale": "相关章节已发生修改，原合规复核结果已过期",
  "errors.compliance.rule_duplicate": "已存在相同名称或编码的合规规则",
  "errors.compliance.rule_limit_exceeded": "合规规则数量已达到允许上限",
  "errors.compliance.rule_snapshot_unavailable": "合规规则快照暂不可用，请稍后重试",
  "errors.compliance.snapshot_mismatch": "合规报告版本快照与当前目标版本不匹配",
  "errors.compliance.too_many_issues": "单次报告检出的问题数量过多，请缩窄检测范围",
  "errors.compliance.version_conflict": "合规规则或记录已被其他操作更新，请刷新后重试",

  // Content Domain
  "errors.content.invalid_state": "当前作品、章节或导入任务状态不允许此操作",
  "errors.content.job_capacity_exceeded": "导入或导出后台任务队列已满，请稍后再试",
  "errors.content.review_required": "当前内容变更需要完成审校确认后方可继续",
  "errors.content.validation_failed": "作品或章节内容参数校验失败，请检查输入",

  // Inspiration Domain
  "errors.inspiration.analysis_too_large": "灵感拆书样本字数超出单次分析上限",
  "errors.inspiration.asset_duplicate": "已存在相同指纹或内容的拆书参考样本",
  "errors.inspiration.budget_exhausted": "灵感拆书模型调用预算已耗尽",
  "errors.inspiration.card_duplicate": "已存在相同分类与正文的灵感技法卡",
  "errors.inspiration.invalid_evidence": "拆书报告引用的原文片段校验未通过",
  "errors.inspiration.invalid_source": "拆书参考样本来源无效或文件读取失败",
  "errors.inspiration.invalid_state": "当前拆书任务或技法卡状态不允许此操作",
  "errors.inspiration.restore_conflict": "恢复操作存在版本冲突，请刷新后重试",
  "errors.inspiration.source_changed": "关联的拆书样本已被修改，请刷新后重试",
  "errors.inspiration.target_revision_mismatch": "目标作品或章节修订号与采纳请求不一致",
  "errors.inspiration.version_conflict": "灵感资源已被更新，请刷新后重试",

  // Outline Domain
  "errors.outline.invalid_state": "当前大纲节点、节拍或伏笔状态不允许此操作",
  "errors.outline.not_found": "未找到对应的大纲节点、节拍、伏笔或场景",
  "errors.outline.validation_failed": "大纲或剧情节拍参数校验失败，请检查输入",
  "errors.outline.version_conflict": "大纲数据已被其他修改更新，请刷新后重试",

  // Platform Domain
  "errors.platform.audit_export_limit_exceeded": "审计日志导出行数或体积超出单次限制",
  "errors.platform.cursor_invalid": "分页游标格式无效或已失效",
  "errors.platform.download_failed": "文件下载失败，请稍后重试",
  "errors.platform.file_in_use": "文件正在被其他作品或资源引用，暂无法删除",
  "errors.platform.file_too_large": "上传文件大小超出平台限制",
  "errors.platform.file_type_invalid": "不支持的文件格式或媒体类型",
  "errors.platform.idempotency_conflict": "请求幂等键冲突，参数与前一次提交不一致",
  "errors.platform.invalid_response_envelope": "服务端响应信封格式异常，请稍后重试或联系管理员",
  "errors.platform.method_not_allowed": "当前接口不支持该 HTTP 请求方法",
  "errors.platform.range_invalid": "请求的分段字节范围（Range）无效",
  "errors.platform.request_too_large": "请求体体积超出服务限制",

  // Worldview Domain
  "errors.worldview.fact_conflict": "世界观事实账本存在冲突，无法直接覆盖写入",
  "errors.worldview.invalid_state": "当前角色、设定或关系状态不允许此操作",
  "errors.worldview.not_found": "未找到对应的角色、设定条目或世界观关系",
  "errors.worldview.validation_failed": "世界观设定参数校验失败，请检查输入",
  "errors.worldview.version_conflict": "世界观设定或修订号已被更新，请刷新后重试",
};

export const errorsEnUS: Record<string, string> = {
  // Agent Domain
  "errors.agent.approval_binding_mismatch": "Approval binding does not match the active agent operation. Please refresh and retry.",
  "errors.agent.approval_consumed": "This approval request has already been processed.",
  "errors.agent.approval_expired": "This approval request has expired. Please start a new run.",
  "errors.agent.approval_source_changed": "The source content or worldview changed while waiting for approval.",
  "errors.agent.context_budget_exceeded": "Context assembly exceeded the token budget limit.",
  "errors.agent.diagnostic_not_allowed": "Diagnostic payload is not allowed under the current policy.",
  "errors.agent.event_cursor_invalid": "Run event stream cursor is invalid or expired. Resyncing state.",
  "errors.agent.execution_outcome_unknown": "Tool execution outcome is unknown. Automatic retry was halted to prevent duplicate writes.",
  "errors.agent.invalid_configuration": "Agent execution or approval configuration is invalid.",
  "errors.agent.invalid_dag": "Workflow DAG structure or node dependency is invalid.",
  "errors.agent.loop_detected": "Cyclic dependency or infinite execution loop detected; run aborted.",
  "errors.agent.max_iterations_exceeded": "Agent reached the maximum execution step limit; please narrow or split the task and retry.",
  "errors.agent.question_already_answered": "This clarification question has already been answered.",
  "errors.agent.question_binding_mismatch": "Clarification question does not match the active run node.",
  "errors.agent.question_expired": "This clarification question has expired.",
  "errors.agent.run_capacity_exceeded": "Concurrent agent run capacity reached. Wait for active runs to finish.",
  "errors.agent.source_changed": "Target resource revision changed. Refresh before retrying.",
  "errors.agent.task_policy_version_changed": "Task policy version changed. Please retry with the updated policy.",

  // Auth Domain
  "errors.auth.cross_tenant_account": "Cross-tenant account access or linking is not permitted.",
  "errors.auth.last_operator": "Cannot remove or demote the last operator account.",
  "errors.auth.refresh_reused": "Refresh token reuse detected. Session invalidated; please sign in again.",
  "errors.auth.ws_ticket_invalid": "WebSocket notification ticket is invalid or expired.",

  // Compliance Domain
  "errors.compliance.analysis_too_large": "Text exceeds the maximum length allowed for a single compliance scan.",
  "errors.compliance.budget_exhausted": "Compliance check budget has been exhausted.",
  "errors.compliance.hash_mismatch": "Target content digest no longer matches the compliance scan snapshot.",
  "errors.compliance.invalid_issue_selection": "Selected compliance issues are invalid or belong to another report.",
  "errors.compliance.invalid_rule": "Compliance rule definition or constraint is invalid.",
  "errors.compliance.invalid_state": "Current compliance scan or rule state does not allow this operation.",
  "errors.compliance.review_required": "Human review confirmation is required before proceeding.",
  "errors.compliance.review_stale": "Chapter content changed since the last compliance review.",
  "errors.compliance.rule_duplicate": "A compliance rule with the same key or definition already exists.",
  "errors.compliance.rule_limit_exceeded": "Maximum number of compliance rules exceeded.",
  "errors.compliance.rule_snapshot_unavailable": "Compliance rule snapshot is temporarily unavailable. Please retry later.",
  "errors.compliance.snapshot_mismatch": "Compliance report snapshot does not match the target revision.",
  "errors.compliance.too_many_issues": "Too many compliance issues detected in a single scan; narrow the scope.",
  "errors.compliance.version_conflict": "Compliance rule or record was updated concurrently. Please refresh and retry.",

  // Content Domain
  "errors.content.invalid_state": "Current novel, chapter, or job state does not permit this operation.",
  "errors.content.job_capacity_exceeded": "Import/export background job capacity exceeded. Please try again later.",
  "errors.content.review_required": "Chapter review confirmation is required before performing this action.",
  "errors.content.validation_failed": "Content validation failed. Check your input and retry.",

  // Inspiration Domain
  "errors.inspiration.analysis_too_large": "Inspiration sample exceeds the maximum analysis size.",
  "errors.inspiration.asset_duplicate": "An inspiration sample with identical content already exists.",
  "errors.inspiration.budget_exhausted": "Inspiration analysis budget has been exhausted.",
  "errors.inspiration.card_duplicate": "An inspiration card with the same category and body already exists.",
  "errors.inspiration.invalid_evidence": "Referenced excerpt evidence failed verification against source text.",
  "errors.inspiration.invalid_source": "Inspiration asset source is invalid or unreadable.",
  "errors.inspiration.invalid_state": "Current inspiration resource state does not permit this operation.",
  "errors.inspiration.restore_conflict": "Restore conflicted with a newer revision. Please refresh.",
  "errors.inspiration.source_changed": "Linked inspiration asset changed. Refresh and retry.",
  "errors.inspiration.target_revision_mismatch": "Target novel or chapter revision does not match adoption request.",
  "errors.inspiration.version_conflict": "Inspiration resource was modified concurrently. Please refresh.",

  // Outline Domain
  "errors.outline.invalid_state": "Current outline node, beat, or clue state does not allow this action.",
  "errors.outline.not_found": "Outline node, beat, clue, or scene not found.",
  "errors.outline.validation_failed": "Outline validation failed. Check your input and retry.",
  "errors.outline.version_conflict": "Outline data was updated concurrently. Please refresh and retry.",

  // Platform Domain
  "errors.platform.audit_export_limit_exceeded": "Audit export exceeded the allowed row or size limit.",
  "errors.platform.cursor_invalid": "Pagination cursor is invalid or expired.",
  "errors.platform.download_failed": "File download failed. Please retry.",
  "errors.platform.file_in_use": "File is currently referenced by another resource and cannot be deleted.",
  "errors.platform.file_too_large": "Uploaded file exceeds the allowed size limit.",
  "errors.platform.file_type_invalid": "Unsupported file format or media type.",
  "errors.platform.idempotency_conflict": "Idempotency key conflict: request parameters differ from the initial submission.",
  "errors.platform.invalid_response_envelope": "Server returned an invalid response envelope.",
  "errors.platform.method_not_allowed": "HTTP method is not allowed for this endpoint.",
  "errors.platform.range_invalid": "Requested byte range is invalid.",
  "errors.platform.request_too_large": "Request payload exceeds the allowed size limit.",

  // Worldview Domain
  "errors.worldview.fact_conflict": "Worldview fact ledger conflict detected.",
  "errors.worldview.invalid_state": "Current character, lore entry, or relation state does not allow this operation.",
  "errors.worldview.not_found": "Character, lore entry, or worldview relation not found.",
  "errors.worldview.validation_failed": "Worldview validation failed. Check your input and retry.",
  "errors.worldview.version_conflict": "Worldview record or revision changed concurrently. Please refresh and retry.",
};
