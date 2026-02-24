---
name: clash-verge-proxy-ops
description: Operate local Clash Verge proxies in this workspace: check current provider/node, list groups and nodes, run latency tests, and switch proxy group targets safely via clash-verge-proxy-tool.js.
---

# Clash Verge Proxy Ops

Use this skill when the user asks to:
- 查看当前在用哪个订阅/节点
- 查看代理组与可选节点
- 测速（单节点或整组）
- 切换代理节点

## Commands

- 状态与分组:
`node clash-verge-proxy-tool.js status`
`node clash-verge-proxy-tool.js list`

- 查看分组节点:
`node clash-verge-proxy-tool.js nodes --group=GLOBAL`
`node clash-verge-proxy-tool.js nodes --group=FlyintPro`

- 测速:
`node clash-verge-proxy-tool.js test --name=agogogo`
`node clash-verge-proxy-tool.js fastest --group=FlyintPro --limit=20 --dry-run`

- 切换:
`node clash-verge-proxy-tool.js switch --group=FlyintPro --to="🇭🇰 Hongkong 077" --test`

## Operational Rules

1. Default to read-only actions (`status/list/nodes/test/fastest --dry-run`) unless the user explicitly asks to switch.
2. When asked "current node/provider", report both:
- selector current node (e.g. `GLOBAL` / `FlyintPro`)
- active connection chain from `/connections` when available (actual routed node)
3. Before switching, verify target exists in group candidates.
4. After switching, run a quick delay test and report result.
5. If controller TCP is unavailable, rely on Unix socket auto-detection (`/tmp/verge/verge-mihomo.sock`).

## Useful Flags

- `--group=...` 代理组名
- `--to=...` 目标节点
- `--url=...` 测速 URL
- `--timeout=...` 超时毫秒
- `--limit=...` 最多测速节点数
- `--dry-run` 只评估不切换
- `--include-direct` 把 DIRECT/REJECT 纳入 fastest 测试
