@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo [错误] 未找到 .venv 虚拟环境，请先按说明安装依赖。
  pause
  exit /b 1
)
echo 正在启动新歌热度预测网站...
echo 启动完成后请在浏览器访问： http://127.0.0.1:8000
echo 首次启动会加载模型并初始化音频引擎（约十几秒），按 Ctrl+C 可停止服务。
start "" /b cmd /c "timeout /t 12 /nobreak >nul & start http://127.0.0.1:8000"
".venv\Scripts\python.exe" -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8000
pause
