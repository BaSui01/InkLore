param(
    [string]$BaseUrl = "http://127.0.0.1:29080",
    [string]$Collection = "postman/collections/InkLore API Automation Suite.postman_collection.json",
    [string]$Environment = "postman/environments/Local Dev.postman_environment.json",
    [string]$ReportDir = "",
    [switch]$WithConcurrency,
    [switch]$SkipBootstrapFallback
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

if (-not (Get-Command postman -ErrorAction SilentlyContinue)) {
    Write-Error "Postman CLI ('postman') not found on PATH."
    exit 1
}

try {
    $health = Invoke-WebRequest -Uri "$BaseUrl/healthz" -TimeoutSec 3 -UseBasicParsing
    if ($health.StatusCode -ne 200) {
        Write-Error "Backend healthz returned $($health.StatusCode)"
        exit 1
    }
} catch {
    Write-Error "InkLore backend is not reachable at $BaseUrl/healthz. Start it first (e.g. pwsh scripts/start-backend.ps1)."
    exit 1
}

# Read local .env credentials/origins into memory without echoing them
$envMap = @{}
if (Test-Path .env) {
    Get-Content .env | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith('#') -and $line.Contains('=')) {
            $idx = $line.IndexOf('=')
            $k = $line.Substring(0, $idx).Trim()
            $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
            $envMap[$k] = $v
        }
    }
}

$creatorOrigin = if ($envMap.ContainsKey('CREATOR_ORIGIN') -and $envMap['CREATOR_ORIGIN']) { $envMap['CREATOR_ORIGIN'] } else { 'http://127.0.0.1:29000' }
$adminOrigin = if ($envMap.ContainsKey('ADMIN_ORIGIN') -and $envMap['ADMIN_ORIGIN']) { $envMap['ADMIN_ORIGIN'] } else { 'http://127.0.0.1:29001' }
$adminEmail = if ($envMap.ContainsKey('DEV_ADMIN_EMAIL')) { $envMap['DEV_ADMIN_EMAIL'] } else { '' }
$adminUser = if ($envMap.ContainsKey('DEV_ADMIN_USERNAME')) { $envMap['DEV_ADMIN_USERNAME'] } else { '' }
$adminPass = if ($envMap.ContainsKey('DEV_ADMIN_PASSWORD')) { $envMap['DEV_ADMIN_PASSWORD'] } else { '' }
$adminTenant = if ($envMap.ContainsKey('DEV_ADMIN_TENANT_ID')) { $envMap['DEV_ADMIN_TENANT_ID'] } else { '' }

function Test-AdminLogin {
    param([string]$Email, [string]$Username, [string]$Password, [string]$TenantId)
    if (-not $Password) { return $false }
    $payload = @{ password = $Password; audience = 'admin' }
    if ($Username) { $payload['username'] = $Username }
    elseif ($Email) { $payload['email'] = $Email }
    else { return $false }
    if ($TenantId) { $payload['tenant_id'] = $TenantId }
    try {
        $resp = Invoke-WebRequest -Uri "$BaseUrl/v1/auth/login" -Method POST -ContentType 'application/json' -Body ($payload | ConvertTo-Json -Compress) -TimeoutSec 5 -UseBasicParsing
        return $resp.StatusCode -eq 200
    } catch {
        return $false
    }
}

$adminOk = Test-AdminLogin -Email $adminEmail -Username $adminUser -Password $adminPass -TenantId $adminTenant
if (-not $adminOk -and -not $SkipBootstrapFallback) {
    Write-Host "[InkLore] .env admin credentials did not authenticate; provisioning isolated non-root test operator tenant..." -ForegroundColor Yellow
    $savedEnv = @{}
    foreach ($kv in $envMap.GetEnumerator()) {
        $savedEnv[$kv.Key] = [System.Environment]::GetEnvironmentVariable($kv.Key, 'Process')
        [System.Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, 'Process')
    }
    $ephemeralEmail = "postman.ops.$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()).$(Get-Random -Minimum 1000 -Maximum 9999)@inklore.local"
    $ephemeralPass = "PostmanOps!$(Get-Random -Minimum 100000 -Maximum 999999)aA"
    try {
        $env:INKLORE_BOOTSTRAP_PASSWORD = $ephemeralPass
        $bootOut = & go run ./cmd/admin bootstrap -tenant-name "Postman E2E Tenant" -email $ephemeralEmail -display-name "Postman E2E Operator"
        if ($LASTEXITCODE -ne 0) {
            Write-Error "Isolated operator bootstrap failed with exit code $LASTEXITCODE"
            exit 1
        }
        $jsonLine = ($bootOut | ForEach-Object { $_.ToString().Trim() } | Where-Object { $_ -match '^\{.*\}$' } | Select-Object -Last 1)
        if (-not $jsonLine) {
            Write-Error "Isolated operator bootstrap did not emit JSON output: $($bootOut | Out-String)"
            exit 1
        }
        $bootJson = $jsonLine | ConvertFrom-Json
        $adminEmail = $ephemeralEmail
        $adminUser = ''
        $adminPass = $ephemeralPass
        $adminTenant = $bootJson.tenant_id
        Write-Host "[InkLore] Provisioned isolated operator tenant $($adminTenant)" -ForegroundColor Green
    } finally {
        Remove-Item Env:\INKLORE_BOOTSTRAP_PASSWORD -ErrorAction SilentlyContinue
        foreach ($kv in $savedEnv.GetEnumerator()) {
            [System.Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, 'Process')
        }
    }
}

