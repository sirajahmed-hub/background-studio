# Builds the Windows desktop app:
#   packaging\dist\BackgroundStudio\BackgroundStudio.exe   (copy the whole folder to any PC)
#   packaging\dist\BackgroundStudio-windows.zip            (the same folder, zipped)
# Needs the development setup (start.bat run once). Takes a few minutes.
#   .\packaging\build_exe.ps1            build and zip
#   .\packaging\build_exe.ps1 -NoZip     build only
#   -Out dist-new                         build into packaging\dist-new instead (while the app in dist is running)
param([switch]$NoZip, [string]$Out = 'dist')
$ErrorActionPreference = 'Stop'
$pack = $PSScriptRoot
$root = Split-Path -Parent $pack
$backend = Join-Path $root 'backend'
$frontend = Join-Path $root 'frontend'
$py = Join-Path $backend '.venv\Scripts\python.exe'
if (-not (Test-Path $py)) { throw 'Run start.bat once first (it creates backend\.venv).' }

# Runs a program and stops on a non-zero exit code. Its progress lines on stderr are not errors
# (Windows PowerShell 5.1 would otherwise stop at the first one when the output is redirected).
function Invoke-Step([string]$what, [scriptblock]$block) {
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $block 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $saved }
    if ($LASTEXITCODE -ne 0) { throw "$what failed (exit code $LASTEXITCODE)" }
}

Write-Host '==> Building the editor (npm run build)...' -ForegroundColor Cyan
Push-Location $frontend
try { Invoke-Step 'npm run build' { npm run build } } finally { Pop-Location }

Write-Host '==> Checking the AI models to bundle...' -ForegroundColor Cyan
Push-Location $backend
try { Invoke-Step 'Model download' { & $py download_models.py isnet-general-use lama } } finally { Pop-Location }
$isnet = @(
    (Join-Path $env:USERPROFILE '.rembg\models\isnet-general-use\isnet-general-use.onnx'),
    (Join-Path $env:USERPROFILE '.u2net\isnet-general-use.onnx')
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $isnet) { throw 'The ISNet model was not found after downloading.' }
$env:BS_ISNET = $isnet
$env:BS_LAMA = Join-Path $backend 'models\lama_fp32.onnx'

Write-Host '==> Packaging tools...' -ForegroundColor Cyan
Invoke-Step 'Installing PyInstaller' { & $py -m pip install --quiet --disable-pip-version-check pyinstaller }
Invoke-Step 'Drawing the icon' { & $py (Join-Path $pack 'make_icon.py') }

Write-Host '==> Building BackgroundStudio.exe (several minutes)...' -ForegroundColor Cyan
Invoke-Step 'PyInstaller' {
    & $py -m PyInstaller --noconfirm --clean --log-level WARN `
        --distpath (Join-Path $pack $Out) --workpath (Join-Path $pack 'build') `
        (Join-Path $pack 'background_studio.spec')
}

$app = Join-Path $pack "$Out\BackgroundStudio"
Copy-Item (Join-Path $pack 'README-desktop.txt') (Join-Path $app 'README.txt') -Force
if (-not $NoZip) {
    Write-Host '==> Zipping...' -ForegroundColor Cyan
    $zip = Join-Path $pack "$Out\BackgroundStudio-windows.zip"
    if (Test-Path $zip) { Remove-Item $zip -Force }
    Invoke-Step 'Zipping' { & $py -c "import shutil, sys; shutil.make_archive(sys.argv[1][:-4], 'zip', sys.argv[2], 'BackgroundStudio')" $zip (Join-Path $pack $Out) }
}
$size = [math]::Round(((Get-ChildItem $app -Recurse | Measure-Object Length -Sum).Sum) / 1MB)
Write-Host "Done: $app ($size MB)" -ForegroundColor Green
