@echo off
rem Chay phan mem trong cua so nay. Dong cua so (hoac bam Ctrl+C) la tat phan mem.
cd /d "%~dp0"
if not exist node_modules (
  echo Chua cai dat. Hay chay "cai-dat.bat" truoc.
  pause
  exit /b 1
)
node --disable-warning=ExperimentalWarning server.js
echo.
echo Phan mem da dung.
pause
