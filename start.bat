@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [Error] Node.js was not found on PATH. Please install Node.js first.
    pause
    exit /b 1
)

powershell -NoProfile -Command "try { $c = New-Object System.Net.Sockets.TcpClient('127.0.0.1', 3847); $c.Close(); exit 0 } catch { exit 1 }" >nul 2>nul
if %errorlevel%==0 (
    echo MyAnki is already running on http://127.0.0.1:3847 - opening browser...
    start "" "http://127.0.0.1:3847"
    exit /b 0
)

echo Starting MyAnki Offline Flashcard App on http://127.0.0.1:3847 ...
echo Keep this window open while studying. Close it when finished.
node server.js --open
if errorlevel 1 (
    echo.
    echo Server exited with an error.
    pause
)
