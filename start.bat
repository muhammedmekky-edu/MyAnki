@echo off
setlocal
cd /d "%~dp0"

set "NODE_EXE=node.exe"
if exist "%~dp0runtime\node.exe" (
    set "NODE_EXE=%~dp0runtime\node.exe"
) else (
    where node.exe >nul 2>nul
    if errorlevel 1 (
        echo [Error] Node.js was not found. Install Node.js or use the Windows portable ZIP.
        pause
        exit /b 1
    )
)

powershell -NoProfile -Command "try { $c = New-Object System.Net.Sockets.TcpClient('127.0.0.1', 3847); $c.Close(); exit 0 } catch { exit 1 }" >nul 2>nul
if %errorlevel%==0 (
    echo MyAnki is already running on http://127.0.0.1:3847 - opening browser...
    start "" "http://127.0.0.1:3847"
    exit /b 0
)

echo Starting MyAnki Offline Flashcard App on http://127.0.0.1:3847 ...
echo Keep this window open while studying. Close it when finished.
"%NODE_EXE%" server.js --open
if errorlevel 1 (
    echo.
    echo Server exited with an error.
    pause
)
