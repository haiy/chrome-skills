import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const OUTPUT_DIR = path.resolve('./xueqiu-data');
const USER_DATA_DIR = path.resolve('./chrome-debug-data');
const CHAT_API_NEW = 'https://ai.xueqiu.com/snb/xq/seekball/api/v1/conversations/new';
const CHAT_API_SHARE_CREATE = 'https://ai.xueqiu.com/snb/xq/seekball/api/v1/share/create';

const INDUSTRY_KEYWORDS = {
  'AI算力': ['人工智能', 'ai', '算力', '大模型', 'aigc', '推理', '训练', 'gpu', '智谱', 'deepseek'],
  '半导体': ['半导体', '芯片', '存储', '先进封装', '晶圆', '光刻', '中芯'],
  '新能源车': ['新能源车', '电动车', '锂电', '充电桩', '智能驾驶', '特斯拉', '比亚迪'],
  '光伏风电': ['光伏', '风电', '储能', '逆变器', '硅料'],
  '医药': ['医药', '创新药', '医疗器械', 'cxo', '集采'],
  '消费': ['消费', '白酒', '食品饮料', '免税', '餐饮', '旅游'],
  '金融': ['银行', '券商', '保险', '信贷', '利率'],
  '有色贵金属': ['黄金', '铜', '铝', '有色', '稀土'],
  '地产链': ['房地产', '地产', '建材', '家电', '家居'],
  '出海跨境': ['出海', '跨境', '关税', '航运', '外贸']
};

function getDateString() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function getDateMinuteString() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function parseArgs(argv) {
  const args = {
    dataFile: '',
    question: '',
    webSearch: false,
    xqSearch: true,
    maxRefs: 25,
    noLocalData: false,
    rounds: 4
  };
  for (const arg of argv) {
    if (arg.startsWith('--data-file=')) {
      args.dataFile = arg.slice('--data-file='.length).trim();
      continue;
    }
    if (arg.startsWith('--question=')) {
      args.question = arg.slice('--question='.length).trim();
      continue;
    }
    if (arg === '--web-search') {
      args.webSearch = true;
      continue;
    }
    if (arg === '--no-xq-search') {
      args.xqSearch = false;
      continue;
    }
    if (arg.startsWith('--max-refs=')) {
      const n = parseInt(arg.slice('--max-refs='.length), 10);
      if (!Number.isNaN(n) && n >= 20 && n <= 200) {
        args.maxRefs = n;
      }
      continue;
    }
    if (arg === '--no-local-data') {
      args.noLocalData = true;
      continue;
    }
    if (arg.startsWith('--rounds=')) {
      const n = parseInt(arg.slice('--rounds='.length), 10);
      if (!Number.isNaN(n) && n >= 1 && n <= 5) {
        args.rounds = n;
      }
    }
  }
  return args;
}

