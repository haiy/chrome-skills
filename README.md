# 雪球大V采集器

采集你关注的雪球大V及其最新帖子。

## 使用方法

```bash
# 1. 安装依赖
npm install

# 2. 启动调试Chrome（首次需要）
npm run chrome

# 3. 在Chrome中登录雪球

# 4. 运行采集
npm start
```

## 输出

- `output/following.json` - 关注的大V列表
- `output/posts.json` - 每位大V的最新100条帖子

## 采集范围

- `关注`、`热门`、`7x24` 只保留最近 3 天的帖子，基于雪球页面的相对时间或时间戳自动判断。
- 每条记录都会在 JSON 中保留 `timeISO`、`timestamp`、`profileUrl`、`collectedAt` 等辅助字段，方便做进一步分析。
- 采集时会智能判断是否还有更多内容（尝试“加载更多/下一页”，并在“没有更多”或多轮无增长时停止）。
- `关注` tab 会在滚动到“最旧可见帖子已早于 3 天”时自动停止，避免无意义继续翻页。

## 调试模式

```bash
# 只测某几个部分（例如只测 7x24）
node xueqiu-crawler.js --only=7x24

# 跳过上次已成功部分，只重测失败项
node xueqiu-crawler.js --focus-failed

# 调整每个 tab 的智能加载上限
node xueqiu-crawler.js --max-load-steps=40
```

- 每次运行会写入 `xueqiu-data/last-run-state.json`，用于 `--focus-failed` 识别哪些部分是 `failed` 需要重测。

## 说明

- 登录状态保存在 `chrome-debug-data` 目录，下次无需重新登录
- 采集过程中会自动保存进度
