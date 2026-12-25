@echo off
cd /d "%~dp0"
set "BOTC_REQUIRE_AUTH=1"
set "PORT=3466"
set "NODE=node"
where node >nul 2>nul || set "NODE=C:\Program Files\Tuanjie\Tuanjie AI\Tuanjie Cowork\cli\bin\win32-x64\node.exe"
start "" /min powershell.exe -NoProfile -Command "Start-Sleep -Seconds 2; Start-Process http://127.0.0.1:3466/player.html"
"%NODE%" server.js
pause