function findLatestDataFile() {
  const files = fs
    .readdirSync(OUTPUT_DIR)
    .filter((name) => /^xueqiu_\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .sort();
  if (files.length === 0) {
    return '';
  }
  return path.join(OUTPUT_DIR, files[files.length - 1]);
}

function loadPosts(dataFile) {
  const raw = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  const posts = Array.isArray(raw.posts) ? raw.posts : [];
  return { raw, posts };
}

function buildIndustryHeat(posts) {
  const scores = {};
  for (const name of Object.keys(INDUSTRY_KEYWORDS)) {
    scores[name] = 0;
  }
  for (const post of posts) {
    const content = normalizeText(post.content).toLowerCase();
    if (!content) continue;
    for (const [name, keywords] of Object.entries(INDUSTRY_KEYWORDS)) {
      for (const kw of keywords) {
        if (content.includes(kw.toLowerCase())) {
          scores[name] += 1;
          break;
        }
      }
    }
  }
  return Object.entries(scores)
    .filter(([, score]) => score > 0)
    .sort((a, b) => b[1] - a[1]);
}

function sortByTimestampDesc(posts) {
  return [...posts].sort((a, b) => {
    const at = typeof a.timestamp === 'number' ? a.timestamp : 0;
    const bt = typeof b.timestamp === 'number' ? b.timestamp : 0;
    if (bt !== at) return bt - at;
    return normalizeText(b.time).localeCompare(normalizeText(a.time));
  });
}

function buildReferenceList(posts, limit) {
  const sorted = sortByTimestampDesc(posts);
  const refs = [];
  for (const post of sorted) {
    if (!normalizeText(post.content)) continue;
    refs.push({
      id: `S${refs.length + 1}`,
      type: post.type || '',
      time: normalizeText(post.time || post.timeISO || ''),
      user: normalizeText(post.user || ''),
      content: normalizeText(post.content).slice(0, 120)
    });
    if (refs.length >= limit) break;
  }
  return refs;
}

function buildPromptBundle(posts, args) {
  const hasSeedData = !args.noLocalData && posts.length > 0;
  const byType = {};
  for (const post of posts) {
    const type = post.type || '未知';
    byType[type] = (byType[type] || 0) + 1;
  }
  const industryHeat = hasSeedData ? buildIndustryHeat(posts) : [];
  let references = hasSeedData ? buildReferenceList(posts, args.maxRefs) : [];

  const heatText = industryHeat.length === 0
    ? (hasSeedData ? '无明显行业关键词分布' : '无（本次不使用本地缓存数据）')
    : industryHeat.map(([name, score], i) => `${i + 1}. ${name}: ${score}`).join('\n');

  const refsToText = (rows) =>
    rows.map((r) => `[${r.id}] [${r.type}] ${r.time} ${r.user} | ${r.content}`).join('\n');

  const task = args.question || '基于最近3天雪球数据做完整投资分析（行业/主题/个股/风险/执行计划）';

  const buildPrompt = (refsText) =>
    [
      '你是资深买方研究员。',
      '请输出中文Markdown，结构必须包含：',
      '1) 行业分析：热度Top10、景气方向、核心驱动',
      '2) 主题分析：主线主题、边际变化、拥挤度风险',
      '3) 个股映射：每个核心主题对应龙头/跟踪标的与理由',
      '4) 风险分析：政策/业绩/估值/流动性/事件风险',
      '5) 交易计划：未来5个交易日观察清单（指标+阈值+触发动作）',
      '6) 最后输出“优先跟踪列表”（看多/中性/规避）',
      '7) 增加“检索覆盖说明”：列出检索关键词、覆盖行业、有效证据条数（按行业统计）',
      '要求：每条关键结论后标注证据引用，如 [S3][S12]。严禁编造。',
      '',
      `分析任务: ${task}`,
      '',
      hasSeedData ? '我提供的数据摘要（仅作种子线索）:' : '本次不提供本地种子数据。',
      hasSeedData ? `- 样本总条数: ${posts.length}` : '',
      hasSeedData ? `- 按来源分布: ${JSON.stringify(byType)}` : '',
      hasSeedData ? '- 行业关键词热度:' : '',
      hasSeedData ? heatText : '',
      hasSeedData ? '' : '',
      hasSeedData ? '种子引用列表:' : '',
      hasSeedData ? refsText : ''
    ].join('\n');

  let prompt = buildPrompt(refsToText(references));
  while (prompt.length > 12000 && references.length > 10) {
    references = references.slice(0, Math.max(10, Math.floor(references.length * 0.7)));
    prompt = buildPrompt(refsToText(references));
  }

  return { prompt, byType, industryHeat, references };
}

function parseSseEvents(raw) {
  const events = [];
  let buf = {};
  const lines = String(raw || '').split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) {
      if (buf.data) {
        try {
          events.push(JSON.parse(buf.data));
        } catch {
          // ignore malformed frame
        }
      }
      buf = {};
      continue;
    }
    if (line.startsWith('data: ')) {
      buf.data = (buf.data || '') + line.slice(6);
    } else if (line.startsWith('event: ')) {
      buf.event = line.slice(7);
    } else if (line.startsWith('id: ')) {
      buf.id = line.slice(4);
    }
  }
  if (buf.data) {
    try {
      events.push(JSON.parse(buf.data));
    } catch {
      // ignore trailing malformed frame
    }
  }
  return events;
}

function dedupeAiReferences(references) {
  const seen = new Set();
  const rows = [];
  for (const item of references) {
    const url = normalizeText(item?.url);
    const title = normalizeText(item?.title);
    const key = url || title;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    rows.push({
      title,
      url,
      snippet: normalizeText(item?.snippet),
      date: normalizeText(item?.date),
      site: normalizeText(item?.site || item?.provider),
      author: normalizeText(item?.author)
    });
  }
  return rows;
}

