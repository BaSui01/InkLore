param(
    [string]$BaseUrl = "http://127.0.0.1:29080",
    [string]$Collection = "postman/collections/InkLore API Automation Suite.postman_collection.json",
    [string]$Environment = "postman/environments/Local Dev.postman_environment.json",
    [string]$ReportDir = "",
    [switch]$WithConcurrency,
    [switch]$WithProtocols,
    [switch]$WithLLMStub,
    [switch]$WithCoverage,
    [switch]$WithLiveLLM,
    [string]$LiveTenantId = "",
    [string]$LiveModel = "",
    [switch]$All,
    [switch]$SkipBootstrapFallback
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "Node.js ('node') not found on PATH."
    exit 1
}
if (-not (Get-Command postman -ErrorAction SilentlyContinue)) {
    Write-Error "Postman CLI ('postman') not found on PATH."
    exit 1
}

$nodeArgs = @(
    'scripts/run-postman-tests.mjs',
    '--base-url', $BaseUrl,
    '--collection', $Collection,
    '--environment', $Environment
)
if ($ReportDir) { $nodeArgs += @('--report-dir', $ReportDir) }
if ($All) {
    $nodeArgs += '--all'
} else {
    if ($WithCoverage) { $nodeArgs += '--with-coverage' }
    if ($WithConcurrency) { $nodeArgs += '--with-concurrency' }
    if ($WithProtocols) { $nodeArgs += '--with-protocols' }
    if ($WithLLMStub) { $nodeArgs += '--with-llm-stub' }
}
if ($WithLiveLLM) {
    $nodeArgs += '--with-live-llm'
    if ($LiveTenantId) { $nodeArgs += @('--live-tenant-id', $LiveTenantId) }
    if ($LiveModel) { $nodeArgs += @('--live-model', $LiveModel) }
}
if ($SkipBootstrapFallback) { $nodeArgs += '--skip-bootstrap-fallback' }

& node @nodeArgs
exit $LASTEXITCODE
