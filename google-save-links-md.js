import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { withChromiumLaunchOptions } from './playwright-launch.js';

const OUTPUT_DIR = './xueqiu-data';
const DEFAULT_TIMEOUT_MS = 30000;

if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

function parseCliArgs(argv) {
  const args = {
    input: '',
    timeoutMs: DEFAULT_TIMEOUT_MS,
    headless: false
  };

  for (const arg of argv) {
    if (arg.startsWith('--input=')) {
      args.input = arg.slice('--input='.length).trim();
      continue;
    }
    if (arg.startsWith('--timeout-ms=')) {
      const n = parseInt(arg.slice('--timeout-ms='.length), 10);
      if (!Number.isNaN(n) && n >= 10000 && n <= 120000) {
        args.timeoutMs = n;
      }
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

function sanitizeFilePart(value, maxLen = 80) {
  return String(value || '')
    .replace(/[\\/:*?"<>|#]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, maxLen);
}

function escapeMarkdownText(value) {
  return String(value || '')
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll('`', '\\`')
    .trim();
}

function findLatestGoogleSearchJson() {
  const files = fs
    .readdirSync(OUTPUT_DIR)
    .filter((name) => /^google_topic_search_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}\.json$/.test(name))
    .sort();
  if (files.length === 0) return '';
  return path.join(OUTPUT_DIR, files[files.length - 1]);
}

function loadTargets(jsonPath) {
  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const targets = [];
  for (const page of raw.pages || []) {
    for (const row of page.results || []) {
      const url = normalizeText(row.url);
      if (!/^https?:\/\//i.test(url)) continue;
      targets.push({
        globalRank: row.globalRank || targets.length + 1,
        rankOnPage: row.rankOnPage || 0,
        page: page.page || 0,
        title: normalizeText(row.title),
        url,
        snippet: normalizeText(row.snippet),
        source: normalizeText(row.source)
      });
    }
  }
  return { raw, targets };
}

async function safeGoto(page, url, timeoutMs) {
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    return { ok: true, warning: '' };
  } catch (firstError) {
    const firstMessage = normalizeText(firstError?.message || '');

    if (firstMessage.toLowerCase().includes('interrupted by another navigation')) {
      try {
        await page.waitForLoadState('domcontentloaded', { timeout: 8000 });
      } catch {
        // ignore
      }
      if (page.url() && page.url() !== 'about:blank') {
        return { ok: true, warning: 'interrupted_navigation_recovered' };
      }
    }

    if (/timeout/i.test(firstMessage)) {
      try {
        // Some sites never reach domcontentloaded under bot checks; keep the navigation as soon as response commits.
        await page.goto(url, { waitUntil: 'commit', timeout: Math.min(timeoutMs, 15000) });
        return { ok: true, warning: 'fallback_commit' };
      } catch (secondError) {
        const message = normalizeText(secondError?.message || firstError?.message || 'goto_failed').slice(0, 300);
        return { ok: false, warning: '', error: message };
      }
    }

    return {
      ok: false,
      warning: '',
      error: (firstMessage || 'goto_failed').slice(0, 300)
    };
  }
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

function buildMarkdownDoc(meta) {
  const lines = [
    `# ${meta.title || 'Untitled'}`,
    '',
    `- Source URL: ${meta.sourceUrl}`,
    `- Final URL: ${meta.finalUrl}`,
    `- Rank: page ${meta.page}, #${meta.rankOnPage}, global ${meta.globalRank}`,
    `- Fetched At: ${meta.fetchedAt}`,
    `- Author: ${meta.author || 'N/A'}`,
    `- Published: ${meta.published || 'N/A'}`,
    '',
    '## Snippet',
    '',
    meta.snippet || 'N/A',
    '',
    '## Content',
    '',
    meta.content || 'N/A',
    ''
  ];
  return `${lines.join('\n')}\n`;
}

function buildErrorMarkdown(meta, errorMessage) {
  const lines = [
    `# ${meta.title || 'Untitled'} (Fetch Failed)`,
    '',
    `- Source URL: ${meta.sourceUrl}`,
    `- Rank: page ${meta.page}, #${meta.rankOnPage}, global ${meta.globalRank}`,
    `- Fetched At: ${meta.fetchedAt}`,
    `- Error: ${errorMessage}`,
    '',
    '## Snippet',
    '',
    meta.snippet || 'N/A',
    ''
  ];
  return `${lines.join('\n')}\n`;
}

function saveIndexMarkdown(baseDir, summary) {
  const lines = [
    '# Google 搜索链接落库索引',
    '',
    `- 输入文件: ${summary.input}`,
    `- 生成时间: ${summary.generatedAt}`,
    `- 总链接数: ${summary.total}`,
    `- 成功: ${summary.success}`,
    `- 失败: ${summary.failed}`,
    '',
    '| # | 页码 | 标题 | 原链接 | 本地文件 | 状态 |',
    '| ---: | ---: | --- | --- | --- | --- |'
  ];

  for (const row of summary.items) {
    const local = row.localFile ? `[文件](${row.localFile})` : '';
    lines.push(
      `| ${row.globalRank} | ${row.page} | ${escapeMarkdownText(row.title)} | [链接](${row.url}) | ${local} | ${row.status} |`
    );
  }
  const indexPath = path.join(baseDir, 'INDEX.md');
  fs.writeFileSync(indexPath, `${lines.join('\n')}\n`);
  return indexPath;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const inputPath = args.input || findLatestGoogleSearchJson();
  if (!inputPath) throw new Error('未找到 google_topic_search_*.json，请先执行 google-topic-search.js');
  if (!fs.existsSync(inputPath)) throw new Error(`输入文件不存在: ${inputPath}`);

  const { targets } = loadTargets(inputPath);
  if (targets.length === 0) throw new Error(`输入文件没有可用链接: ${inputPath}`);

  const runTag = getTimestampMinuteString();
  const outDir = path.join(OUTPUT_DIR, `google_saved_pages_${runTag}`);
  fs.mkdirSync(outDir, { recursive: true });

  console.log(`🚀 开始保存链接内容为 MD`);
  console.log(`📥 Input: ${inputPath}`);
  console.log(`📊 Links: ${targets.length}`);
  console.log(`📁 Out: ${outDir}`);

  const browser = await chromium.launch(withChromiumLaunchOptions({
    headless: args.headless,
    args: ['--disable-blink-features=AutomationControlled']
  }));
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();

  const summary = {
    input: inputPath,
    generatedAt: new Date().toISOString(),
    total: targets.length,
    success: 0,
    failed: 0,
    items: []
  };

  try {
    for (let i = 0; i < targets.length; i++) {
      const item = targets[i];
      console.log(`\n[${i + 1}/${targets.length}] ${item.url}`);
      const fetchedAt = new Date().toISOString();
      let status = 'ok';
      let localFile = '';
      let error = '';

      const gotoResult = await safeGoto(page, item.url, args.timeoutMs);
      if (!gotoResult.ok) {
        status = 'failed';
        error = gotoResult.error || `open_timeout_${args.timeoutMs}ms`;
      } else {
        if (gotoResult.warning) {
          console.log(`  ⚠️  goto warning: ${gotoResult.warning}`);
        }
        await page.waitForTimeout(1200);
      }

      const host = (() => {
        try {
          return new URL(item.url).hostname.replace(/^www\./, '');
        } catch {
          return 'unknown-host';
        }
      })();
      const fileName = `${String(item.globalRank).padStart(3, '0')}_${sanitizeFilePart(host, 30)}_${sanitizeFilePart(item.title, 90)}.md`;
      const fullPath = path.join(outDir, fileName);

      if (status === 'ok') {
        try {
          const extracted = await extractPageContent(page);
          const content = extracted.content;
          const md = buildMarkdownDoc({
            title: extracted.title || item.title,
            sourceUrl: item.url,
            finalUrl: page.url(),
            page: item.page,
            rankOnPage: item.rankOnPage,
            globalRank: item.globalRank,
            fetchedAt,
            author: extracted.author,
            published: extracted.published,
            snippet: item.snippet,
            content
          });
          fs.writeFileSync(fullPath, md);
          localFile = fullPath;
          summary.success += 1;
          console.log(`  ✅ saved (${extracted.contentLength} chars)`);
        } catch (e) {
          status = 'failed';
          error = e.message || 'extract_failed';
        }
      }

      if (status === 'failed') {
        const md = buildErrorMarkdown({
          title: item.title,
          sourceUrl: item.url,
          page: item.page,
          rankOnPage: item.rankOnPage,
          globalRank: item.globalRank,
          fetchedAt,
          snippet: item.snippet
        }, error);
        fs.writeFileSync(fullPath, md);
        localFile = fullPath;
        summary.failed += 1;
        console.log(`  ❌ failed: ${error}`);
      }

      summary.items.push({
        ...item,
        status,
        error,
        localFile
      });
    }
  } finally {
    await context.close();
    await browser.close();
  }

  const indexPath = saveIndexMarkdown(outDir, summary);
  const jsonPath = path.join(outDir, 'index.json');
  fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2));

  console.log('\n🎉 完成');
  console.log(`✅ Success: ${summary.success}`);
  console.log(`❌ Failed : ${summary.failed}`);
  console.log(`📝 INDEX : ${indexPath}`);
  console.log(`💾 JSON  : ${jsonPath}`);
}

main().catch((error) => {
  console.error(`❌ 失败: ${error.message}`);
  process.exitCode = 1;
});
