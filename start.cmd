@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
set "leafbookLanguage="
if not defined STUDY_BOOK_OPEN_BROWSER set "STUDY_BOOK_OPEN_BROWSER=1"
call :run
if "%errorlevel%"=="0" exit /b 0
if not "%STUDY_BOOK_OPEN_BROWSER%"=="0" pause
exit /b 1

:run
cd /d "%~dp0" || exit /b 1
for %%F in (package.json package-lock.json scripts\runtime.mjs) do if not exist "%%F" (
  call :message "文件不完整。请先完整解压压缩包，再双击解压目录中的 start.cmd。" "Some files are missing. Extract the entire archive, then double-click start.cmd in the extracted folder."
  exit /b 1
)
where node.exe >nul 2>&1 || (
  call :message "未找到 Node.js。请到 https://nodejs.org/ 安装 Node.js 24 或更高版本，再重新双击启动。" "Node.js was not found. Install Node.js 24 or later from https://nodejs.org/ and double-click start.cmd again."
  exit /b 1
)
node -e "if (parseInt(process.versions.node, 10) < 24) { console.log('Node.js v' + process.versions.node); process.exitCode = 1 }" || (
  call :message "当前版本过低。请到 https://nodejs.org/ 安装 Node.js 24 或更高版本后重试。" "This version of Node.js is too old. Install Node.js 24 or later from https://nodejs.org/ and try again."
  exit /b 1
)
node scripts\runtime.mjs prepare
set "plan=%errorlevel%"
if not "%plan%"=="0" (
  if not "%plan%"=="2" if not "%plan%"=="3" exit /b 1
  where npm.cmd >nul 2>&1 || (
    call :message "未找到 npm。请重新安装 Node.js 24 或更高版本，勾选随附的 npm 后重试。" "npm was not found. Reinstall Node.js 24 or later with npm selected and try again."
    exit /b 1
  )
  if "%plan%"=="2" (
    call :message "正在按当前版本安装依赖。请保持联网，不要关闭窗口。" "Installing dependencies for this version. Stay connected to the internet and keep this window open."
    call npm.cmd ci --no-audit --no-fund || (
      call :message "安装失败。请检查网络和文件夹写入权限，再双击重试或运行 npm ci --no-audit --no-fund 和 npm run build。" "Installation failed. Check your connection and folder permissions. Double-click start.cmd to retry, or run npm ci --no-audit --no-fund and then npm run build."
      exit /b 1
    )
    node scripts\runtime.mjs installed || exit /b 1
  )
  call :message "正在构建，完成后会自动启动…" "Building LeafBook. It will start automatically when the build finishes."
  call npm.cmd run build || (
    call :message "构建失败。请按上方提示处理，再双击重试或运行 npm run build。" "The build failed. Check the messages above, then double-click start.cmd to retry or run npm run build."
    exit /b 1
  )
)
node --no-warnings=ExperimentalWarning server\dist\index.js
if "%errorlevel%"=="0" exit /b 0
call :message "未能启动。请按上方提示处理后重新双击 start.cmd。" "LeafBook could not start. Check the messages above, then double-click start.cmd again."
exit /b 1

:message
rem Only look up the locale when showing a message, even if Node.js is missing.
if not defined leafbookLanguage (
  set "leafbookLanguage=en"
  rem Get-UICulture can follow the console code page after chcp. Get-Culture matches Node's OS locale.
  "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$locales = @($env:LC_ALL, $env:LC_MESSAGES, $env:LANG, (Get-Culture).Name) -match '^[a-z]{2,3}([-_.@]|$)'; if ($locales[0] -match '^(zh|cmn)([-_.@]|$)') { exit 1 }" >nul 2>&1
  if errorlevel 1 set "leafbookLanguage=zh"
)
if "%leafbookLanguage%"=="zh" (echo [LeafBook] %~1) else echo [LeafBook] %~2
exit /b 0
