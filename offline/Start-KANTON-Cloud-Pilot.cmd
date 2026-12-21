@echo off
setlocal
set "KANTON_PILOT_DEVICE_FILE=%LOCALAPPDATA%\KantonHotelPilot\device-private.json"
if not exist "%KANTON_PILOT_DEVICE_FILE%" (echo Prepare and register the staging device first. & pause & exit /b 1)
call "%~dp0Start-KANTON-Pilot.cmd"
