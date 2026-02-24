import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { withChromiumLaunchOptions } from './playwright-launch.js';

const DEFAULT_PAGES = 30;
const DEFAULT_WAIT_MS = 1500;
const DEFAULT_TIMEOUT_MS = 40000;
const DEFAULT_VERIFY_TIMEOUT_MS = 600000;
const DEFAULT_OUTPUT_DIR = './output';

function parseCliArgs(argv) {
  const args = {
    query: '',
    pages: DEFAULT_PAGES,
    waitMs: DEFAULT_WAIT_MS,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    verifyTimeoutMs: DEFAULT_VERIFY_TIMEOUT_MS,
    outputDir: DEFAULT_OUTPUT_DIR,
    headless: false,
    dateFrom: '',
    dateTo: '',
    maxLinks: 0,
    dedupe: true,
    searchMode: 'http',
    verifyMode: 'skip'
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
      if (!Number.isNaN(n) && n >= 1 && n <= 30) args.pages = n;
      continue;
    }
    if (arg.startsWith('--wait-ms=')) {
      const n = parseInt(arg.slice('--wait-ms='.length), 10);
      if (!Number.isNaN(n) && n >= 0) args.waitMs = n;
      continue;
    }
    if (arg.startsWith('--timeout-ms=')) {
      const n = parseInt(arg.slice('--timeout-ms='.length), 10);
      if (!Number.isNaN(n) && n >= 10000) args.timeoutMs = n;
      continue;
    }
    if (arg.startsWith('--verify-timeout-ms=')) {
      const n = parseInt(arg.slice('--verify-timeout-ms='.length), 10);
      if (!Number.isNaN(n) && n >= 10000) args.verifyTimeoutMs = n;
      continue;
    }
    if (arg.startsWith('--out-dir=')) {
      args.outputDir = arg.slice('--out-dir='.length).trim() || DEFAULT_OUTPUT_DIR;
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
    if (arg.startsWith('--max-links=')) {
      const n = parseInt(arg.slice('--max-links='.length), 10);
      if (!Number.isNaN(n) && n >= 0) args.maxLinks = n;
      continue;
    }
    if (arg === '--no-dedupe') {
      args.dedupe = false;
      continue;
    }
    if (arg === '--headless') {
      args.headless = true;
      continue;
    }
    if (arg.startsWith('--search-mode=')) {
      const mode = arg.slice('--search-mode='.length).trim().toLowerCase();
      if (mode === 'http' || mode === 'browser') args.searchMode = mode;
      continue;
    }
    if (arg.startsWith('--verify-mode=')) {
      const mode = arg.slice('--verify-mode='.length).trim().toLowerCase();
      if (mode === 'skip' || mode === 'wait') args.verifyMode = mode;
      continue;
    }
  }
  return args;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripHtml(value) {
  return normalizeText(decodeHtmlEntities(String(value || '').replace(/<[^>]+>/g, ' ')));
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

function sanitizeFilePart(value, maxLen = 80) {
  return String(value || '')
    .replace(/[\\/:*?"<>|#]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, maxLen);
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
}

function buildSearchUrl(query, page, dateFrom, dateTo) {
  const params = new URLSearchParams();
  params.set('type', '2');
  params.set('query', query);
  params.set('ie', 'utf8');
  if (page > 1) params.set('page', String(page));
  if (isValidDate(dateFrom)) params.set('ft', dateFrom);
  if (isValidDate(dateTo)) params.set('et', dateTo);
  if (isValidDate(dateFrom) || isValidDate(dateTo)) params.set('from_tool', '1');
  return `https://weixin.sogou.com/weixin?${params.toString()}`;
}

async function safeGoto(page, url, timeoutMs, retries = 2) {
  for (let i = 0; i < retries; i++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      return { ok: true, error: '' };
    } catch (error) {
      if (i < retries - 1) {
        await wait(1000);
        continue;
      }
      return {
        ok: false,
        error: normalizeText(error?.message || 'open_failed').slice(0, 300)
      };
    }
  }
  return { ok: false, error: 'open_failed' };
}

async function fetchHtml(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36'
      },
      signal: controller.signal
    });
    const text = await resp.text();
    return { ok: true, text, status: resp.status };
  } catch (error) {
    return {
      ok: false,
      text: '',
      status: 0,
      error: normalizeText(error?.message || 'fetch_failed').slice(0, 300)
    };
  } finally {
    clearTimeout(timer);
  }
}

