import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { withChromiumLaunchOptions } from './playwright-launch.js';

const DEFAULT_PAGES = 5;
const DEFAULT_OUTPUT_DIR = './output';
const DEFAULT_WAIT_MS = 1800;

function parseCliArgs(argv) {
  const args = {
    account: '',
    keyword: '',
    pages: DEFAULT_PAGES,
    headless: false,
    outputDir: DEFAULT_OUTPUT_DIR,
    waitMs: DEFAULT_WAIT_MS,
    matchMode: 'exact',
    recentDays: 0,
    sort: 'time-desc',
    dateFrom: '',
    dateTo: ''
  };

  for (const arg of argv) {
    if (arg.startsWith('--account=')) {
      args.account = arg.slice('--account='.length).trim();
      continue;
    }
    if (arg.startsWith('--keyword=')) {
      args.keyword = arg.slice('--keyword='.length).trim();
      continue;
    }
    if (arg.startsWith('--pages=')) {
      const n = parseInt(arg.slice('--pages='.length), 10);
      if (!Number.isNaN(n) && n >= 1 && n <= 50) args.pages = n;
      continue;
    }
    if (arg === '--headless') {
      args.headless = true;
      continue;
    }
    if (arg.startsWith('--out-dir=')) {
      args.outputDir = arg.slice('--out-dir='.length).trim() || DEFAULT_OUTPUT_DIR;
      continue;
    }
    if (arg.startsWith('--wait-ms=')) {
      const n = parseInt(arg.slice('--wait-ms='.length), 10);
      if (!Number.isNaN(n) && n >= 0) args.waitMs = n;
      continue;
    }
    if (arg.startsWith('--match-mode=')) {
      const mode = arg.slice('--match-mode='.length).trim().toLowerCase();
      if (mode === 'exact' || mode === 'contains') args.matchMode = mode;
      continue;
    }
    if (arg.startsWith('--recent-days=')) {
      const n = parseInt(arg.slice('--recent-days='.length), 10);
      if (!Number.isNaN(n) && n >= 0 && n <= 3650) args.recentDays = n;
      continue;
    }
    if (arg.startsWith('--days=')) {
      const n = parseInt(arg.slice('--days='.length), 10);
      if (!Number.isNaN(n) && n >= 0 && n <= 3650) args.recentDays = n;
      continue;
    }
    if (arg.startsWith('--sort=')) {
      const s = arg.slice('--sort='.length).trim().toLowerCase();
      if (s === 'time-desc' || s === 'time-asc') args.sort = s;
      continue;
    }
    if (arg.startsWith('--date-from=')) {
      args.dateFrom = arg.slice('--date-from='.length).trim();
      continue;
    }
    if (arg.startsWith('--date-to=')) {
      args.dateTo = arg.slice('--date-to='.length).trim();
      continue;
    }
  }

  if (!args.keyword) args.keyword = args.account;
  return args;
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowStamp() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}-${mi}`;
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const d = new Date(`${value}T00:00:00`);
  return !Number.isNaN(d.getTime());
}

function buildSearchUrl(keyword, page, dateFrom, dateTo) {
  const params = new URLSearchParams();
  params.set('type', '2');
  params.set('query', keyword);
  params.set('ie', 'utf8');
  if (page > 1) params.set('page', String(page));
  if (isValidDate(dateFrom)) params.set('ft', dateFrom);
  if (isValidDate(dateTo)) params.set('et', dateTo);
  if (isValidDate(dateFrom) || isValidDate(dateTo)) params.set('from_tool', '1');
  return `https://weixin.sogou.com/weixin?${params.toString()}`;
}

async function safeGoto(page, url, retries = 2) {
  for (let i = 0; i < retries; i++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 });
      return true;
    } catch (error) {
      console.log(`  打开失败，重试 ${i + 1}/${retries}: ${error.message}`);
      await wait(1000);
    }
  }
  return false;
}

