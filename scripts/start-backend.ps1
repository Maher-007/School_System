<#
  Starts the School Management System backend for manual testing.

      FastAPI   http://localhost:3001   (interactive docs at /docs)
      NestJS    http://localhost:3000   (attendance, marks, report cards)

  Double-click scripts\start-backend.cmd, or run:

      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-backend.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-backend.ps1 -Stop

  Safe to run again at any time. It stops the previous copies of THESE two
  servers first - matched by port and command line, so other projects'
  Node processes are never touched - then starts fresh ones.

  The servers are launched through WMI rather than as children of this
  window. That is deliberate: a child process dies with whatever started it,
  which is how the servers kept disappearing before. Launched this way they
  keep running after this window closes. Stop them with -Stop.

  Kept to plain ASCII on purpose: Windows PowerShell 5.1 reads a script
  without a byte-order mark in the local code page, and a single non-ASCII
  character can break a string literal in ways that are hard to spot.
#>

param([switch]$Stop)

$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
$Logs = Join-Path $Root 'logs'
New-Item -ItemType Directory -Force -Path $Logs | Out-Null

function Step($text) { Write-Host ""; Write-Host $text -ForegroundColor Cyan }
function Ok($text)   { Write-Host "   $text" -ForegroundColor Green }
function Warn($text) { Write-Host "   $text" -ForegroundColor Yellow }
function Fail($text) { Write-Host "   $text" -ForegroundColor Red; exit 1 }

function Wait-Until([int]$seconds, [scriptblock]$check) {
    $deadline = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $deadline) {
        try { if (& $check) { return $true } } catch { }
        Start-Sleep -Seconds 2
    }
    return $false
}

function Test-Ready([string]$url) {
    try {
        $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
        return $response.StatusCode -eq 200
    } catch {
        return $false
    }
}

function Stop-Servers {
    $stopped = 0

    # FastAPI: matched by its exact command line, so nothing else is touched.
    Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
        Where-Object { $_.CommandLine -like '*uvicorn*app.main:app*--port 3001*' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $stopped++ }

    # NestJS: only a process LISTENING on 3000, and only if it is this
    # project's server. Another program on 3000 is reported, never killed.
    $owners = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($procId in $owners) {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$procId"
        if ($proc -and $proc.CommandLine -like '*dist*main*') {
            Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
            $stopped++
        } elseif ($proc) {
            Fail "Port 3000 is in use by another program ($($proc.Name), PID $procId). Close it and run this again."
        }
    }

    # The cmd.exe wrappers that held the log redirection.
    Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" |
        Where-Object { $_.CommandLine -like '*logs\fastapi.log*' -or $_.CommandLine -like '*logs\nestjs.log*' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

    return $stopped
}

function Start-Detached([string]$commandLine, [string]$directory, [uint16]$show = 0) {
    # WMI creates the process as a child of the WMI service, not of this
    # window, so it outlives whatever ran this script. ShowWindow: 0 hidden,
    # 1 normal.
    $startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = $show } -ClientOnly
    $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine               = $commandLine
        CurrentDirectory          = $directory
        ProcessStartupInformation = $startup
    }
    if ($result.ReturnValue -ne 0) {
        Fail "Could not start: $commandLine (WMI returned $($result.ReturnValue))"
    }
}

# -- -Stop: stop and leave ------------------------------------------------------

if ($Stop) {
    Step 'Stopping the backend'
    $count = Stop-Servers
    Ok "stopped ($count server process(es))"
    exit 0
}

# -- 1. Docker -----------------------------------------------------------------

Step '1. Docker (Redis for the NestJS server, Postgres for the test suite)'

function Test-Docker { docker info --format '{{.ServerVersion}}' *> $null; return ($LASTEXITCODE -eq 0) }

