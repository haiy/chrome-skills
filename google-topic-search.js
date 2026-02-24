import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { withChromiumLaunchOptions } from './playwright-launch.js';

const OUTPUT_DIR = './xueqiu-data';
const DEFAULT_PAGES = 1;
const DEFAULT_LANGUAGE = 'zh-CN';

if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseCliArgs(argv) {
  const args = {
    query: '',
    pages: DEFAULT_PAGES,
    language: DEFAULT_LANGUAGE,
    site: '',
    timeRange: '',
    dateFrom: '',
    dateTo: '',
    headless: false
  };

  for (const arg of argv) {
    if (arg.startsWith('--query=')) {
      args.query = arg.slice('--query='.length).trim();
      continue;
    }
    if (arg.startsWith('--q=')) {
      args.query = arg.slice('--q='.length).trim();
      continue;
    }
    if (arg.startsWith('--pages=')) {
      const n = parseInt(arg.slice('--pages='.length), 10);
      if (!Number.isNaN(n) && n >= 1 && n <= 10) args.pages = n;
      continue;
    }
    if (arg.startsWith('--language=')) {
      args.language = arg.slice('--language='.length).trim() || DEFAULT_LANGUAGE;
      continue;
    }
    if (arg.startsWith('--site=')) {
      args.site = arg.slice('--site='.length).trim();
      continue;
    }
    if (arg.startsWith('--time-range=')) {
      args.timeRange = arg.slice('--time-range='.length).trim().toLowerCase();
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
    if (arg === '--headless') {
      args.headless = true;
      continue;
    }
  }
  return args;
}

function getTimestampMinuteString() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}-${mi}`;
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const date = new Date(`${value}T00:00:00`);
  return !Number.isNaN(date.getTime());
}

function toGoogleDate(value) {
  const [year, month, day] = value.split('-');
  return `${month}/${day}/${year}`;
}

function buildSearchQuery(query, site) {
  const q = normalizeText(query);
  if (!site) return q;
  const sites = site
    .split(',')
    .map((s) => normalizeText(s))
    .filter(Boolean)
    .map((s) => s.replace(/^https?:\/\//i, '').replace(/\/.*$/, ''));
  if (sites.length === 0) return q;
  if (sites.length === 1) {
    return `${q} site:${sites[0]}`;
  }
  return `${q} (${sites.map((s) => `site:${s}`).join(' OR ')})`;
}

function buildTbs(timeRange, dateFrom, dateTo) {
  if (isValidDate(dateFrom) || isValidDate(dateTo)) {
    const minDate = isValidDate(dateFrom) ? toGoogleDate(dateFrom) : '';
    const maxDate = isValidDate(dateTo) ? toGoogleDate(dateTo) : toGoogleDate(new Date().toISOString().slice(0, 10));
    return `cdr:1,cd_min:${minDate},cd_max:${maxDate}`;
  }
  const map = {
    hour: 'qdr:h',
    day: 'qdr:d',
    week: 'qdr:w',
    month: 'qdr:m',
    year: 'qdr:y'
  };
  return map[timeRange] || '';
}

function buildGoogleSearchUrl({ query, language, page, tbs }) {
  const params = new URLSearchParams();
  params.set('q', query);
  params.set('hl', language || DEFAULT_LANGUAGE);
  params.set('num', '10');
  params.set('start', String((page - 1) * 10));
  params.set('pws', '0');
  if (tbs) params.set('tbs', tbs);
  return `https://www.google.com/search?${params.toString()}`;
}

async function safeGoto(page, url, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 });
      return true;
    } catch (error) {
      console.log(`  打开失败重试 ${i + 1}/${retries}: ${error.message}`);
      await wait(1200);
    }
  }
  return false;
}

async function acceptConsentIfNeeded(page) {
  const currentUrl = page.url();
  if (!/consent\.google\./i.test(currentUrl)) return;
  const selectors = [
    'button:has-text("Accept all")',
    'button:has-text("I agree")',
    'button:has-text("同意")',
    'button:has-text("全部接受")',
    'button:has-text("接受全部")'
  ];
  for (const selector of selectors) {
    const button = page.locator(selector).first();
    if (await button.isVisible().catch(() => false)) {
      await button.click({ timeout: 3000 }).catch(() => {});
      await wait(1500);
      break;
    }
  }
}

