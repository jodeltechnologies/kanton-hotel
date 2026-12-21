@echo off
setlocal
where node.exe >nul 2>nul || (echo Install Node.js 24 or newer first. & pause & exit /b 1)
set "DATA=%LOCALAPPDATA%\KantonHotelPilot"
set "DB=%DATA%\kanton-synthetic-pilot.sqlite"
if not exist "%DATA%" mkdir "%DATA%"
node "%~dp0pilot-setup.mjs" "%DB%" || (pause & exit /b 1)
node "%~dp0pilot-device.mjs" "%DB%" || (pause & exit /b 1)
explorer "%DATA%"
pause