async function waitForManualVerifyIfNeeded(page, headless, label, verifyTimeoutMs, verifyMode) {
  const html = await page.content();
  const url = page.url();
  const blocked =
    /antispider|verify|captcha/i.test(url) ||
    /请输入验证码|访问受限|安全验证|机器人|anti-spider/i.test(html);

  if (!blocked) return;
  if (headless || verifyMode === 'skip') {
    throw new Error(`${label}: verify_blocked`);
  }

  console.log(`⚠️ ${label}: 检测到验证页，请在浏览器手工完成后继续...`);
  try {
    await page.waitForFunction(() => {
      const text = document.body?.innerText || '';
      return !/请输入验证码|访问受限|安全验证|机器人|anti-spider/i.test(text);
    }, { timeout: verifyTimeoutMs });
  } catch {
    const sec = Math.floor(verifyTimeoutMs / 1000);
    throw new Error(`${label}: ${sec} 秒内未完成验证。`);
  }
}

function parseSearchRowsFromHtml(html, searchUrl) {
  const blocked = /antispider|verify|captcha|请输入验证码|访问受限|安全验证|机器人|anti-spider/i.test(html);
  const noResultMatch = html.match(/<div class="b404-box" id="noresult_part1_container"[\s\S]*?<\/div>/i);
  const noResultText = noResultMatch ? stripHtml(noResultMatch[0]) : '';

  const liBlocks = html.match(/<li id="sogou_vr_11002601_box_\d+"[\s\S]*?<\/li>/gi) || [];
  const origin = (() => {
    try {
      return new URL(searchUrl).origin;
    } catch {
      return 'https://weixin.sogou.com';
    }
  })();
  const normalizeUrl = (raw) => {
    const href = normalizeText(decodeHtmlEntities(raw || ''));
    if (!href) return '';
    if (/^https?:\/\//i.test(href)) return href;
    if (href.startsWith('//')) return `https:${href}`;
    if (href.startsWith('/')) return `${origin}${href}`;
    return href;
  };

  const rows = [];
  for (let i = 0; i < liBlocks.length; i++) {
    const li = liBlocks[i];
    const titleMatch = li.match(/<h3>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!titleMatch) continue;
    const summaryMatch = li.match(/<p class="txt-info"[^>]*>([\s\S]*?)<\/p>/i);
    const sourceMatch = li.match(/<span class="all-time-y2">([\s\S]*?)<\/span>/i);
    const tsMatch = li.match(/timeConvert\('(\d+)'\)/i);

    rows.push({
      rankOnPage: i + 1,
      title: stripHtml(titleMatch[2]),
      url: normalizeUrl(titleMatch[1]),
      summary: stripHtml(summaryMatch?.[1] || ''),
      source: stripHtml(sourceMatch?.[1] || ''),
      publishTimeRaw: '',
      timestampSec: tsMatch ? Number(tsMatch[1]) : 0
    });
  }

  return {
    blocked,
    noResultText,
    rows: rows.filter((r) => r.title && r.url)
  };
}

async function extractSogouArticleRows(page) {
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

    const noResultText = clean(document.querySelector('#noresult_part1_container')?.textContent || '');
    const items = Array.from(document.querySelectorAll('.news-list li, .news-box li'));
    const rows = items.map((li, index) => {
      const titleEl = li.querySelector('h3 a');
      const summaryEl = li.querySelector('.txt-info');
      const sourceEl = li.querySelector('.s-p .all-time-y2');
      const timeEl = li.querySelector('.s-p .s2');
      const tsMatch = li.innerHTML.match(/timeConvert\('(\d+)'\)/);
      const timestampSec = tsMatch ? Number(tsMatch[1]) : 0;
      return {
        rankOnPage: index + 1,
        title: clean(titleEl?.textContent || ''),
        url: normalizeUrl(titleEl?.getAttribute('href') || titleEl?.href || ''),
        summary: clean(summaryEl?.textContent || ''),
        source: clean(sourceEl?.textContent || ''),
        publishTimeRaw: clean(timeEl?.textContent || ''),
        timestampSec
      };
    }).filter((row) => row.title && row.url);
    return { rows, noResultText };
  });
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

