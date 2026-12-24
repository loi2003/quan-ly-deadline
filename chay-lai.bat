@echo off
rem Chay lai phan mem sau khi tam dung. Phai bam chuot phai vao file nay va chon "Run as administrator".
net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo Can quyen quan tri. Hay bam CHUOT PHAI vao file nay va chon "Run as administrator".
  echo.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\tu-khoi-dong.ps1" -Action start
echo.
pause
