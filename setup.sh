#!/usr/bin/env bash
set -e

echo "=========================================="
echo "  lolook-bot 一键安装"
echo "=========================================="
echo ""

# ---- Step 1: 检查 Node.js ----
if ! command -v node &> /dev/null; then
  echo "❌ 未找到 Node.js，请先安装 Node.js >= 22"
  echo "   https://nodejs.org/"
  exit 1
fi
echo "✅ Node.js $(node -v)"

# ---- Step 2: 安装 OpenClaw (全局) ----
if ! command -v openclaw &> /dev/null; then
  echo ""
  echo "📦 安装 OpenClaw Gateway..."
  npm install -g openclaw
  echo "✅ OpenClaw 安装完成"
else
  echo "✅ OpenClaw 已安装 ($(openclaw --version 2>/dev/null || echo 'ok'))"
fi

# ---- Step 3: 安装项目依赖 ----
echo ""
echo "📦 安装 lolook-bot 依赖..."
npm install
echo "✅ 依赖安装完成"

# ---- Step 4: 配置环境变量 ----
if [ ! -f .env ]; then
  echo ""
  echo "⚙️  配置环境变量..."
  cp .env.example .env
  echo "   已创建 .env 文件，请编辑填入你的 API Key："
  echo "   - TELEGRAM_BOT_TOKEN (从 @BotFather 获取)"
  echo "   - DEEPSEEK_API_KEY 或 OPENAI_API_KEY"
  echo ""
  echo "   编辑完后重新运行此脚本，或直接执行下一步。"
  read -p "   按回车继续..."
else
  echo "✅ .env 已存在"
fi

# ---- Step 5: 启动 OpenClaw Gateway ----
echo ""
echo "🚀 启动 OpenClaw Gateway (端口 18789)..."
openclaw gateway --port 18789 &
OPENCLAW_PID=$!
sleep 3

if curl -s http://127.0.0.1:18789/health > /dev/null 2>&1; then
  echo "✅ OpenClaw Gateway 已启动 (PID: $OPENCLAW_PID)"
else
  echo "⚠️  OpenClaw Gateway 可能未成功启动，请手动检查"
fi

# ---- Step 6: 启动 lolook API ----
echo ""
echo "🚀 启动 lolook-bot API (端口 ${PORT:-8787})..."
npm run start:api &
LOLOOK_PID=$!
sleep 2

if curl -s http://127.0.0.1:${PORT:-8787}/api/health > /dev/null 2>&1; then
  echo "✅ lolook-bot API 已启动 (PID: $LOLOOK_PID)"
else
  echo "⚠️  lolook-bot API 可能未成功启动，请手动检查"
fi

# ---- 完成 ----
echo ""
echo "=========================================="
echo "  安装完成！"
echo "=========================================="
echo ""
echo "  运行中的服务:"
echo "  - OpenClaw Gateway:  http://127.0.0.1:18789"
echo "  - lolook-bot API:    http://127.0.0.1:${PORT:-8787}"
echo "  - Web Dashboard:     http://127.0.0.1:${PORT:-8787} (API 端口)"
echo ""
echo "  下一步:"
echo "  1. 在 OpenClaw 中配置 Telegram Channel"
echo "  2. 打开浏览器访问 Dashboard"
echo "  3. 选择规则模板 (Web3 / 通用)"
echo "  4. 在沙盒中测试消息处理"
echo ""
echo "  停止服务:"
echo "  kill $OPENCLAW_PID $LOLOOK_PID"
