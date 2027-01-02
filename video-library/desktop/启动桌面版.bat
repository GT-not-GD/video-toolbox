@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 没找到 Node.js。请先安装 Node.js 20 或更新版本：https://nodejs.org/
  echo 安装完成后重新双击本文件。
  pause
  exit /b 1
)
if not exist "node_modules\electron" (
  echo 首次运行，正在安装依赖（需要联网，约 1-3 分钟）...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo 依赖安装失败，请检查网络后重试。
    pause
    exit /b 1
  )
)
echo 正在启动「我的影片整理库」桌面版...
call npm start
if errorlevel 1 (
  echo 启动失败，上面的报错信息可以截图发给我。
  pause
)
