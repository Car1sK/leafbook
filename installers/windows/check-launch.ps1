# Run in a fresh PowerShell process. ShellExecute reads the actual Start menu
# link, including Unicode paths which may be lossy through WScript.Shell.
param(
    [Parameter(Mandatory)][string]$Shortcut,
    [Parameter(Mandatory)][string]$InstallDir
)
$ErrorActionPreference = 'Stop'
$test = [System.IO.Directory]::CreateTempSubdirectory('LeafBook-link-')
$env:STUDY_BOOK_DATA_DIR = Join-Path $test.FullName 'library'
$env:STUDY_BOOK_SECRET_DIR = Join-Path $test.FullName 'preferences'
$env:LOCALAPPDATA = $test.FullName
$env:STUDY_BOOK_OPEN_BROWSER = '0'
$env:STUDY_BOOK_PORT = '0'
$endpoint = Join-Path $env:STUDY_BOOK_DATA_DIR '.study-book-server.json'
[void](New-Item -ItemType Directory -Path $env:STUDY_BOOK_SECRET_DIR)
Set-Content -LiteralPath (Join-Path $env:STUDY_BOOK_SECRET_DIR 'settings.json') -Value '{"proxyMode":"direct","providerMode":"api-key"}' -Encoding utf8NoBOM
$exe = Join-Path $InstallDir 'runtime\node.exe'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Installed Node is missing.' }

$started = Start-Process -FilePath $Shortcut -WindowStyle Hidden -PassThru
try {
    if (-not $started) { throw 'Start menu shortcut did not start a process.' }
    $deadline = [datetime]::UtcNow.AddSeconds(45)
    while (-not (Test-Path -LiteralPath $endpoint -PathType Leaf)) {
        if ($started.HasExited) { throw "LeafBook exited before startup ($($started.ExitCode))." }
        if ([datetime]::UtcNow -gt $deadline) { throw 'Start menu shortcut timed out.' }
        Start-Sleep -Milliseconds 200
    }
    $address = Get-Content -Raw -LiteralPath $endpoint | ConvertFrom-Json
    $health = Invoke-RestMethod -NoProxy -TimeoutSec 10 -Uri "http://127.0.0.1:$($address.port)/api/health"
    if (-not $health.ok -or $health.instanceId -ne $address.instanceId) { throw 'Wrong library opened.' }
    Write-Host 'Start menu shortcut opened the isolated LeafBook library.'
} finally {
    if ($started -and -not $started.HasExited) {
        if ((Get-FileHash -LiteralPath $started.Path).Hash -ne (Get-FileHash -LiteralPath $exe).Hash) {
            throw 'Refusing to stop an unexpected process.'
        }
        $started.Kill()
        if (-not $started.WaitForExit(10000)) { throw 'Test process did not exit.' }
    }
    if ($test.Parent.FullName.TrimEnd('\') -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
        $test.Name.StartsWith('LeafBook-link-') -and -not $test.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
        $test.Delete($true)
    }
}
