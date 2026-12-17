@echo off
setlocal
rem Cherry WMS — scheduled wrapper for scripts/backup-db.sh (see docs/runbooks/backup-and-restore.md)
set "SCRIPT_DIR=%~dp0"
if "%BACKUP_DIR%"=="" set "BACKUP_DIR=%SCRIPT_DIR%..\backups"
if not exist "%BACKUP_DIR%" mkdir "%BACKUP_DIR%"
bash -l "%SCRIPT_DIR%backup-db.sh" >> "%BACKUP_DIR%\backup.log" 2>&1
exit /b %ERRORLEVEL%