function escapeHtml(value) {
  return String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function runSeekballRound({ message, args, conversationId = '', parentMessageId = '', mode = 'search' }) {
  const browser = await chromium.launchPersistentContext(USER_DATA_DIR, {
    headless: true,
    viewport: { width: 1280, height: 720 }
  });

  try {
    const enableXqSearch = mode === 'search' ? !!args.xqSearch : false;
    const payload = {
      message,
      sessionId: '',
      type: 1,
      agentPreset: 'think',
      toolOverrides: {
        webSearch: false,
        xqSearch: enableXqSearch
      },
      source: 9
    };
    if (enableXqSearch) {
      payload.searchMode = 'xqSearch';
    }
    if (parentMessageId) {
      payload.parentMessageId = parentMessageId;
    }

    const endpoint = conversationId
      ? `https://ai.xueqiu.com/snb/xq/seekball/api/v1/conversations/${conversationId}/responses`
      : CHAT_API_NEW;

    const response = await browser.request.post(endpoint, {
      headers: {
        accept: 'text/event-stream',
        'content-type': 'application/json;charset=UTF-8'
      },
      data: payload,
      timeout: 180000
    });

    const text = await response.text();
    if (response.status() >= 400) {
      throw new Error(`AI接口错误 status=${response.status()} body=${text.slice(0, 300)}`);
    }
    const events = parseSseEvents(text);
    const nextConversationId = conversationId || events.find((e) => e.conversation)?.conversation?.id || '';
    const assistant = events
      .filter((e) => e.message?.role === 'assistant')
      .map((e) => e.message?.content || '')
      .join('');
    const userMessages = events.filter((e) => e.message?.role === 'user' && e.message?.messageId);
    const assistantMessages = events.filter((e) => e.message?.role === 'assistant' && e.message?.messageId);
    const nextParentMessageId = assistantMessages.length > 0
      ? assistantMessages[assistantMessages.length - 1].message.messageId
      : '';
    const userMessageId = userMessages.length > 0
      ? userMessages[userMessages.length - 1].message.messageId
      : '';
    const webSearchResults = [];
    for (const e of events) {
      const list = e?.message?.webSearchResults;
      if (Array.isArray(list) && list.length > 0) {
        webSearchResults.push(...list);
      }
    }

    if (!assistant.trim()) {
      throw new Error(`AI未返回正文，status=${response.status()}`);
    }

    return {
      status: response.status(),
      conversationId: nextConversationId,
      parentMessageId: nextParentMessageId,
      userMessageId,
      assistant,
      eventsCount: events.length,
      webSearchResults
    };
  } finally {
    await browser.close();
  }
}

async function createShareLink({ conversationId, userMessageId, assistantMessageId }) {
  if (!conversationId || !userMessageId || !assistantMessageId) {
    return { shareId: '', shareUrl: '' };
  }
  const browser = await chromium.launchPersistentContext(USER_DATA_DIR, {
    headless: true,
    viewport: { width: 1280, height: 720 }
  });
  try {
    const payload = {
      messageIds: `${userMessageId},${assistantMessageId}`,
      conversationId
    };
    const response = await browser.request.post(CHAT_API_SHARE_CREATE, {
      headers: {
        'content-type': 'application/json'
      },
      data: JSON.stringify(payload),
      timeout: 180000
    });
    const body = await response.json().catch(() => null);
    const shareId = body?.data?.share_id || '';
    const shareUrl = shareId
      ? `https://xueqiu.com/ai/seekball/chat?shareId=${shareId}&navBarTransparent=1&navBarTheme=dark`
      : '';
    return { shareId, shareUrl };
  } finally {
    await browser.close();
  }
}

function saveOutputs(result) {
  const dateStr = getDateString();
  const runTag = getDateMinuteString();
  const mdPath = path.join(OUTPUT_DIR, `analysis_${runTag}.md`);
  const jsonPath = path.join(OUTPUT_DIR, `analysis_${runTag}.json`);
  const refsHtmlPath = path.join(OUTPUT_DIR, `analysis_refs_${runTag}.html`);

  const md = [
    `# 雪球AI投资分析 (${dateStr})`,
    '',
    `- 数据文件: ${result.dataFile}`,
    `- 样本条数: ${result.postsCount}`,
    `- 会话ID: ${result.conversationId || 'N/A'}`,
    `- 分享链接: ${result.shareUrl || 'N/A'}`,
    `- 总事件帧数: ${result.eventsCount}`,
    `- 调研轮次: ${result.rounds.length}`,
    `- AI检索引用数(去重): ${result.aiReferences.length}`,
    '',
    '## 调研过程',
    ...result.rounds.map((r, idx) => `- R${idx + 1} ${r.name} [${r.mode}]: events=${r.eventsCount}, refs=${r.webSearchResultsCount}`),
    '',
    '## 分析结果',
    '',
    result.answer
  ].join('\n');
  fs.writeFileSync(mdPath, md);

  const json = {
    runAt: new Date().toISOString(),
    dataFile: result.dataFile,
    postsCount: result.postsCount,
    byType: result.byType,
    industryHeat: result.industryHeat,
    references: result.references,
    aiReferences: result.aiReferences,
    rounds: result.rounds,
    conversationId: result.conversationId,
    shareId: result.shareId,
    shareUrl: result.shareUrl,
    eventsCount: result.eventsCount,
    toolOverrides: result.toolOverrides,
    prompt: result.prompt,
    answer: result.answer
  };
  fs.writeFileSync(jsonPath, JSON.stringify(json, null, 2));

  const rows = result.aiReferences.length > 0
    ? result.aiReferences.map((r, idx) => ({
      id: `A${idx + 1}`,
      type: r.site || '',
      time: r.date || '',
      user: r.author || '',
      content: `${r.title}${r.url ? `\n${r.url}` : ''}${r.snippet ? `\n${r.snippet}` : ''}`
    }))
    : result.references;

  const rowsHtml = rows
    .map((r, idx) => {
      const id = r.id || `S${idx + 1}`;
      return `<tr>
  <td>${escapeHtml(id)}</td>
  <td>${escapeHtml(r.type)}</td>
  <td>${escapeHtml(r.time)}</td>
  <td>${escapeHtml(r.user)}</td>
  <td>${escapeHtml(r.content)}</td>
</tr>`;
    })
    .join('\n');

  const refsHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>雪球AI引用列表 ${dateStr}</title>
  <style>
    body { font-family: -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Arial,sans-serif; margin: 24px; }
    h1 { margin: 0 0 10px; }
    .meta { color: #555; margin: 0 0 16px; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #ddd; padding: 8px; vertical-align: top; font-size: 13px; }
    th { background: #f6f6f6; text-align: left; }
    td:nth-child(1), td:nth-child(2) { width: 72px; }
    td:nth-child(3) { width: 130px; }
    td:nth-child(4) { width: 110px; }
    td:nth-child(5) { white-space: pre-wrap; word-break: break-word; }
  </style>
</head>
<body>
  <h1>雪球AI引用列表 (${dateStr})</h1>
  <p class="meta">数据文件: ${escapeHtml(result.dataFile)} | 样本: ${result.postsCount} | 会话ID: ${escapeHtml(result.conversationId || 'N/A')} | 分享链接: ${escapeHtml(result.shareUrl || 'N/A')} | AI检索引用(去重): ${result.aiReferences.length}</p>
  <table>
    <thead>
      <tr><th>ID</th><th>来源</th><th>时间</th><th>用户</th><th>内容</th></tr>
    </thead>
    <tbody>
${rowsHtml}
    </tbody>
  </table>
</body>
</html>`;
  fs.writeFileSync(refsHtmlPath, refsHtml);

  return { mdPath, jsonPath, refsHtmlPath };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let dataFile = '';
  let posts = [];
  if (args.noLocalData) {
    console.log('📂 本次不使用本地缓存数据（--no-local-data）');
  } else {
    dataFile = args.dataFile ? path.resolve(args.dataFile) : findLatestDataFile();
    if (!dataFile || !fs.existsSync(dataFile)) {
      throw new Error('未找到数据文件，请先执行爬虫，或使用 --data-file=指定文件');
    }
    console.log(`📂 使用数据文件: ${dataFile}`);
    const loaded = loadPosts(dataFile);
    posts = loaded.posts;
    if (posts.length === 0) {
      throw new Error('数据文件中没有 posts');
    }
  }
  console.log(`📊 样本条数: ${posts.length}`);

  const bundle = buildPromptBundle(posts, args);
  console.log(`🧠 调用雪球AI: xqSearch-first -> deep-think, rounds=${args.rounds}`);
  const searchRoundTemplates = [
    {
      name: '发散检索',
      mode: 'search',
      message: [
        '阶段目标：最大化“事实覆盖面”。',
        '请在雪球站内做广覆盖检索（新闻、帖子、评论、讨论、观点），优先近3天，并补充近30天趋势。',
        '输出：行业热度Top15、主题Top20、关键分歧点Top10，并给出检索关键词簇与覆盖行业清单。',
        args.noLocalData ? '本轮不提供本地数据，必须完全依赖雪球站内检索。' : `可参考本地摘要（仅作线索）：${JSON.stringify(bundle.byType)}`
      ].join('\n')
    },
    {
      name: '补洞检索',
      mode: 'search',
      message: [
        '阶段目标：补齐盲区并提高证据多样性。',
        '请针对上一轮证据薄弱行业继续检索，优先补充之前未覆盖的行业和相反观点。',
        '输出“行业-证据矩阵”（至少10个行业），并标注每个行业的有效证据条数。'
      ].join('\n')
    },
    {
      name: '反证检索',
      mode: 'search',
      message: [
        '阶段目标：做反证和压力测试。',
        '请对高热行业逐一检索“利空/分歧/失败案例”，并给出会推翻原观点的关键证据阈值。',
        '输出“正反证据对照表”。'
      ].join('\n')
    },
    {
      name: '边角扫描',
      mode: 'search',
      message: [
        '阶段目标：覆盖边缘机会与被忽视风险。',
        '请继续在雪球站内扫描低讨论度但潜在高弹性的行业/主题，并补充证据。'
      ].join('\n')
    }
  ];
  const thinkRoundTemplates = [
    {
      name: '聚合决策',
      mode: 'think',
      message: [
        '阶段目标：基于现有证据做判断，不再新增检索。',
        '禁止新增任何搜索；只基于当前对话里已检索到的证据做归因、比较与决策。',
        bundle.prompt
      ].join('\n\n')
    },
    {
      name: '执行细化',
      mode: 'think',
      message: [
        '阶段目标：把结论转成可执行动作。',
        '禁止新增任何搜索；请把上一轮结论细化为仓位、触发条件、退出条件和复盘模板。'
      ].join('\n')
    }
  ];
  let roundsPlan = [];
  if (args.rounds <= 1) {
    roundsPlan = [searchRoundTemplates[0]];
  } else {
    const searchCount = Math.min(searchRoundTemplates.length, Math.max(1, args.rounds - 1));
    const thinkCount = Math.max(1, args.rounds - searchCount);
    roundsPlan = [
      ...searchRoundTemplates.slice(0, searchCount),
      ...thinkRoundTemplates.slice(0, thinkCount)
    ];
  }

  let conversationId = '';
  let parentMessageId = '';
  let totalEvents = 0;
  const rounds = [];
  const aiRefs = [];
  let finalAnswer = '';
  let finalUserMessageId = '';
  let finalAssistantMessageId = '';
  for (const round of roundsPlan) {
    const res = await runSeekballRound({
      message: round.message,
      args,
      conversationId,
      parentMessageId,
      mode: round.mode
    });
    conversationId = res.conversationId;
    parentMessageId = res.parentMessageId;
    totalEvents += res.eventsCount;
    finalAnswer = res.assistant;
    finalUserMessageId = res.userMessageId || finalUserMessageId;
    finalAssistantMessageId = res.parentMessageId || finalAssistantMessageId;
    aiRefs.push(...res.webSearchResults);
    rounds.push({
      name: round.name,
      mode: round.mode,
      eventsCount: res.eventsCount,
      webSearchResultsCount: res.webSearchResults.length,
      userMessageId: res.userMessageId || '',
      assistantMessageId: res.parentMessageId || ''
    });
    console.log(`  ✅ ${round.name} [${round.mode}]: events=${res.eventsCount}, refs=${res.webSearchResults.length}`);
  }
  const dedupedAiRefs = dedupeAiReferences(aiRefs);
  const share = await createShareLink({
    conversationId,
    userMessageId: finalUserMessageId,
    assistantMessageId: finalAssistantMessageId
  });
  console.log(`✅ AI完成: totalEvents=${totalEvents}, uniqueRefs=${dedupedAiRefs.length}`);
  console.log(`🔗 分享链接: ${share.shareUrl || 'N/A'}`);

  const outputs = saveOutputs({
    dataFile: dataFile || 'N/A (no-local-data)',
    postsCount: posts.length,
    byType: bundle.byType,
    industryHeat: bundle.industryHeat,
    references: bundle.references,
    aiReferences: dedupedAiRefs,
    rounds,
    toolOverrides: {
      strategy: 'search-first-then-think',
      searchRounds: rounds.filter((r) => r.mode === 'search').length,
      thinkRounds: rounds.filter((r) => r.mode === 'think').length,
      webSearch: false,
      xqSearch: true
    },
    conversationId,
    shareId: share.shareId,
    shareUrl: share.shareUrl,
    eventsCount: totalEvents,
    prompt: bundle.prompt,
    answer: finalAnswer
  });

  console.log(`📝 Markdown: ${outputs.mdPath}`);
  console.log(`💾 JSON: ${outputs.jsonPath}`);
  console.log(`📚 引用列表页: ${outputs.refsHtmlPath}`);
}

main().catch((err) => {
  console.error(`❌ 分析失败: ${err.message}`);
  process.exit(1);
});
