-- +migrate Up
BEGIN;

ALTER TABLE agent_run_questions DROP CONSTRAINT IF EXISTS agent_run_questions_answer_check;
ALTER TABLE agent_run_questions ADD CONSTRAINT agent_run_questions_answer_check
  CHECK ((answer IS NULL) OR (jsonb_typeof(answer) = ANY (ARRAY['string'::text, 'array'::text, 'object'::text]) AND octet_length(answer::text) <= 65536));

COMMIT;

-- +migrate Down
BEGIN;
SELECT 1;
COMMIT;
