#!/bin/bash
# 启动带调试端口的 Chrome (macOS)

echo "🚀 正在启动 Chrome (调试模式)..."

# 检查是否已有 Chrome 在调试端口运行
if lsof -i :9222 > /dev/null 2>&1; then
    echo "⚠️  端口 9222 已被占用，Chrome 可能已在运行"
    echo "💡 如需重启，请先关闭现有 Chrome 进程"
    exit 1
fi

# 使用固定的用户数据目录（保存登录状态）
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME_DIR="$SCRIPT_DIR/chrome-debug-data"
mkdir -p "$CHROME_DIR"

# 启动 Chrome
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
    --remote-debugging-port=9222 \
    --user-data-dir="$CHROME_DIR" \
    --no-first-run \
    --no-default-browser-check \
    > /dev/null 2>&1 &

echo "✅ Chrome 已启动"
echo ""
echo "📌 接下来的步骤:"
echo "   1. 在新打开的 Chrome 中登录雪球: https://xueqiu.com"
echo "   2. 运行采集脚本:"
echo "      node xueqiu-collect-playwright.js --connect"
echo ""
echo "💡 登录状态会保存在 chrome-debug-data 目录，下次启动无需重新登录"
