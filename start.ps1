# Background Studio - one-click start for Windows.
#
#   .\start.bat            development mode: backend :8000 + Vite :5173 (hot reload)
#   .\start.bat -Prod      build the UI once and serve everything from http://localhost:8000
#
# First run creates backend\.venv, installs Python + npm packages (a few minutes).
param([switch]$Prod)

$ErrorActionPreference = 'Stop'

# A click or drag inside this window starts a text selection ("Select" in the title), and while
# a console is selecting, every program that writes to it is paused: the editor (Vite) and the
# backend watchdog below would freeze until Esc is pressed. Switch QuickEdit off for this window
# only (copying still works through the window menu: Edit > Mark).
try {
    Add-Type -Namespace BackgroundStudio -Name ConsoleMode -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int n);
[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m);
[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);
'@
    $consoleIn = [BackgroundStudio.ConsoleMode]::GetStdHandle(-10)
    $consoleMode = 0
    if ([BackgroundStudio.ConsoleMode]::GetConsoleMode($consoleIn, [ref]$consoleMode)) {
        # ENABLE_EXTENDED_FLAGS (0x80) on, ENABLE_QUICK_EDIT_MODE (0x40) off
        [void][BackgroundStudio.ConsoleMode]::SetConsoleMode($consoleIn, ($consoleMode -bor 0x80) -band (-bnot 0x40))
    }
}
catch { }  # not a console window (e.g. an IDE): nothing to do
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$backend = Join-Path $root 'backend'
$frontend = Join-Path $root 'frontend'
$py = Join-Path $backend '.venv\Scripts\python.exe'

function Test-Command($name) { return [bool](Get-Command $name -ErrorAction SilentlyContinue) }

function Get-ProcessInfo([int]$id) {
    return Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
}

# If an older copy of this app still holds the port (e.g. a start.bat window that was
# left open), close it. Anything else on the port is reported instead of touched.
function Stop-OldCopy([int]$port, [string]$label, [string[]]$patterns) {
    $listeners = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    foreach ($pid_ in ($listeners | Select-Object -ExpandProperty OwningProcess -Unique)) {
        $proc = Get-ProcessInfo $pid_
        if (-not $proc) { continue }
        $ours = $false
        foreach ($p in $patterns) { if ($proc.CommandLine -like $p) { $ours = $true } }
        if (-not $ours) {
            throw "Port $port is used by another program ($($proc.Name), PID $($proc.ProcessId)). Close it, then run start.bat again."
        }
        # climb to the window / npm process that launched it, so that closes too
        $top = $proc
        for ($i = 0; $i -lt 4; $i++) {
            $parent = Get-ProcessInfo $top.ParentProcessId
            if (-not $parent) { break }
            $match = $false
            foreach ($p in $patterns) { if ($parent.CommandLine -like $p) { $match = $true } }
            if (-not $match) { break }
            $top = $parent
        }
        Write-Host "    closing an older $label that was still running (PID $($top.ProcessId))..." -ForegroundColor Yellow
        & taskkill.exe /PID $top.ProcessId /T /F | Out-Null
    }
    if ($listeners) { Start-Sleep -Milliseconds 800 }
}

$backendPatterns = @('*uvicorn*app.main:app*', '*Background Studio API*')
$editorPatterns = @("*$frontend*vite*", '*/c vite*', '*npm-cli.js*run dev*')

if (-not (Test-Command 'python')) { throw 'Python 3.10-3.13 is required: https://www.python.org/downloads/ (tick "Add to PATH").' }
if (-not (Test-Command 'npm')) { throw 'Node.js 20+ is required: https://nodejs.org/' }

if (-not (Test-Path $py)) {
    Write-Host '==> Creating Python virtual environment (backend\.venv)...' -ForegroundColor Cyan
    python -m venv (Join-Path $backend '.venv')
    & $py -m pip install --upgrade pip
    & $py -m pip install -r (Join-Path $backend 'requirements.txt')
    Write-Host '==> Downloading the default AI model (~170 MB, one time)...' -ForegroundColor Cyan
    Push-Location $backend
    try { & $py download_models.py } finally { Pop-Location }
}

# Settings file for the owner (optional keys). Created once from the blank template.
$envFile = Join-Path $backend '.env'
$envExample = Join-Path $backend '.env.example'
if (-not (Test-Path $envFile) -and (Test-Path $envExample)) { Copy-Item $envExample $envFile }

# Packages added in later versions of the app are installed once, when missing.
& $py -c "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('gradio_client') else 1)"
if ($LASTEXITCODE -ne 0) {
    Write-Host '==> Installing the free cloud AI package (gradio_client, one time)...' -ForegroundColor Cyan
    & $py -m pip install -r (Join-Path $backend 'requirements.txt')
}

