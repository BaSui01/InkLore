-- Publish the typed delegation result for new runs without mutating any frozen version.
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
    WHERE t.tool_key='delegate_subagent' AND t.deleted_at IS NULL AND tv.mcp_server_id IS NULL
  LOOP
    new_tool := gen_random_uuid();
    replacements := '{}'::jsonb;
    INSERT INTO agent_tool_versions
      (id,tenant_id,tool_id,version,input_schema,output_schema,side_effect,approval_required,timeout_seconds,description)
    VALUES (new_tool, tool.tenant_id, tool.tool_id, tool.version+1,
      tool.input_schema, '{"type":"object","additionalProperties":false,"properties":{"status":{"type":"string","enum":["succeeded","failed","blocked","cancelled","unknown"]},"agent_key":{"type":"string"},"sub_node_id":{"type":"string"},"artifact_id":{"type":"string"},"model_used":{"type":"string"},"summary":{"type":"string"},"error_code":{"type":"string"},"skipped_duplicate":{"type":"boolean"}},"required":["status","agent_key"]}'::jsonb, tool.side_effect,tool.approval_required,tool.timeout_seconds,tool.description);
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
