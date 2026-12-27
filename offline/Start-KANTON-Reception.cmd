@echo off
setlocal
set "DATA=%LOCALAPPDATA%\KantonHotelReception"
if not exist "%DATA%\device-private.json" (echo Prepare the production device and wait for registration. & pause & exit /b 1)
node "%~dp0canonical-server.mjs" "%DATA%\kanton-production-reception.sqlite" "%DATA%\device-private.json"
pause
