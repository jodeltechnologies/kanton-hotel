@echo off
setlocal
where node.exe >nul 2>nul || (echo Install Node.js 24 or newer first. & pause & exit /b 1)
set "DATA=%LOCALAPPDATA%\KantonHotelPilot"
set "DB=%DATA%\kanton-synthetic-pilot.sqlite"
if not exist "%DATA%" mkdir "%DATA%"
node "%~dp0pilot-setup.mjs" "%DB%" || (pause & exit /b 1)
echo.
echo Open http://127.0.0.1:3840 in your browser.
echo Keep this window open. TEST RECORDS ONLY.
node "%~dp0local-server.mjs" "%DB%"
pause
