# 雪球抓取项目（Crawler + Docker Service + Skill）

这个仓库现在包含三类能力：
- 本地脚本抓取（热点、达人、全站多 tab）
- Docker HTTP 服务化触发抓取
- 多客户端 Skill 支持（Codex / OpenClaw / Claude）

## 核心脚本

- `xueqiu-hot-topics.js`：雪球首页热门话题抓取，输出 `JSON + MD`
- `xueqiu-experts-3d.js`：关注时间线中“达人”近 3 天消息，输出 `JSON + MD`
- `google-topic-search.js`：Google 主题搜索（支持语言/站点/时间/页数），输出 `JSON + MD`
- `clash-verge-proxy-tool.js`：本机 Clash Verge 代理分组切换与测速
- `xueqiu-crawler.js`：多 tab 通用抓取（热股榜/关注/热门/7x24）
- `xueqiu-service.js`：HTTP 服务，异步触发抓取任务
- `youtube-download-transcribe.js`：下载 YouTube 音频并转录，输出 `JSON + MD + TXT`

## 本地运行

```bash
# 1) 安装依赖
npm install

# 2) 首次登录雪球（写入 chrome-debug-data）
npm run chrome

# 3) 运行抓取
npm run hot-topics -- --headless
npm run experts-3d -- --headless
npm run google-search -- --query="AI 投资" --pages=2 --language=zh-CN --time-range=week
npm run clash-proxy -- status
OPENAI_API_KEY=xxx npm run youtube-transcribe -- --url="https://www.youtube.com/watch?v=dQw4w9WgXcQ"
```

## 常用参数

```bash
# 热点：抓正文增强（默认不抓详情页正文）
npm run hot-topics -- --headless --full-content --full-content-limit=20

# 达人：控制时间范围和步数
npm run experts-3d -- --headless --days=3 --max-steps=500

# Google 主题搜索：按站点+时间+语言
npm run google-search -- --query="固态电池 产业链" --site=xueqiu.com --time-range=month --pages=3 --language=zh-CN

# Google 自定义时间段
npm run google-search -- --query="半导体 景气度" --date-from=2026-02-01 --date-to=2026-02-23 --pages=2

# YouTube 下载 + 转录
OPENAI_API_KEY=xxx npm run youtube-transcribe -- \
  --url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" \
  --download-mode=audio \
  --audio-format=mp3 \
  --language=zh \
  --keep-audio

# 仅下载视频，不做转录
npm run youtube-transcribe -- --url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" --download-mode=video --no-transcribe

# Clash Verge：列分组、看节点、切换并测速
npm run clash-proxy -- list
npm run clash-proxy -- nodes --group=GLOBAL
npm run clash-proxy -- switch --group=GLOBAL --to="🇺🇸 USA 025" --test
npm run clash-proxy -- fastest --group=GLOBAL --limit=15
```

YouTube 脚本参数说明：
- `url`：YouTube 链接（必填）
- `download-mode`：`audio` 或 `video`（默认 `audio`）
- `out-dir`：输出目录（默认 `xueqiu-data/youtube`）
- `audio-format`：指定时会调用 ffmpeg 转码（如 `mp3`、`m4a`）
- `model`：OpenAI 转录模型（默认 `whisper-1`）
- `language`：语言提示（如 `zh`、`en`）
- `yt-dlp-bin`：自定义本地 `yt-dlp` 二进制路径
- `proxy`：下载代理
- `cookies`：cookies 文件路径（受限视频常用）
- `no-transcribe`：仅下载，不转录
- `keep-audio`：转录后保留音频文件

YouTube 依赖说明：
- 需要 Python3（`yt-dlp` 运行时依赖）
- 指定 `--audio-format` 时需要 `ffmpeg`
- 转录需要设置 `OPENAI_API_KEY`

Clash Verge 脚本参数说明：
- `command`：`status/list/nodes/switch/test/fastest`
- `group`：代理分组名（如 `GLOBAL`）
- `to`：要切换到的节点名（`switch` 命令必填）
- `name`：要测速的节点或分组名（`test` 命令）
- `url`：测速 URL（默认 `https://www.gstatic.com/generate_204`）
- `timeout`：测速超时毫秒（默认 `8000`）
- `limit`：`fastest` 命令最多测试候选数
- `include-direct`：`fastest` 时把 `DIRECT/REJECT` 纳入候选
- `dry-run`：`fastest` 只评估不切换
- `controller/socket/secret/config`：手动指定 Clash 控制入口；默认会自动探测 Clash Verge 配置和 Unix Socket

## 输出文件

- 热点话题：
`xueqiu-data/hot_topics_discussions_YYYY-MM-DD_HH-mm.json`
`xueqiu-data/hot_topics_discussions_YYYY-MM-DD_HH-mm.md`

- 达人近 3 天：
`xueqiu-data/experts_3d_YYYY-MM-DD_HH-mm.json`
`xueqiu-data/experts_3d_YYYY-MM-DD_HH-mm.md`

- Google 主题搜索：
`xueqiu-data/google_topic_search_YYYY-MM-DD_HH-mm.json`
`xueqiu-data/google_topic_search_YYYY-MM-DD_HH-mm.md`

