@echo off
setlocal
where node.exe >nul 2>nul || (echo Node.js 24 is required. & pause & exit /b 1)
set "DATA=%LOCALAPPDATA%\KantonHotelReception"
node "%~dp0prepare-canonical-device.mjs" "%DATA%" production || (pause & exit /b 1)
explorer "%DATA%"
pause
