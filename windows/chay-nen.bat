@echo off
rem Duoc Windows goi khi may khoi dong (xem bat-tu-khoi-dong.bat). Nhat ky ghi vao data\nhat-ky.log
cd /d "%~dp0.."
if not exist data mkdir data
node --disable-warning=ExperimentalWarning server.js >> "data\nhat-ky.log" 2>&1