- YouTube 下载+转录：
`xueqiu-data/youtube/<title>_<videoId>_YYYY-MM-DD_HH-mm.json`
`xueqiu-data/youtube/<title>_<videoId>_YYYY-MM-DD_HH-mm.md`
`xueqiu-data/youtube/<title>_<videoId>_YYYY-MM-DD_HH-mm.txt`

## Docker 服务化

### 启动

```bash
docker compose up -d --build
```

默认端口 `3000`，鉴权 header 使用 `x-api-token`（见 `docker-compose.yml` 的 `API_TOKEN`）。
如果不设置 `API_TOKEN`，则不鉴权。

### API

- `GET /health`
- `GET /jobs`
- `GET /jobs/:id`
- `POST /run/hot-topics`
- `POST /run/experts-3d`
- `POST /run/google-search`
- `POST /run/sogou-topic-md`
- `POST /run/wechat-sogou-search`
- `POST /run/wechat-sogou-articles`
- `POST /run/crawler`

示例：

```bash
# 触发热点抓取
curl -s -X POST http://127.0.0.1:3000/run/hot-topics \
  -H 'Content-Type: application/json' \
  -H 'x-api-token: replace-with-your-token' \
  -d '{"headless":true,"days":3,"limit":10,"fullContent":true,"fullContentLimit":10}'

# 查询任务
curl -s http://127.0.0.1:3000/jobs -H 'x-api-token: replace-with-your-token'

# 触发 Google 主题搜索
curl -s -X POST http://127.0.0.1:3000/run/google-search \
  -H 'Content-Type: application/json' \
  -H 'x-api-token: replace-with-your-token' \
  -d '{"query":"AI 应用 投资","language":"zh-CN","site":"xueqiu.com","timeRange":"week","pages":2}'

# 触发搜狗微信主题搜索并保存页面 Markdown
curl -s -X POST http://127.0.0.1:3000/run/sogou-topic-md \
  -H 'Content-Type: application/json' \
  -H 'x-api-token: replace-with-your-token' \
  -d '{"query":"PaperWeekly 2026","pages":3,"searchMode":"http","verifyMode":"skip","dateFrom":"2026-02-10","dateTo":"2026-02-24"}'

# 按公众号筛选文章（最近 15 天）
curl -s -X POST http://127.0.0.1:3000/run/wechat-sogou-articles \
  -H 'Content-Type: application/json' \
  -H 'x-api-token: replace-with-your-token' \
  -d '{"account":"PaperWeekly","pages":10,"recentDays":15,"sort":"time-desc"}'
```

Google 搜索参数说明：
- `query`：关键词（必填）
- `pages`：前几页（1-10）
- `language`：语言（如 `zh-CN`、`en`）
- `site`：限定站点（支持逗号分隔多个域名）
- `timeRange`：`hour/day/week/month/year`
- `dateFrom/dateTo`：自定义时间段（`YYYY-MM-DD`）

说明：Google 在某些网络环境会触发 `/sorry` 验证页；本脚本在非 headless 下会等待人工完成验证后继续。

## 多端 Skill 支持

仓库内已提供：
- Codex Skill: `skills/xueqiu-crawl-ops/SKILL.md`
- Codex Skill: `skills/clash-verge-proxy-ops/SKILL.md`
- OpenClaw Skill: `.openclaw/skills/xueqiu-crawl-ops/SKILL.md`
- OpenClaw Skill: `.openclaw/skills/clash-verge-proxy-ops/SKILL.md`
- OpenClaw Plugin Manifest: `openclaw.plugin.json`
- Claude Command: `.claude/commands/xueqiu-crawl.md`
- Claude Command: `.claude/commands/clash-proxy.md`
- Claude Agent: `.claude/agents/xueqiu-crawl-ops.md`
- Claude Agent: `.claude/agents/clash-verge-proxy-ops.md`

一键安装到本机（推荐）：

```bash
npm run install-skills
```

安装脚本会写入：
- Codex: `$CODEX_HOME/skills/xueqiu-crawl-ops`
- Codex: `$CODEX_HOME/skills/clash-verge-proxy-ops`
- OpenClaw: `~/.openclaw/workspace/skills/xueqiu-crawl-ops`
- OpenClaw: `~/.openclaw/workspace/skills/clash-verge-proxy-ops`
- Claude Command: `~/.claude/commands/xueqiu-crawl.md`
- Claude Command: `~/.claude/commands/clash-proxy.md`
- Claude Agent: `~/.claude/agents/xueqiu-crawl-ops.md`
- Claude Agent: `~/.claude/agents/clash-verge-proxy-ops.md`

安装后可统一实现：
- 触发热点/达人抓取
- 调参并解释输出
- 通过 Docker API 远程触发任务
- 查看当前代理订阅/节点、测速、切换 Clash Verge 代理组

## 目录约定

- `chrome-debug-data/`：登录态与浏览器数据（不入库）
- `xueqiu-data/`：抓取结果（不入库）
- `output/`：旧版输出目录（不入库）
