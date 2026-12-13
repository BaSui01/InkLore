"""Run the release gate on an already migrated, disposable PG/Redis pair."""

import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[2]
CHECKS = {
    "./internal/agent/application": [
        "TestAgentEvalV1",
        "TestDeterministicWorkflow",
        "TestReadBatchSharesRunSlots",
        "TestCompletedWriteCannotBeReissued",
        "TestScheduler_SubagentDynamicLoopAndHardBounds",
        "TestCreativeRSIEnforcesBudgetHardStopAndPersistsScores",
        "TestScheduler_BoundedLoopAutoCompactAndHardBounds",
        "TestScheduler_FreezesCompiledContextAcrossClarificationResume",
    ],
    "./internal/llm/infrastructure": [
        "TestGatewayRunHoldPG",
        "TestGatewayRunFailoverReceiptsPG",
        "TestGatewayRuntimePostgresConcurrentReplayCannotReleaseOwner",
        "TestGatewayRuntimePostgresSettlementAndResultAreAtomic",
    ],
    "./internal/app": [
        "TestQuestionMCPBindingAndQuotaPG",
        "TestQuestionApprovalLifecyclePG",
        "TestQuestionToolLifecyclePG",
        "TestQuestionConcurrentRunAdmissionPG",
        "TestQuestionCrossWorkerCancelPG",
        "TestQuestionSourceBindingsAndAdoptionPG",
        "TestQuestionArtifactAuditPaginationPG",
        "TestQuestionHTTPConcurrentAnswerAndRestartPG",
        "TestQuestionCustomChoicePG",
        "TestQuestionRollbackAndUnknownWorkerRecoveryPG",
        "TestAgentGatewayUsageAndTerminationPG",
        "TestAgentGatewayUsageCrashRecoveryPG",
        "TestAgentGatewayUsageCancelledRunBackfillPG",
    ],
}


def run_checks(package, tests):
    pattern = "^(" + "|".join(tests) + ")$"
    process = subprocess.run(
        ["go", "test", "-race", "-json", "-count=1", "-run", pattern, package],
        cwd=ROOT,
        env=dict(os.environ, AGENT_QUESTION_PG_TEST="1", INKLORE_GATEWAY_INTEGRATION="1"),
        stdout=subprocess.PIPE,
        text=True,
    )
    passed = set()
    skipped = set()
    for line in process.stdout.splitlines():
        event = json.loads(line)
        name = event.get("Test", "")
        action = event.get("Action")
        if action == "pass":
            passed.add(name)
        elif action == "skip":
            skipped.add(name)
        elif action == "fail":
            print("FAILED", package, name, file=sys.stderr)
        elif action in ("output", "build-output") and process.returncode:
            print(event.get("Output", ""), end="", file=sys.stderr)
    missing = set(tests) - passed
    if process.returncode or missing or skipped:
        raise SystemExit(f"{package} missing or failed {sorted(missing)}, skipped {sorted(skipped)}")
    print(f"{package} passed {len(tests)} required tests", flush=True)


if __name__ == "__main__":
    db = urlsplit(os.environ.get("DATABASE_DSN", ""))
    if db.hostname != "127.0.0.1" or db.path != "/inklore_ci" or not os.environ.get("REDIS_ADDR", "").startswith("127.0.0.1:"):
        raise SystemExit("Use a disposable 127.0.0.1/inklore_ci database and a dedicated local Redis.")
    for package, tests in CHECKS.items():
        run_checks(package, tests)