$cliArgs = @(
    'collection', 'run', $Collection,
    '-e', $Environment,
    '--env-var', "base_url=$BaseUrl",
    '--env-var', "creator_origin=$creatorOrigin",
    '--env-var', "admin_origin=$adminOrigin",
    '--env-var', "admin_email=$adminEmail",
    '--env-var', "admin_username=$adminUser",
    '--env-var', "admin_password=$adminPass",
    '--env-var', "admin_tenant_id=$adminTenant",
    '--color', 'off',
    '--disable-unicode'
)

$junitPath = ""
$jsonPath = ""
if ($ReportDir) {
    New-Item -ItemType Directory -Force -Path $ReportDir | Out-Null
    $junitPath = Join-Path $ReportDir 'junit.xml'
    $jsonPath = Join-Path $ReportDir 'report.json'
    $cliArgs += @(
        '-r', 'cli,junit,json',
        '--reporter-junit-export', $junitPath,
        '--reporter-json-export', $jsonPath,
        '--reporter-json-omitAllHeadersAndBody'
    )
    Write-Host "[InkLore] Exporting sanitized JUnit/JSON reports to $ReportDir" -ForegroundColor DarkCyan
}

Write-Host "[InkLore] Running Postman API Automation Suite against $BaseUrl ..." -ForegroundColor Cyan
$postmanExit = 1
try {
    & postman @cliArgs
    $postmanExit = $LASTEXITCODE
} finally {
    if ($ReportDir -and (Get-Command node -ErrorAction SilentlyContinue)) {
        try {
            $env:INKLORE_SCRUB_SECRET = $adminPass
            $scrubScript = @'
const fs = require("fs");
const jsonPath = process.argv[1];
const junitPath = process.argv[2];
const secret = process.env.INKLORE_SCRUB_SECRET || "";
const stripKeys = new Set(["auth", "cookies", "cookie", "header", "headers", "body"]);
function scrub(v) {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (stripKeys.has(k.toLowerCase())) continue;
      out[k] = scrub(val);
    }
    return out;
  }
  return v;
}
if (jsonPath && fs.existsSync(jsonPath)) {
  const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  fs.writeFileSync(jsonPath, JSON.stringify(scrub(parsed), null, 2) + "\n", "utf8");
}
for (const p of [jsonPath, junitPath]) {
  if (!p || !fs.existsSync(p)) continue;
  const txt = fs.readFileSync(p, "utf8");
  const leaked =
    /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(txt) ||
    txt.includes("inklore_creator_refresh") ||
    txt.includes("inklore_admin_refresh") ||
    (secret && txt.includes(secret));
  if (leaked) {
    fs.rmSync(p, { force: true });
    console.error(`[InkLore] Sensitive token/credential detected in ${p}; removed report file.`);
    process.exit(1);
  }
}
'@
            & node -e $scrubScript $jsonPath $junitPath
            if ($LASTEXITCODE -ne 0) {
                $postmanExit = 1
            }
        } finally {
            Remove-Item Env:\INKLORE_SCRUB_SECRET -ErrorAction SilentlyContinue
        }
    }
}
if ($postmanExit -ne 0) {
    exit $postmanExit
}

if ($WithConcurrency) {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        Write-Error "Node.js ('node') is required for -WithConcurrency."
        exit 1
    }
    Write-Host "[InkLore] Running real concurrency race & DB health verification against $BaseUrl ..." -ForegroundColor Cyan
    try {
        $env:INKLORE_VERIFY_ADMIN_EMAIL = $adminEmail
        $env:INKLORE_VERIFY_ADMIN_USERNAME = $adminUser
        $env:INKLORE_VERIFY_ADMIN_PASSWORD = $adminPass
        $env:INKLORE_VERIFY_ADMIN_TENANT = $adminTenant
        & node scripts/verify-api-concurrency.mjs --base-url $BaseUrl
        exit $LASTEXITCODE
    } finally {
        Remove-Item Env:\INKLORE_VERIFY_ADMIN_EMAIL -ErrorAction SilentlyContinue
        Remove-Item Env:\INKLORE_VERIFY_ADMIN_USERNAME -ErrorAction SilentlyContinue
        Remove-Item Env:\INKLORE_VERIFY_ADMIN_PASSWORD -ErrorAction SilentlyContinue
        Remove-Item Env:\INKLORE_VERIFY_ADMIN_TENANT -ErrorAction SilentlyContinue
    }
}

exit 0
