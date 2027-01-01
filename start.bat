@echo off
rem Double-click to start Background Studio (development mode).
rem Use "start.bat -Prod" to build once and serve everything from http://localhost:8000
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %*
if errorlevel 1 pause