async function waitForManualVerifyIfNeeded(page, headless) {
  const html = await page.content();
  const url = page.url();
  const blocked =
    /antispider|verify|captcha/i.test(url) ||
    /请输入验证码|访问受限|安全验证|机器人|anti-spider/i.test(html);

  if (!blocked) return;
  if (headless) {
    throw new Error('触发搜狗验证页，headless 模式无法人工过验证。请去掉 --headless 后重试。');
  }

  console.log('⚠️ 检测到搜狗验证页，请在浏览器中手工完成验证，脚本会自动继续...');
  try {
    await page.waitForFunction(() => {
      const text = document.body?.innerText || '';
      return !/请输入验证码|访问受限|安全验证|机器人|anti-spider/i.test(text);
    }, { timeout: 180000 });
  } catch {
    throw new Error('180 秒内未完成验证，任务终止。');
  }
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, '').trim().toLowerCase();
}

function matchAccount(source, target, mode) {
  const left = normalizeText(source);
  const right = normalizeText(target);
  if (!left || !right) return false;
  if (mode === 'contains') return left.includes(right) || right.includes(left);
  return left === right;
}

function formatTimestampMs(timestampMs) {
  if (!timestampMs || Number.isNaN(timestampMs)) return '';
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

function sortRowsByTime(rows, sort) {
  const copy = [...rows];
  copy.sort((a, b) => {
    const ta = a.timestampMs || 0;
    const tb = b.timestampMs || 0;
    if (ta !== tb) {
      return sort === 'time-asc' ? ta - tb : tb - ta;
    }
    return String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN');
  });
  return copy;
}

function summarizeTimeRange(rows) {
  const ts = rows.map((r) => r.timestampMs || 0).filter((x) => x > 0);
  if (ts.length === 0) {
    return {
      countWithTimestamp: 0,
      earliest: '',
      latest: ''
    };
  }
  const minTs = Math.min(...ts);
  const maxTs = Math.max(...ts);
  return {
    countWithTimestamp: ts.length,
    earliest: formatTimestampMs(minTs),
    latest: formatTimestampMs(maxTs)
  };
}

async function extractArticleRows(page) {
  return page.evaluate(() => {
    const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const normalizeUrl = (raw) => {
      const href = clean(raw);
      if (!href) return '';
      if (/^https?:\/\//i.test(href)) return href;
      if (href.startsWith('//')) return `https:${href}`;
      if (href.startsWith('/')) return `${location.origin}${href}`;
      return href;
    };

    const noResultNode = document.querySelector('#noresult_part1_container');
    const noResultText = clean(noResultNode?.textContent || '');
    const items = Array.from(document.querySelectorAll('.news-list li, .news-box li'));

    const rows = items.map((li, index) => {
      const titleEl = li.querySelector('h3 a');
      const summaryEl = li.querySelector('.txt-info');
      const sourceEl = li.querySelector('.s-p .all-time-y2');
      const timeEl = li.querySelector('.s-p .s2');
      const imgEl = li.querySelector('.img-box img');
      const tsMatch = li.innerHTML.match(/timeConvert\('(\d+)'\)/);
      const timestampSec = tsMatch ? Number(tsMatch[1]) : 0;

      return {
        rankOnPage: index + 1,
        title: clean(titleEl?.textContent || ''),
        url: normalizeUrl(titleEl?.getAttribute('href') || titleEl?.href || ''),
        summary: clean(summaryEl?.textContent || ''),
        source: clean(sourceEl?.textContent || ''),
        publishTime: clean(timeEl?.textContent || ''),
        timestampSec,
        cover: normalizeUrl(imgEl?.getAttribute('src') || imgEl?.getAttribute('data-src') || '')
      };
    }).filter((row) => row.title || row.url);

    return {
      rows,
      noResultText
    };
  });
}

function escapeMd(value) {
  return String(value || '')
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll('`', '\\`')
    .replaceAll('\n', ' ')
    .trim();
}

function saveResult(payload, outputDir) {
  ensureDir(outputDir);
  const stamp = nowStamp();
  const safeAccount = payload.settings.account.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 48) || 'account';
  const jsonPath = path.join(outputDir, `sogou_wechat_articles_${safeAccount}_${stamp}.json`);
  const mdPath = path.join(outputDir, `sogou_wechat_articles_${safeAccount}_${stamp}.md`);

  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2));

  const lines = [
    '# 搜狗公众号文章搜索结果',
    '',
    `- 抓取时间: ${payload.crawlTime}`,
    `- 抓取时间(ISO): ${payload.crawlTimeISO}`,
    `- 公众号: ${payload.settings.account}`,
    `- 搜索关键词: ${payload.settings.keyword}`,
    `- 匹配方式: ${payload.settings.matchMode}`,
    `- 时间排序: ${payload.settings.sort}`,
    `- 最近天数过滤: ${payload.settings.recentDays > 0 ? `${payload.settings.recentDays} 天` : '不过滤'}`,
    `- 时间过滤起点: ${payload.settings.cutoffTime || '无'}`,
    `- URL日期参数: ${payload.settings.dateFrom || '-'} ~ ${payload.settings.dateTo || '-'}`,
    `- 抓取页数: ${payload.settings.pages}`,
    `- 过滤前总匹配数: ${payload.totalMatchedBeforeFilter}`,
    `- 过滤前最早时间: ${payload.timeRangeBeforeFilter.earliest || '无'}`,
    `- 过滤前最新时间: ${payload.timeRangeBeforeFilter.latest || '无'}`,
    `- 匹配文章数: ${payload.totalMatched}`,
    ''
  ];

  lines.push('## 全局排序结果');
  lines.push('');
  lines.push('| 全局序号 | 页码 | 标题 | 来源 | 时间 | 链接 |');
  lines.push('| ---: | ---: | --- | --- | --- | --- |');
  for (const row of payload.allMatchedSorted) {
    lines.push(
      `| ${row.globalRank} | ${row.page} | ${escapeMd(row.title)} | ${escapeMd(row.source)} | ${escapeMd(row.publishTimeNormalized || row.publishTime)} | ${row.url ? `[打开](${row.url})` : ''} |`
    );
  }
  lines.push('');

  for (const pageInfo of payload.pages) {
    lines.push(`## 第 ${pageInfo.page} 页`);
    lines.push('');
    lines.push(`- URL: ${pageInfo.searchUrl}`);
    lines.push(`- 页面文章数: ${pageInfo.totalOnPage}`);
    lines.push(`- 匹配文章数: ${pageInfo.matchedCount}`);
    if (pageInfo.noResultText) lines.push(`- 提示: ${pageInfo.noResultText}`);
    lines.push('');
    lines.push('| 页内序号 | 标题 | 来源 | 时间 | 链接 |');
    lines.push('| ---: | --- | --- | --- | --- |');
    for (const row of pageInfo.matched) {
      lines.push(
        `| ${row.rankOnPage} | ${escapeMd(row.title)} | ${escapeMd(row.source)} | ${escapeMd(row.publishTimeNormalized || row.publishTime)} | ${row.url ? `[打开](${row.url})` : ''} |`
      );
    }
    lines.push('');
  }

  fs.writeFileSync(mdPath, `${lines.join('\n')}\n`);
  return { jsonPath, mdPath };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.account) {
    throw new Error('缺少 --account 参数，例如: node sogou-wechat-article-by-account.js --account=人民日报');
  }

  console.log('🚀 搜狗公众号文章筛选开始');
  console.log(`📣 account: ${args.account}`);
  console.log(`🔎 keyword: ${args.keyword}`);
  console.log(`📄 pages: ${args.pages}`);
  console.log(`🧭 match: ${args.matchMode}`);
  console.log(`⏱️ recentDays: ${args.recentDays || 0}`);
  console.log(`📅 url dateFrom/dateTo: ${args.dateFrom || '-'} ~ ${args.dateTo || '-'}`);
  console.log(`↕️ sort: ${args.sort}`);
  console.log(`🖥️ headless: ${args.headless}`);

  const cutoffTimeMs = args.recentDays > 0 ? Date.now() - args.recentDays * 24 * 60 * 60 * 1000 : 0;

  const browser = await chromium.launch(withChromiumLaunchOptions({
    headless: args.headless,
    args: ['--disable-blink-features=AutomationControlled']
  }));
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    locale: 'zh-CN'
  });
  const page = await context.newPage();

  const pageResults = [];
  const allMatchedRows = [];
  const allMatchedRowsBeforeFilter = [];

  try {
    for (let p = 1; p <= args.pages; p++) {
      const searchUrl = buildSearchUrl(args.keyword, p, args.dateFrom, args.dateTo);
      console.log(`\n📌 [${p}/${args.pages}] ${searchUrl}`);

      const opened = await safeGoto(page, searchUrl);
      if (!opened) {
        pageResults.push({
          page: p,
          searchUrl,
          totalOnPage: 0,
          matchedCount: 0,
          noResultText: '页面打开失败',
          matched: []
        });
        continue;
      }

      await waitForManualVerifyIfNeeded(page, args.headless);
      await wait(args.waitMs);

      const extracted = await extractArticleRows(page);
      const matchedRaw = extracted.rows
        .filter((row) => matchAccount(row.source, args.account, args.matchMode))
        .map((row, idx) => ({
          ...row,
          rankOnPage: idx + 1,
          timestampMs: row.timestampSec ? row.timestampSec * 1000 : 0,
          publishTimeNormalized: row.timestampSec ? formatTimestampMs(row.timestampSec * 1000) : row.publishTime
        }));

      for (const row of matchedRaw) {
        allMatchedRowsBeforeFilter.push({
          ...row,
          page: p
        });
      }

      const matchedFiltered = matchedRaw.filter((row) => {
        if (!cutoffTimeMs) return true;
        if (!row.timestampMs) return false;
        return row.timestampMs >= cutoffTimeMs;
      });

      const matched = sortRowsByTime(matchedFiltered, args.sort).map((row, idx) => ({
        ...row,
        rankOnPage: idx + 1
      }));

      for (const row of matched) {
        allMatchedRows.push({
          ...row,
          page: p
        });
      }

      pageResults.push({
        page: p,
        searchUrl,
        totalOnPage: extracted.rows.length,
        matchedCount: matched.length,
        noResultText: extracted.noResultText,
        matched
      });

      console.log(`  页面文章: ${extracted.rows.length}，匹配: ${matched.length}`);
    }
  } finally {
    await context.close();
    await browser.close();
  }

  const payload = {
    crawlTime: new Date().toLocaleString('zh-CN'),
    crawlTimeISO: new Date().toISOString(),
    settings: {
      account: args.account,
      keyword: args.keyword,
      pages: args.pages,
      headless: args.headless,
      outputDir: args.outputDir,
      waitMs: args.waitMs,
      matchMode: args.matchMode,
      recentDays: args.recentDays,
      sort: args.sort,
      cutoffTime: cutoffTimeMs ? formatTimestampMs(cutoffTimeMs) : '',
      dateFrom: isValidDate(args.dateFrom) ? args.dateFrom : '',
      dateTo: isValidDate(args.dateTo) ? args.dateTo : ''
    },
    totalMatchedBeforeFilter: allMatchedRowsBeforeFilter.length,
    totalMatched: allMatchedRows.length,
    timeRangeBeforeFilter: summarizeTimeRange(allMatchedRowsBeforeFilter),
    pageCount: pageResults.length,
    pages: pageResults,
    allMatchedSorted: sortRowsByTime(allMatchedRows, args.sort).map((row, idx) => ({
      ...row,
      globalRank: idx + 1
    }))
  };

  const saved = saveResult(payload, args.outputDir);
  console.log('\n🎉 完成');
  if (payload.totalMatched === 0 && args.recentDays > 0 && payload.timeRangeBeforeFilter.latest) {
    console.log(
      `ℹ️ 最近 ${args.recentDays} 天无结果。搜狗索引中的该公众号最新文章时间: ${payload.timeRangeBeforeFilter.latest}`
    );
  }
  console.log(`📊 匹配文章总数: ${payload.totalMatched}`);
  console.log(`💾 JSON: ${saved.jsonPath}`);
  console.log(`📝 MD  : ${saved.mdPath}`);
}

main().catch((error) => {
  console.error(`❌ 失败: ${error.message}`);
  process.exitCode = 1;
});