async function extractPageContent(page) {
  return page.evaluate(() => {
    const normalizeText = (value) => String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    const cleanMultiline = (value) =>
      String(value || '')
        .replace(/\u00a0/g, ' ')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .join('\n\n');

    const candidates = [
      'article',
      'main',
      '[role="main"]',
      '.article',
      '.article-content',
      '.post-content',
      '.entry-content',
      '.content',
      '#content',
      '.main-content'
    ];

    let bestText = '';
    for (const selector of candidates) {
      const nodes = Array.from(document.querySelectorAll(selector));
      for (const node of nodes) {
        const text = cleanMultiline(node.innerText || node.textContent || '');
        if (text.length > bestText.length) bestText = text;
      }
      if (bestText.length >= 4000) break;
    }

    if (bestText.length < 800) {
      const bodyText = cleanMultiline(document.body?.innerText || '');
      if (bodyText.length > bestText.length) bestText = bodyText;
    }

    const title = normalizeText(document.title || '');
    const author =
      normalizeText(document.querySelector('meta[name="author"]')?.getAttribute('content') || '') ||
      normalizeText(document.querySelector('[rel="author"]')?.textContent || '');
    const published =
      normalizeText(document.querySelector('meta[property="article:published_time"]')?.getAttribute('content') || '') ||
      normalizeText(document.querySelector('meta[name="publishdate"]')?.getAttribute('content') || '') ||
      normalizeText(document.querySelector('time')?.getAttribute('datetime') || document.querySelector('time')?.textContent || '');

    return {
      title,
      author,
      published,
      content: bestText,
      contentLength: bestText.length
    };
  });
}

function buildMarkdownDoc(item, extracted, fetchedAt, finalUrl) {
  const lines = [
    `# ${extracted.title || item.title || 'Untitled'}`,
    '',
    `- Source URL: ${item.url}`,
    `- Final URL: ${finalUrl}`,
    `- Query: ${item.query}`,
    `- Rank: page ${item.page}, #${item.rankOnPage}, global ${item.globalRank}`,
    `- Source Account: ${item.source || 'N/A'}`,
    `- Publish Time (Sogou): ${item.publishTime || 'N/A'}`,
    `- Fetched At: ${fetchedAt}`,
    `- Author: ${extracted.author || 'N/A'}`,
    `- Published: ${extracted.published || 'N/A'}`,
    '',
    '## Summary',
    '',
    item.summary || 'N/A',
    '',
    '## Content',
    '',
    extracted.content || 'N/A',
    ''
  ];
  return `${lines.join('\n')}\n`;
}

function buildErrorMarkdown(item, fetchedAt, errorMessage) {
  const lines = [
    `# ${item.title || 'Untitled'} (Fetch Failed)`,
    '',
    `- Source URL: ${item.url}`,
    `- Query: ${item.query}`,
    `- Rank: page ${item.page}, #${item.rankOnPage}, global ${item.globalRank}`,
    `- Source Account: ${item.source || 'N/A'}`,
    `- Publish Time (Sogou): ${item.publishTime || 'N/A'}`,
    `- Fetched At: ${fetchedAt}`,
    `- Error: ${errorMessage}`,
    '',
    '## Summary',
    '',
    item.summary || 'N/A',
    ''
  ];
  return `${lines.join('\n')}\n`;
}

function escapeMarkdownText(value) {
  return String(value || '')
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll('`', '\\`')
    .replaceAll('\n', ' ')
    .trim();
}

