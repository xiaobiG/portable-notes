@echo off
setlocal
cd /d "%~dp0"
python start_notes.py
if errorlevel 1 (
  echo.
  echo 启动失败，请确认已安装 Python 3，并检查 8765 端口是否被占用。
  pause
)