if (-not (Test-Path (Join-Path $frontend 'node_modules'))) {
    Write-Host '==> Installing frontend packages...' -ForegroundColor Cyan
    Push-Location $frontend
    try { npm install } finally { Pop-Location }
}

Stop-OldCopy 8000 'backend' $backendPatterns
if (-not $Prod) { Stop-OldCopy 5173 'editor' $editorPatterns }

if ($Prod) {
    Write-Host '==> Building the frontend...' -ForegroundColor Cyan
    Push-Location $frontend
    try { npm run build } finally { Pop-Location }
    Write-Host '==> Open http://localhost:8000  (Ctrl+C to stop)' -ForegroundColor Green
    Start-Process 'http://localhost:8000'
    Push-Location $backend
    try { & $py -m uvicorn app.main:app --host 127.0.0.1 --port 8000 } finally { Pop-Location }
}
else {
    # The backend runs hidden (no window that can be closed or Ctrl+C'd by accident),
    # logs to backend\backend.log, and is restarted automatically if it ever stops.
    $log = Join-Path $backend 'backend.log'
    $outLog = Join-Path $backend 'backend.out.log'
    function Start-Backend {
        $p = Start-Process -PassThru -WindowStyle Hidden -FilePath $py -WorkingDirectory $backend `
            -ArgumentList '-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8000' `
            -RedirectStandardError $log -RedirectStandardOutput $outLog
        $null = $p.Handle # keep the handle so the exit code can be read later
        return $p
    }
    function Wait-Backend($proc) {
        for ($i = 0; $i -lt 60; $i++) {
            Start-Sleep -Milliseconds 500
            try {
                Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:8000/api/health' | Out-Null
                return $true
            }
            catch { }
            if ($proc.HasExited) { return $false }
        }
        return $false
    }

    Write-Host '==> Starting the AI backend on http://127.0.0.1:8000 (runs in the background)...' -ForegroundColor Cyan
    $api = Start-Backend
    if (Wait-Backend $api) { Write-Host '    backend is running.  Log: backend\backend.log' -ForegroundColor Green }
    else {
        Write-Warning 'The backend did not start. Last lines of backend\backend.log:'
        if (Test-Path $log) { Get-Content $log -Tail 15 | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow } }
    }

    Write-Host '==> Starting the editor on http://localhost:5173  (Ctrl+C here stops everything)' -ForegroundColor Green
    $vite = $null
    try {
        # strictPort: fail loudly instead of silently moving to another port
        $vite = Start-Process -PassThru -NoNewWindow -FilePath 'cmd.exe' -WorkingDirectory $frontend `
            -ArgumentList '/c', 'npm run dev -- --strictPort'
        Start-Sleep -Seconds 2
        if (-not $vite.HasExited) { Start-Process 'http://localhost:5173' }

        # Watchdog: keep the backend alive while the editor runs.
        $restarts = 0
        while (-not $vite.HasExited) {
            Start-Sleep -Seconds 2
            if ($api.HasExited) {
                $restarts++
                $exitCode = $api.ExitCode
                # Restart first and report afterwards: printing to this window can be paused (a text
                # selection in it), and the backend must never wait for that.
                Copy-Item $log "$log.previous" -ErrorAction SilentlyContinue
                # wait until the old server has released the port (up to 10 s)
                for ($w = 0; $w -lt 20 -and (Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue); $w++) {
                    Start-Sleep -Milliseconds 500
                }
                $restartError = $null
                try { $api = Start-Backend } catch { $restartError = $_.Exception.Message }  # retried on the next check
                $running = (-not $restartError) -and (Wait-Backend $api)
                Write-Warning "The AI backend stopped (exit code $exitCode). Restart #$restarts. Details: backend\backend.log.previous"
                if ($running) { Write-Host '    backend is running again.' -ForegroundColor Green }
                elseif ($restartError) { Write-Warning "    could not restart it: $restartError" }
                if ($restarts -ge 5) {
                    Write-Warning 'The backend keeps stopping - see backend\backend.log. No more automatic restarts.'
                    break
                }
            }
        }
        if ($vite.HasExited -and $vite.ExitCode -ne 0) {
            Write-Warning 'The editor stopped with an error (see above). Fix it and run start.bat again.'
        }
        if (-not $vite.HasExited) { $vite.WaitForExit() }
    }
    finally {
        # Ctrl+C or closing: stop the editor and the backend together
        if ($vite -and -not $vite.HasExited) { & taskkill.exe /PID $vite.Id /T /F 2>$null | Out-Null }
        if ($api -and -not $api.HasExited) { & taskkill.exe /PID $api.Id /T /F 2>$null | Out-Null }
    }
}
