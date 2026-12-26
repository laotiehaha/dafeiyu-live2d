@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
set "ELECTRON_RUN_AS_NODE="
node "scripts\start-pet.cjs" --detach %*
if not errorlevel 1 exit /b 0
if errorlevel 9009 echo [whale-pet-shell] Install Node.js 24 and reopen the terminal.
if /i "%~1"=="--check" exit /b 1
pause
exit /b 1
