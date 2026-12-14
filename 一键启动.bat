@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 正方教务选课 · 可视化控制台

set "NODE_EXE="
if exist "%~dp0runtime\node.exe" (
    set "NODE_EXE=%~dp0runtime\node.exe"
) else (
    where node >nul 2>&1
    if not errorlevel 1 set "NODE_EXE=node"
)

if "%NODE_EXE%"=="" (
    echo [错误] 未找到内置 runtime\node.exe，且系统未安装 Node.js ^(>= 16^)。
    echo 请安装 Node.js: https://nodejs.org/
    pause
    exit /b 1
)

if not exist "node_modules\playwright\package.json" (
    where npm >nul 2>&1
    if errorlevel 1 (
        echo [错误] 缺少 node_modules 且未检测到 npm，无法自动安装依赖。
        pause
        exit /b 1
    )
    echo [提示] 首次运行，正在安装依赖 ^(npm install^)...
    call npm install
    if errorlevel 1 (
        echo [错误] 依赖安装失败，请检查网络后重试。
        pause
        exit /b 1
    )
)

echo ==================================================
echo   正在打开可视化配置与抢课控制台 ^(Ctrl+C 停止^)
echo ==================================================
"%NODE_EXE%" ui.js
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" (
    echo.
    echo [结束] 控制台异常退出 ^(退出码: %EXIT_CODE%^)
    pause
)
exit /b %EXIT_CODE%
