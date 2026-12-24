@echo off
rem Cai dat phan mem Quan ly deadline (chi can chay mot lan, can co Internet).
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo CHUA CO NODE.JS tren may nay.
  echo Hay tai ban LTS tai https://nodejs.org , cai dat xong roi chay lai file nay.
  echo.
  pause
  exit /b 1
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 (
  echo.
  echo Node.js tren may qua cu. Hay cai ban LTS moi nhat tai https://nodejs.org roi chay lai file nay.
  echo.
  pause
  exit /b 1
)
echo Dang tai cac thu vien can thiet, vui long cho...
call npm install --omit=dev --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo CAI DAT LOI. Kiem tra ket noi Internet roi chay lai file nay.
  echo.
  pause
  exit /b 1
)
echo.
echo CAI DAT XONG. Bam dup vao "chay.bat" de mo phan mem.
echo.
pause
