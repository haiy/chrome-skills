---
name: xueqiu-crawl-ops
description: Run and operate the Xueqiu crawlers in this repository, including hot topics, recent experts feeds, and Google topic search with filters (time range, language, site, pages), export JSON+MD outputs, and trigger jobs via the local Docker HTTP service.
---

# Xueqiu Crawl Ops

Use this skill when the user asks to:
- 抓雪球热点话题、达人消息、或近3天内容
- 做 Google 主题搜索（限定时间、语言、站点、搜索页数）
- 刷新抓取结果并生成 `json + md`
- 用 Docker 服务触发抓取任务

## Local Commands

- 热点话题:
`node xueqiu-hot-topics.js --headless`

- 热点话题（正文增强）:
`node xueqiu-hot-topics.js --headless --full-content --full-content-limit=20`

- 达人近3天:
`node xueqiu-experts-3d.js --headless`

- Google 主题搜索:
`node google-topic-search.js --query="AI 投资" --pages=2 --language=zh-CN --time-range=week --provider=web --headless`

- Google 主题搜索（SerpAPI 稳定模式）:
`SERPAPI_KEY=xxx node google-topic-search.js --query="AI 投资" --site=xueqiu.com --time-range=week --pages=2 --provider=serpapi`

## Docker Service Commands

- 启动服务:
`docker compose up -d --build`

- 健康检查:
`curl -s http://127.0.0.1:3000/health`

- 触发热点抓取:
`curl -s -X POST http://127.0.0.1:3000/run/hot-topics -H 'Content-Type: application/json' -H 'x-api-token: replace-with-your-token' -d '{"headless":true,"days":3,"limit":10}'`

- 触发达人抓取:
`curl -s -X POST http://127.0.0.1:3000/run/experts-3d -H 'Content-Type: application/json' -H 'x-api-token: replace-with-your-token' -d '{"headless":true,"days":3}'`

- 触发 Google 搜索:
`curl -s -X POST http://127.0.0.1:3000/run/google-search -H 'Content-Type: application/json' -H 'x-api-token: replace-with-your-token' -d '{"query":"AI 应用 投资","language":"zh-CN","site":"xueqiu.com","timeRange":"week","pages":2,"provider":"web","headless":true}'`

- 查询任务:
`curl -s http://127.0.0.1:3000/jobs -H 'x-api-token: replace-with-your-token'`

## Output Files

- 热点话题输出:
`xueqiu-data/hot_topics_discussions_YYYY-MM-DD_HH-mm.json`
`xueqiu-data/hot_topics_discussions_YYYY-MM-DD_HH-mm.md`

- 达人近3天输出:
`xueqiu-data/experts_3d_YYYY-MM-DD_HH-mm.json`
`xueqiu-data/experts_3d_YYYY-MM-DD_HH-mm.md`

- Google 搜索输出:
`xueqiu-data/google_topic_search_YYYY-MM-DD_HH-mm.json`
`xueqiu-data/google_topic_search_YYYY-MM-DD_HH-mm.md`

## Operating Notes

- 依赖登录态：`chrome-debug-data/` 必须可用（本地登录后复用）。
- 容器运行时建议挂载:
`./chrome-debug-data:/app/chrome-debug-data`
`./xueqiu-data:/app/xueqiu-data`
- 抓取任务串行执行；服务忙时会返回 `409 service_busy`。
- Google 在 `provider=web` 下可能触发 `/sorry` 验证，建议切换 `provider=serpapi` 并设置 `SERPAPI_KEY`。