async function handleSorryIfNeeded(page, searchUrl, headless) {
  if (!/\/sorry\//i.test(page.url())) return;
  if (headless) {
    throw new Error('google_blocked_captcha: headless 模式触发Google反爬，请改为非headless并人工过验证');
  }

  console.log('⚠️ 检测到 Google 验证页（/sorry）');
  console.log('   请在打开的浏览器中完成验证，完成后脚本会自动继续...');
  try {
    await page.waitForFunction(() => !location.href.includes('/sorry/'), { timeout: 180000 });
  } catch {
    throw new Error('google_blocked_captcha_timeout: 180秒内未完成验证');
  }

  if (/\/sorry\//i.test(page.url())) {
    const continueUrl = new URL(page.url()).searchParams.get('continue') || '';
    if (continueUrl) {
      await safeGoto(page, continueUrl, 1);
      await wait(1200);
    }
  }

  if (/\/sorry\//i.test(page.url())) {
    throw new Error(`google_blocked_captcha_still_on_sorry: ${searchUrl}`);
  }
}

async function extractGoogleResults(page) {
  return page.evaluate(() => {
    const normalizeText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const isValidUrl = (value) => /^https?:\/\//i.test(value || '');
    const resolveGoogleHref = (rawHref) => {
      const raw = normalizeText(rawHref);
      if (!raw) return '';
      if (/^https?:\/\//i.test(raw)) return raw;
      try {
        const u = new URL(raw, location.origin);
        if (u.pathname === '/url') {
          const target = u.searchParams.get('q') || u.searchParams.get('url') || '';
          return normalizeText(target);
        }
        return u.toString();
      } catch {
        return '';
      }
    };

    const cards = Array.from(document.querySelectorAll('#search .g, #search .MjjYud, #search .tF2Cxc'));
    const rows = [];
    const seen = new Set();
    const pushRow = (title, href, snippet, source) => {
      if (!title || !href || !isValidUrl(href)) return;
      if (/google\.com\/(search|url\?)/i.test(href)) return;
      if (seen.has(href)) return;
      seen.add(href);
      rows.push({
        title,
        url: href,
        snippet: normalizeText(snippet || ''),
        source: normalizeText(source || '')
      });
    };

    for (const card of cards) {
      const h3 = card.querySelector('h3');
      const anchor = h3?.closest('a') || card.querySelector('a[href]');
      const title = normalizeText(h3?.textContent || '');
      const href = resolveGoogleHref(anchor?.getAttribute('href') || anchor?.href || '');
      if (!title || !href) continue;

      const snippetEl =
        card.querySelector('.VwiC3b') ||
        card.querySelector('.IsZvec') ||
        card.querySelector('.s3v9rd') ||
        card.querySelector('.st');

      const sourceEl = card.querySelector('cite') || card.querySelector('.TJvcx');
      pushRow(title, href, snippetEl?.textContent || '', sourceEl?.textContent || '');
    }

    if (rows.length === 0) {
      const fallback = Array.from(document.querySelectorAll('#search a h3'));
      for (const h3 of fallback) {
        const anchor = h3.closest('a');
        const title = normalizeText(h3.textContent || '');
        const href = resolveGoogleHref(anchor?.getAttribute('href') || anchor?.href || '');
        pushRow(title, href, '', '');
        if (rows.length >= 10) break;
      }
    }

    return rows.slice(0, 10);
  });
}

function escapeMarkdownText(value) {
  return String(value || '')
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll('`', '\\`')
    .replaceAll('\n', ' ')
    .trim();
}

function saveResults(payload, timestampMinute) {
  const jsonPath = path.join(OUTPUT_DIR, `google_topic_search_${timestampMinute}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2));

  const mdPath = path.join(OUTPUT_DIR, `google_topic_search_${timestampMinute}.md`);
  const lines = [
    '# Google 主题搜索结果',
    '',
    `- 抓取时间: ${payload.crawlTime}`,
    `- 抓取时间(ISO): ${payload.crawlTimeISO}`,
    `- 关键词: ${payload.settings.query}`,
    `- 语言: ${payload.settings.language}`,
    `- 站点过滤: ${payload.settings.site || '无'}`,
    `- 时间过滤: ${payload.settings.timeRange || '无'} ${payload.settings.dateFrom || ''} ${payload.settings.dateTo || ''}`.trim(),
    `- 搜索页数: ${payload.settings.pages}`,
    `- 总结果数: ${payload.totalResults}`,
    '',
    '## 汇总',
    '',
    '| 页码 | 结果数 | URL |',
    '| ---: | ---: | --- |'
  ];

  for (const pageInfo of payload.pages) {
    lines.push(`| ${pageInfo.page} | ${pageInfo.resultCount} | [链接](${pageInfo.searchUrl}) |`);
  }

  for (const pageInfo of payload.pages) {
    lines.push(
      '',
      `## 第 ${pageInfo.page} 页`,
      '',
      '| 排名 | 标题 | 摘要 | 链接 |',
      '| ---: | --- | --- | --- |'
    );
    for (const item of pageInfo.results) {
      lines.push(
        `| ${item.globalRank} | ${escapeMarkdownText(item.title)} | ${escapeMarkdownText(item.snippet)} | [原文](${item.url}) |`
      );
    }
  }

  fs.writeFileSync(mdPath, `${lines.join('\n')}\n`);
  return { jsonPath, mdPath };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.query) {
    throw new Error('缺少 --query 参数');
  }
  const timestampMinute = getTimestampMinuteString();
  const searchQuery = buildSearchQuery(args.query, args.site);
  const tbs = buildTbs(args.timeRange, args.dateFrom, args.dateTo);

  console.log('🚀 Google 主题搜索开始');
  console.log(`🔎 query: ${searchQuery}`);
  console.log(`🌐 language: ${args.language}`);
  console.log(`📄 pages: ${args.pages}`);
  if (tbs) console.log(`⏱️ time filter: ${tbs}`);

  const browser = await chromium.launch(withChromiumLaunchOptions({
    headless: args.headless,
    args: ['--disable-blink-features=AutomationControlled']
  }));
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    locale: args.language
  });
  const page = await context.newPage();

  const pageResults = [];
  let globalRank = 1;

  try {
    for (let p = 1; p <= args.pages; p++) {
      const searchUrl = buildGoogleSearchUrl({
        query: searchQuery,
        language: args.language,
        page: p,
        tbs
      });
      console.log(`\n📌 [${p}/${args.pages}] ${searchUrl}`);
      const opened = await safeGoto(page, searchUrl, 2);
      if (!opened) {
        pageResults.push({ page: p, searchUrl, resultCount: 0, results: [] });
        continue;
      }
      await handleSorryIfNeeded(page, searchUrl, args.headless);

      await acceptConsentIfNeeded(page);
      await wait(1500);
      const rows = await extractGoogleResults(page);

      const normalizedRows = rows.map((row, index) => ({
        rankOnPage: index + 1,
        globalRank: globalRank++,
        title: row.title,
        url: row.url,
        snippet: row.snippet,
        source: row.source
      }));
      pageResults.push({
        page: p,
        searchUrl,
        resultCount: normalizedRows.length,
        results: normalizedRows
      });
      console.log(`  提取到 ${normalizedRows.length} 条结果`);
    }
  } finally {
    await context.close();
    await browser.close();
  }

  const totalResults = pageResults.reduce((sum, item) => sum + item.resultCount, 0);
  const payload = {
    crawlTime: new Date().toLocaleString('zh-CN'),
    crawlTimeISO: new Date().toISOString(),
    settings: {
      query: args.query,
      queryFinal: searchQuery,
      pages: args.pages,
      language: args.language,
      site: args.site,
      timeRange: args.timeRange,
      dateFrom: args.dateFrom,
      dateTo: args.dateTo,
      headless: args.headless
    },
    totalResults,
    pageCount: pageResults.length,
    pages: pageResults
  };

  const paths = saveResults(payload, timestampMinute);
  console.log('\n🎉 搜索完成');
  console.log(`📊 结果总数: ${payload.totalResults}`);
  console.log(`💾 JSON: ${paths.jsonPath}`);
  console.log(`📝 MD  : ${paths.mdPath}`);
}

main().catch((error) => {
  console.error(`❌ 失败: ${error.message}`);
  process.exitCode = 1;
});
