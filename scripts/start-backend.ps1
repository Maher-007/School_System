<#
  Starts the School Management System backend for manual testing.

      FastAPI   http://localhost:3001   (interactive docs at /docs)

  FastAPI now serves every route, so the NestJS server is no longer started.
  The backend\ folder stays: the database migrations and seed scripts live
  there. A NestJS server left running from before is still stopped by -Stop.

  Double-click scripts\start-backend.cmd, or run:

      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-backend.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-backend.ps1 -Stop
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-backend.ps1 -Local

  -Local runs against the database in this machine's Docker (LOCAL_DATABASE_URL
  in .env) instead of the hosted one - for when Supabase is paused. Same
  server, same port, different data. scripts\start-backend-local.cmd does it
  with a double-click.

  Safe to run again at any time. It stops the previous copy of this server
  first - matched by port and command line, so other projects' processes are
  never touched - then starts a fresh one.

  The server is launched through WMI rather than as a child of this window.
  That is deliberate: a child process dies with whatever started it, which is
  how the servers kept disappearing before. Launched this way it keeps
  running after this window closes. Stop it with -Stop.

  Kept to plain ASCII on purpose: Windows PowerShell 5.1 reads a script
  without a byte-order mark in the local code page, and a single non-ASCII
  character can break a string literal in ways that are hard to spot.
#>

param([switch]$Stop, [switch]$Local)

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
        # Anything else on 3000 is left alone: nothing here needs that port now.
        if ($proc -and $proc.CommandLine -like '*dist*main*') {
            Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
            $stopped++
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

Step '1. Docker (the local Postgres the test suite runs against)'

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
docker compose up -d postgres *> $null
$composeExit = $LASTEXITCODE
Pop-Location
if ($composeExit -ne 0) { Fail 'Could not start sms-postgres. Try: docker compose up -d postgres' }

function Test-Healthy([string]$name) {
    return ((docker inspect -f '{{.State.Health.Status}}' $name 2>$null) -eq 'healthy')
}
if (-not (Wait-Until 120 { Test-Healthy 'sms-postgres' })) {
    Fail 'sms-postgres did not report healthy within 2 minutes.'
}
Ok 'sms-postgres is healthy'

# -- 2. Stop the old copies ----------------------------------------------------

Step '2. Stopping any previous copies of the server'
$count = Stop-Servers
if ($count -gt 0) { Ok "stopped $count old process(es)" } else { Ok 'none were running' }
Start-Sleep -Seconds 2

# -- 3. Start the server -------------------------------------------------------

Step '3. Starting the server'

$python = Join-Path $Root '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) { Fail "Python virtual environment not found at $python" }

$fastapiLog = Join-Path $Logs 'fastapi.log'

# The server reads the repository's .env itself. A process created by WMI
# does not inherit this window's environment, so a stray DATABASE_URL set
# here cannot silently override the file. -Local passes one setting, the
# NAME of the choice, never a connection string: the password stays in .env.
$choose = if ($Local) { 'set "SMS_DATABASE=local" && ' } else { '' }
Start-Detached "`"$env:ComSpec`" /c `"$choose`"$python`" -m uvicorn app.main:app --host 127.0.0.1 --port 3001 --no-server-header > `"$fastapiLog`" 2>&1`"" (Join-Path $Root 'api')

if (-not (Wait-Until 90 { Test-Ready 'http://127.0.0.1:3001/readyz' })) {
    Warn 'FastAPI did not become ready. Last lines of logs\fastapi.log:'
    Get-Content $fastapiLog -Tail 15 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "      $_" }
    exit 1
}
Ok 'FastAPI is ready on 3001'

# -- Done ----------------------------------------------------------------------

Write-Host ''
Write-Host '   Backend is running.' -ForegroundColor Green
Write-Host ''
Write-Host '     Interactive docs   http://localhost:3001/docs'
Write-Host '     API                http://localhost:3001/api/v1'
if ($Local) {
    Write-Host '     Database           LOCAL (Docker, sms) - not Supabase' -ForegroundColor Yellow
} else {
    Write-Host '     Database           as DATABASE_URL in .env'
}
Write-Host ''
Write-Host '     Sign in as ADMIN:  +233200000002  /  DevAdmin!2026'
Write-Host '     ...then the code:  scripts\dev-code.cmd'
Write-Host ''
Write-Host '     Log:   logs\fastapi.log'
Write-Host '     Stop:  scripts\start-backend.ps1 -Stop'
Write-Host ''
