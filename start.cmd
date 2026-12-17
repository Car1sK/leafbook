@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
if not defined STUDY_BOOK_OPEN_BROWSER set "STUDY_BOOK_OPEN_BROWSER=1"
call :run
if "%errorlevel%"=="0" exit /b 0
if not "%STUDY_BOOK_OPEN_BROWSER%"=="0" pause
exit /b 1

:run
cd /d "%~dp0" || exit /b 1
for %%F in (package.json package-lock.json scripts\runtime.mjs) do if not exist "%%F" (
  echo [LeafBook] 文件不完整。请先完整解压压缩包，再双击解压目录中的 start.cmd。
  exit /b 1
)
where node.exe >nul 2>&1 || (
  echo [LeafBook] 未找到 Node.js。请到 https://nodejs.org/ 安装 Node.js 24 或更高版本，再重新双击启动。
  exit /b 1
)
node -e "if (parseInt(process.versions.node, 10) < 24) { console.log('Node.js v' + process.versions.node); process.exitCode = 1 }" || (
  echo [LeafBook] 当前版本过低。请到 https://nodejs.org/ 安装 Node.js 24 或更高版本后重试。
  exit /b 1
)
node scripts\runtime.mjs prepare
set "plan=%errorlevel%"
if not "%plan%"=="0" (
  if not "%plan%"=="2" if not "%plan%"=="3" exit /b 1
  where npm.cmd >nul 2>&1 || (
    echo [LeafBook] 未找到 npm。请重新安装 Node.js 24 或更高版本，勾选随附的 npm 后重试。
    exit /b 1
  )
  if "%plan%"=="2" (
    echo [LeafBook] 正在按当前版本安装依赖。请保持联网，不要关闭窗口。
    call npm.cmd ci --no-audit --no-fund || (
      echo [LeafBook] 安装失败。请检查网络和文件夹写入权限，再双击重试或运行 npm ci --no-audit --no-fund 和 npm run build。
      exit /b 1
    )
    node scripts\runtime.mjs installed || exit /b 1
  )
  echo [LeafBook] 正在构建，完成后会自动启动…
  call npm.cmd run build || (
    echo [LeafBook] 构建失败。请按上方提示处理，再双击重试或运行 npm run build。
    exit /b 1
  )
)
node --no-warnings=ExperimentalWarning server\dist\index.js
if "%errorlevel%"=="0" exit /b 0
echo [LeafBook] 未能启动。请按上方提示处理后重新双击 start.cmd。
exit /b 1
