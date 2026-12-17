@echo off
setlocal
rem Cherry WMS — scheduled wrapper for scripts/take-storage-snapshot.ts (see docs/runbooks/backup-and-restore.md)
rem Exit codes: 0 = OK, 2 = missed snapshot day(s) detected, 1 = execution/DB error
set "SCRIPT_DIR=%~dp0"
if "%LOG_DIR%"=="" set "LOG_DIR=%SCRIPT_DIR%..\backups"
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%"
pushd "%SCRIPT_DIR%.."
echo [%DATE% %TIME%] Running daily storage snapshot + gap check >> "%LOG_DIR%\storage-snapshot.log"
call npx ts-node scripts/take-storage-snapshot.ts --check-gaps --days=7 >> "%LOG_DIR%\storage-snapshot.log" 2>&1
set "RC=%ERRORLEVEL%"
echo [%DATE% %TIME%] Finished with exit code %RC% >> "%LOG_DIR%\storage-snapshot.log"
popd
exit /b %RC%
