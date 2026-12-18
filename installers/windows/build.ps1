# Run from the repository root after assembling dist/payload and dist/art.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Invoke-SilentSetup([string]$Executable, [string[]]$Options = @()) {
    $arguments = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') + $Options
    $process = Start-Process -FilePath $Executable -ArgumentList $arguments -WorkingDirectory $PWD.Path -WindowStyle Hidden -PassThru -Wait
    if ($process.ExitCode -ne 0) {
        throw "$(Split-Path -Leaf $Executable) exited with code $($process.ExitCode)."
    }
}

$version = (Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a numeric release version in package.json.' }
$payload = (Get-Item -LiteralPath 'dist/payload').FullName
$installer = Join-Path $PWD.Path "dist/out/LeafBook-$version-Windows-x64-Setup.exe"
$compiler = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'
if (-not (Test-Path -LiteralPath $compiler)) {
    $compiler = (Get-Command ISCC.exe -CommandType Application).Source
}
& $compiler /Q "/DAppVersion=$version" (Join-Path $PSScriptRoot 'LeafBook.iss')
if ($LASTEXITCODE -ne 0) { throw "Inno Setup compilation failed ($LASTEXITCODE)." }

# A previous installation could redirect setup or merge the uninstall log.
$key = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\LeafBook_is1'
$registration = "HKCU:\$key"
if ((Test-Path -LiteralPath $registration) -or (Test-Path -LiteralPath "HKLM:\$key")) {
    throw 'LeafBook is already installed. Run the installer test on a clean runner.'
}

$temp = [System.IO.Directory]::CreateTempSubdirectory('LeafBook 安装测试-')
$installDir = Join-Path $temp.FullName 'LeafBook'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) $temp.Name 'LeafBook.lnk'
$uninstaller = Join-Path $installDir 'unins000.exe'
Invoke-SilentSetup $installer @(
    '/SP-', '/NOCLOSEAPPLICATIONS', '/RESTARTEXITCODE=3010', '/TASKS=!desktopicon',
    ('/DIR="{0}"' -f $installDir), ('/GROUP="{0}"' -f $temp.Name)
)

# Only invoke the known executable in our fresh directory, never a registry command.
$entry = Get-ItemProperty -LiteralPath $registration
if ($entry.InstallLocation.TrimEnd('\') -ne $installDir -or $entry.UninstallString.Trim('"') -ne $uninstaller) {
    throw 'Unexpected LeafBook installation location. Refusing to uninstall.'
}
try {
    if ($entry.DisplayVersion -ne $version -or -not (Test-Path -LiteralPath "$installDir\LeafBook.ico" -PathType Leaf)) {
        throw 'Incorrect installed version or missing application icon.'
    }
    foreach ($file in Get-ChildItem -LiteralPath $payload -File -Recurse -Force) {
        $relative = [IO.Path]::GetRelativePath($payload, $file.FullName)
        $target = Join-Path $installDir $relative
        if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $target).Hash) {
            throw "Installed file differs from payload: $relative"
        }
    }

    if (-not (Test-Path -LiteralPath $shortcut -PathType Leaf)) { throw 'Missing Start menu shortcut.' }
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    if ($link.TargetPath -ne "$installDir\runtime\node.exe" -or
        $link.Arguments -cne ('--no-warnings=ExperimentalWarning "{0}\launcher.mjs"' -f $installDir) -or
        $link.WorkingDirectory -ne $installDir -or
        $link.IconLocation -notlike "$installDir\LeafBook.ico,*" -or $link.WindowStyle -ne 1) {
        throw 'Incorrect Start menu shortcut.'
    }

    & node installers/smoke.mjs $installDir
    if ($LASTEXITCODE -ne 0) { throw "Installed LeafBook smoke test failed ($LASTEXITCODE)." }
} finally {
    Invoke-SilentSetup $uninstaller
    foreach ($path in @($registration, $shortcut, $installDir)) {
        if (Test-Path -LiteralPath $path) { throw "Uninstall did not remove $path" }
    }
    $temp.Delete()
}
Write-Host "Verified $(Split-Path -Leaf $installer)"
