#!/bin/sh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "没找到 Node.js。请先安装 Node.js 20 或更新版本：https://nodejs.org/"
  read -r _ 2>/dev/null || true
  exit 1
fi
if [ ! -d node_modules/electron ]; then
  echo "首次运行，正在安装依赖（需要联网，约 1-3 分钟）..."
  npm install --no-audit --no-fund || { echo "依赖安装失败"; read -r _ 2>/dev/null || true; exit 1; }
fi
echo "正在启动「我的影片整理库」桌面版..."
npm start