function saveIndexMarkdown(baseDir, summary) {
  const lines = [
    '# 搜狗微信主题检索落库索引',
    '',
    `- Query: ${summary.query}`,
    `- Pages Requested: ${summary.pagesRequested}`,
    `- Pages Scanned: ${summary.pagesScanned}`,
    `- Total Search Rows: ${summary.totalSearchRows}`,
    `- Total Targets: ${summary.totalTargets}`,
    `- Success: ${summary.success}`,
    `- Failed: ${summary.failed}`,
    `- Generated At: ${summary.generatedAt}`,
    '',
    '| # | 页码 | 来源 | 标题 | 原链接 | 本地文件 | 状态 |',
    '| ---: | ---: | --- | --- | --- | --- | --- |'
  ];

  for (const row of summary.items) {
    lines.push(
      `| ${row.globalRank} | ${row.page} | ${escapeMarkdownText(row.source)} | ${escapeMarkdownText(row.title)} | [链接](${row.url}) | ${row.localFile ? `[文件](${row.localFile})` : ''} | ${row.status} |`
    );
  }

  const indexPath = path.join(baseDir, 'INDEX.md');
  fs.writeFileSync(indexPath, `${lines.join('\n')}\n`);
  return indexPath;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.query) throw new Error('缺少 --query 参数，例如: --query="人工智能"');

  const runTag = nowStamp();
  const outDir = path.join(args.outputDir, `sogou_topic_saved_pages_${runTag}`);
  const pagesDir = path.join(outDir, 'pages');
  ensureDir(pagesDir);

  console.log('🚀 搜狗主题词检索 + 正文保存开始');
  console.log(`🔎 query: ${args.query}`);
  console.log(`📄 pages: ${args.pages}`);
  console.log(`📁 out: ${outDir}`);
  console.log(`🔧 search-mode: ${args.searchMode}`);
  console.log(`🧷 verify-mode: ${args.verifyMode}`);
  console.log(`🛡️ verify-timeout-ms: ${args.verifyTimeoutMs}`);
  if (isValidDate(args.dateFrom) || isValidDate(args.dateTo)) {
    console.log(`📅 url date: ${args.dateFrom || '-'} ~ ${args.dateTo || '-'}`);
  }
  if (args.maxLinks > 0) console.log(`🔢 max-links: ${args.maxLinks}`);

  const browser = await chromium.launch(withChromiumLaunchOptions({
    headless: args.headless,
    args: ['--disable-blink-features=AutomationControlled']
  }));
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'zh-CN' });
  const searchPage = args.searchMode === 'browser' ? await context.newPage() : null;
  const articlePage = await context.newPage();

  const pageSnapshots = [];
  const targets = [];
  const seenUrls = new Set();
  let globalRank = 1;

  try {
    for (let p = 1; p <= args.pages; p++) {
      const searchUrl = buildSearchUrl(args.query, p, args.dateFrom, args.dateTo);
      console.log(`\n📌 搜索页 [${p}/${args.pages}] ${searchUrl}`);

      let extracted;
      if (args.searchMode === 'http') {
        const fetched = await fetchHtml(searchUrl, args.timeoutMs);
        if (!fetched.ok) {
          console.log(`  ❌ 拉取失败: ${fetched.error}`);
          pageSnapshots.push({
            page: p,
            searchUrl,
            resultCount: 0,
            noResultText: fetched.error || 'fetch_failed',
            rows: []
          });
          continue;
        }
        extracted = parseSearchRowsFromHtml(fetched.text, searchUrl);
        if (extracted.blocked) {
          console.log('  ⚠️ 搜索页触发反爬，停止继续翻页。');
          pageSnapshots.push({
            page: p,
            searchUrl,
            resultCount: 0,
            noResultText: 'verify_blocked',
            rows: []
          });
          break;
        }
      } else {
        const opened = await safeGoto(searchPage, searchUrl, args.timeoutMs);
        if (!opened.ok) {
          console.log(`  ❌ 打开失败: ${opened.error}`);
          pageSnapshots.push({
            page: p,
            searchUrl,
            resultCount: 0,
            noResultText: opened.error || 'open_failed',
            rows: []
          });
          continue;
        }

        await waitForManualVerifyIfNeeded(
          searchPage,
          args.headless,
          `搜索页 ${p}`,
          args.verifyTimeoutMs,
          args.verifyMode
        );
        await wait(args.waitMs);
        extracted = await extractSogouArticleRows(searchPage);
      }

      const rows = extracted.rows.map((row) => ({
        ...row,
        page: p,
        query: args.query,
        globalRank: globalRank++,
        publishTime: row.timestampSec ? formatTimestampMs(row.timestampSec * 1000) : row.publishTimeRaw
      }));

      pageSnapshots.push({
        page: p,
        searchUrl,
        resultCount: rows.length,
        noResultText: extracted.noResultText,
        rows
      });

      console.log(`  结果数: ${rows.length}`);
      if (extracted.noResultText) {
        console.log(`  提示: ${extracted.noResultText}`);
      }

      for (const row of rows) {
        if (args.dedupe && seenUrls.has(row.url)) continue;
        seenUrls.add(row.url);
        targets.push(row);
      }

      if (rows.length === 0 && extracted.noResultText) break;
      if (args.maxLinks > 0 && targets.length >= args.maxLinks) break;
    }

    if (args.maxLinks > 0 && targets.length > args.maxLinks) {
      targets.length = args.maxLinks;
    }

    console.log(`\n📚 待保存链接数: ${targets.length}`);
    const items = [];
    let success = 0;
    let failed = 0;

    for (let i = 0; i < targets.length; i++) {
      const item = targets[i];
      console.log(`\n[${i + 1}/${targets.length}] ${item.url}`);

      const fetchedAt = new Date().toISOString();
      const host = (() => {
        try {
          return new URL(item.url).hostname.replace(/^www\./, '');
        } catch {
          return 'unknown-host';
        }
      })();
      const fileName = `${String(i + 1).padStart(4, '0')}_p${String(item.page).padStart(2, '0')}_${sanitizeFilePart(host, 30)}_${sanitizeFilePart(item.title, 80)}.md`;
      const filePath = path.join(pagesDir, fileName);

      let status = 'ok';
      let error = '';

      const opened = await safeGoto(articlePage, item.url, args.timeoutMs);
      if (!opened.ok) {
        status = 'failed';
        error = opened.error || 'open_failed';
      } else {
        try {
          await waitForManualVerifyIfNeeded(
            articlePage,
            args.headless,
            `链接 ${i + 1}`,
            args.verifyTimeoutMs,
            args.verifyMode
          );
          await wait(args.waitMs);
        } catch (e) {
          status = 'failed';
          error = normalizeText(e.message || 'verify_timeout');
        }
      }

      if (status === 'ok') {
        try {
          const extracted = await extractPageContent(articlePage);
          const md = buildMarkdownDoc(item, extracted, fetchedAt, articlePage.url());
          fs.writeFileSync(filePath, md);
          success += 1;
          console.log(`  ✅ saved (${extracted.contentLength} chars)`);
        } catch (e) {
          status = 'failed';
          error = normalizeText(e.message || 'extract_failed');
        }
      }

      if (status === 'failed') {
        const md = buildErrorMarkdown(item, fetchedAt, error);
        fs.writeFileSync(filePath, md);
        failed += 1;
        console.log(`  ❌ failed: ${error}`);
      }

      items.push({
        ...item,
        status,
        error,
        localFile: filePath
      });
    }

    const summary = {
      query: args.query,
      pagesRequested: args.pages,
      pagesScanned: pageSnapshots.length,
      totalSearchRows: pageSnapshots.reduce((sum, p) => sum + p.resultCount, 0),
      totalTargets: items.length,
      success,
      failed,
      generatedAt: new Date().toISOString(),
      settings: {
        waitMs: args.waitMs,
        timeoutMs: args.timeoutMs,
        verifyTimeoutMs: args.verifyTimeoutMs,
        headless: args.headless,
        dedupe: args.dedupe,
        searchMode: args.searchMode,
        verifyMode: args.verifyMode,
        dateFrom: isValidDate(args.dateFrom) ? args.dateFrom : '',
        dateTo: isValidDate(args.dateTo) ? args.dateTo : '',
        maxLinks: args.maxLinks
      },
      pages: pageSnapshots,
      items
    };

    const indexPath = saveIndexMarkdown(outDir, summary);
    const jsonPath = path.join(outDir, 'index.json');
    fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2));

    console.log('\n🎉 完成');
    console.log(`✅ Success: ${success}`);
    console.log(`❌ Failed : ${failed}`);
    console.log(`📝 INDEX : ${indexPath}`);
    console.log(`💾 JSON  : ${jsonPath}`);
  } finally {
    await context.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error(`❌ 失败: ${error.message}`);
  process.exitCode = 1;
});
