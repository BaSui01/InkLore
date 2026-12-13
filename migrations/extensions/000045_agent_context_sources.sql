-- Model evidence belongs to a single node and invocation. Historical rows have
-- no invocation identity and cannot be attributed to a generated artifact.
ALTER TABLE agent_artifacts
  ADD COLUMN quality_status text NOT NULL DEFAULT '',
  ADD COLUMN quality_hash text NOT NULL DEFAULT '',
  ADD CONSTRAINT agent_artifact_quality_check CHECK (
    (quality_status='' AND quality_hash='') OR
    (quality_status IN ('passed','needs_review') AND quality_hash=content_hash)
  );

ALTER TABLE agent_context_sources
  ADD COLUMN node_id uuid,
  ADD COLUMN invocation_key text,
  ADD COLUMN chunk_index integer CHECK(chunk_index >= 0),
  ADD FOREIGN KEY(tenant_id,run_id,node_id) REFERENCES agent_run_nodes(tenant_id,run_id,id),
  ADD CONSTRAINT agent_context_source_bound CHECK (
    node_id IS NOT NULL AND invocation_key IS NOT NULL AND length(invocation_key) BETWEEN 1 AND 256
  ) NOT VALID;
CREATE UNIQUE INDEX agent_context_source_invocation ON agent_context_sources (
  tenant_id,run_id,node_id,invocation_key,source_domain,source_type,source_id,
  source_revision,chunk_index,content_hash,disposition
) NULLS NOT DISTINCT;

-- Publish a new paged knowledge contract. Leave already-frozen Run versions
-- untouched. Update only published heads, never historical snapshots.
DO $$
DECLARE
  tool record;
  def record;
  wf record;
  new_tool uuid;
  new_definition uuid;
  new_workflow uuid;
  replacements jsonb;
  updated_manifest jsonb;
BEGIN
  FOR tool IN
    SELECT tv.* FROM agent_tools t JOIN agent_tool_versions tv
      ON tv.tenant_id=t.tenant_id AND tv.id=t.current_version_id
    WHERE t.tool_key='novel_knowledge' AND t.deleted_at IS NULL AND tv.mcp_server_id IS NULL
  LOOP
    new_tool := gen_random_uuid();
    replacements := '{}'::jsonb;
    INSERT INTO agent_tool_versions
      (id,tenant_id,tool_id,version,input_schema,output_schema,side_effect,approval_required,timeout_seconds,description)
    VALUES (new_tool, tool.tenant_id, tool.tool_id, tool.version+1,
      jsonb_set(tool.input_schema,'{properties}', (tool.input_schema->'properties') ||
        '{"offset":{"type":"integer","minimum":0,"maximum":200000},"expected_revision":{"type":"integer","minimum":1}}'::jsonb),
      tool.output_schema,tool.side_effect,tool.approval_required,tool.timeout_seconds,tool.description);
    UPDATE agent_tools SET current_version_id=new_tool,revision=revision+1,updated_at=now()
      WHERE tenant_id=tool.tenant_id AND id=tool.tool_id;
    replacements := jsonb_build_object(tool.id::text,new_tool);
    FOR def IN
      SELECT dv.* FROM agent_definitions d JOIN agent_definition_versions dv
        ON dv.tenant_id=d.tenant_id AND dv.id=d.current_version_id
      WHERE d.tenant_id=tool.tenant_id AND d.deleted_at IS NULL AND tool.id=ANY(dv.tool_version_ids)
    LOOP
      new_definition := gen_random_uuid();
      INSERT INTO agent_definition_versions
        (id,tenant_id,definition_id,version,system_instruction,tool_version_ids,task_kinds)
      VALUES (new_definition,def.tenant_id,def.definition_id,def.version+1,def.system_instruction,
        array_replace(def.tool_version_ids,tool.id,new_tool),def.task_kinds);
      UPDATE agent_definitions SET current_version_id=new_definition,revision=revision+1,updated_at=now()
        WHERE tenant_id=def.tenant_id AND id=def.definition_id;
      replacements := replacements || jsonb_build_object(def.id::text,new_definition);
    END LOOP;
    FOR wf IN
      SELECT wv.* FROM agent_workflows w JOIN agent_workflow_versions wv
        ON wv.tenant_id=w.tenant_id AND wv.id=w.current_version_id
      WHERE w.tenant_id=tool.tenant_id AND w.deleted_at IS NULL
    LOOP
      SELECT jsonb_set(wf.manifest,'{nodes}',jsonb_agg(
        CASE
          WHEN replacements ? (n->>'definition_version_id') THEN
            jsonb_set(n,'{definition_version_id}',replacements->(n->>'definition_version_id'))
          WHEN replacements ? (n->>'tool_version_id') THEN
            jsonb_set(n,'{tool_version_id}',replacements->(n->>'tool_version_id'))
          ELSE n
        END ORDER BY ord)) INTO updated_manifest
      FROM jsonb_array_elements(wf.manifest->'nodes') WITH ORDINALITY nodes(n,ord);
      IF updated_manifest <> wf.manifest THEN
        new_workflow := gen_random_uuid();
        INSERT INTO agent_workflow_versions (id,tenant_id,workflow_id,version,manifest,manifest_hash)
        VALUES (new_workflow,wf.tenant_id,wf.workflow_id,wf.version+1,updated_manifest,
          encode(sha256(convert_to(updated_manifest::text,'UTF8')),'hex'));
        UPDATE agent_workflows SET current_version_id=new_workflow,revision=revision+1,updated_at=now()
          WHERE tenant_id=wf.tenant_id AND id=wf.workflow_id;
      END IF;
    END LOOP;
  END LOOP;
END $$;