if (-not (Test-Docker)) {
    $desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (-not (Test-Path $desktop)) {
        Fail "Docker Desktop is not running, and was not found at $desktop"
    }
    Warn 'Docker Desktop is not running - starting it (this can take a minute or two)...'
    # Detached for the same reason as the servers: started as a child of this
    # window, Docker could go down with it.
    Start-Detached "`"$desktop`"" (Split-Path -Parent $desktop) 1
    if (-not (Wait-Until 240 { Test-Docker })) {
        Fail 'Docker did not become ready within 4 minutes. Open Docker Desktop and check it.'
    }
}
Ok 'Docker is running'

Push-Location $Root
docker compose up -d postgres redis *> $null
$composeExit = $LASTEXITCODE
Pop-Location
if ($composeExit -ne 0) { Fail 'Could not start sms-postgres / sms-redis. Try: docker compose up -d' }

function Test-Healthy([string]$name) {
    return ((docker inspect -f '{{.State.Health.Status}}' $name 2>$null) -eq 'healthy')
}
if (-not (Wait-Until 120 { (Test-Healthy 'sms-redis') -and (Test-Healthy 'sms-postgres') })) {
    Fail 'sms-redis or sms-postgres did not report healthy within 2 minutes.'
}
Ok 'sms-redis and sms-postgres are healthy'

# -- 2. Stop the old copies ----------------------------------------------------

Step '2. Stopping any previous copies of these two servers'
$count = Stop-Servers
if ($count -gt 0) { Ok "stopped $count old process(es)" } else { Ok 'none were running' }
Start-Sleep -Seconds 2

# -- 3. Build NestJS -----------------------------------------------------------

Step '3. Building the NestJS server'
$buildLog = Join-Path $Logs 'nestjs-build.log'
Push-Location (Join-Path $Root 'backend')
& $env:ComSpec /c "npm run build > `"$buildLog`" 2>&1"
$buildExit = $LASTEXITCODE
Pop-Location
if ($buildExit -ne 0) { Fail "Build failed - see logs\nestjs-build.log" }
Ok 'built'

# -- 4. Start both servers -----------------------------------------------------

Step '4. Starting the servers'

$python = Join-Path $Root '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) { Fail "Python virtual environment not found at $python" }

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Fail 'node was not found on PATH.' }

$fastapiLog = Join-Path $Logs 'fastapi.log'
$nestLog    = Join-Path $Logs 'nestjs.log'

# Both servers read the repository's .env themselves. A process created by
# WMI does not inherit this window's environment, so a stray DATABASE_URL set
# here cannot silently override the file.
Start-Detached "`"$env:ComSpec`" /c `"`"$python`" -m uvicorn app.main:app --host 127.0.0.1 --port 3001 > `"$fastapiLog`" 2>&1`"" (Join-Path $Root 'api')
Start-Detached "`"$env:ComSpec`" /c `"`"$node`" dist\main.js > `"$nestLog`" 2>&1`"" (Join-Path $Root 'backend')

if (-not (Wait-Until 90 { Test-Ready 'http://127.0.0.1:3001/readyz' })) {
    Warn 'FastAPI did not become ready. Last lines of logs\fastapi.log:'
    Get-Content $fastapiLog -Tail 15 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "      $_" }
    exit 1
}
Ok 'FastAPI is ready on 3001'

if (-not (Wait-Until 90 { Test-Ready 'http://127.0.0.1:3000/readyz' })) {
    Warn 'NestJS did not become ready. Last lines of logs\nestjs.log:'
    Get-Content $nestLog -Tail 15 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "      $_" }
    exit 1
}
Ok 'NestJS is ready on 3000'

# -- Done ----------------------------------------------------------------------

Write-Host ''
Write-Host '   Backend is running.' -ForegroundColor Green
Write-Host ''
Write-Host '     Interactive docs   http://localhost:3001/docs'
Write-Host '     FastAPI            http://localhost:3001/api/v1'
Write-Host '     NestJS             http://localhost:3000/api/v1'
Write-Host ''
Write-Host '     Sign in as ADMIN:  +233200000002  /  DevAdmin!2026'
Write-Host ''
Write-Host '     Logs:  logs\fastapi.log  and  logs\nestjs.log'
Write-Host '     Stop:  scripts\start-backend.ps1 -Stop'
Write-Host ''
